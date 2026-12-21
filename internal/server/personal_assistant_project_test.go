package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const projectPrompt = "Help me plan Duck Dinner. I'd like to serve duck breast with cherry sauce, roast potatoes, glazed carrots, braised cabbage, a green salad, homemade rolls and a pear tart. I need recipes and a shopping list that covers all seven dishes. I haven't settled the date, how many people are coming or whether anyone has dietary restrictions."

func projectCall(continuation bool) llm.ChatResponse {
	return readerCall("assistant_propose_project", map[string]any{"workspace_name": "Duck Dinner", "brief": "Plan a dinner with recipes and a shopping list.", "recap": "Seven dishes, with the date and headcount still open.", "continuation": continuation})
}

func projectAction(t *testing.T, f *workspaceReaderFixture, card map[string]any, action string, changes map[string]any) (int, map[string]any) {
	t.Helper()
	input := map[string]any{"conversation_id": card["conversation_id"], "revision": card["revision"]}
	for k, v := range changes {
		input[k] = v
	}
	return f.call(t, http.MethodPost, "/api/personal-assistant/projects/"+card["id"].(string)+"/"+action, input)
}

func TestAssistantProjectSetup(t *testing.T) {
	for _, mode := range []string{"configured", "no model", "clarification"} {
		t.Run(mode, func(t *testing.T) {
			f := newWorkspaceReaderFixture(t)
			before := len(f.builder.workspaceFileStore.CachedWorkspaces())
			id, words := "", projectPrompt
			f.provider.script = []llm.ChatResponse{projectCall(false)}
			if mode == "no model" {
				if err := f.builder.configManager.SetSystemModel("", ""); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "clarification" {
				f.provider.script = []llm.ChatResponse{{Content: "Five minutes."}, readerCall("assistant_propose_project", map[string]any{"question": "What's the aim?"}), projectCall(true)}
				id = f.ask(t, "", "How long should I rest the duck?")["conversation"].(map[string]any)["id"].(string)
				f.ask(t, id, "Help me plan a dinner project.")
				words = "Help me plan a dinner project.\n\n" + projectPrompt
			}
			reply := f.ask(t, id, projectPrompt)
			card, ok := reply["project"].(map[string]any)
			if !ok {
				t.Fatal(reply)
			}
			const goal = "Plan dinner for seven with a seasonal menu."
			status, edited := projectAction(t, f, card, "change", map[string]any{"name": "Duck Dinner", "brief": goal})
			if status != 200 {
				t.Fatal(status, edited)
			}
			if status, _ := projectAction(t, f, card, "setup", nil); status != 409 {
				t.Fatalf("old revision accepted: %d", status)
			}
			if status, _ := projectAction(t, f, edited, "setup", map[string]any{"model": "unreviewed"}); status != 409 {
				t.Fatalf("accepted substituted choice: %d", status)
			}
			for range 2 {
				status, saved := projectAction(t, f, edited, "setup", nil)
				result, ok := saved["result"].(map[string]any)
				if status != 200 || !ok || result["manager"] != true || result["goal"] != true || result["note"] != true {
					t.Fatal(status, saved)
				}
				wid := result["workspace_id"].(string)
				if status, welcome := f.call(t, http.MethodPost, "/api/workspaces/"+wid+"/lead-conversation/open", map[string]any{}); status != 200 || welcome["state"] != "unavailable" {
					t.Fatal(status, welcome)
				}
				var messages int
				if err := f.builder.sessionStore.DB().QueryRowContext(t.Context(), `SELECT COUNT(*) FROM messages m JOIN sessions s ON m.session_id=s.id WHERE s.workspace_id=?`, wid).Scan(&messages); err != nil || messages != 0 {
					t.Fatal("unexpected opening turn", messages, err)
				}
				ws, err := f.builder.workspaceStore.Get(wid)
				if err != nil || ws.Mission != goal || ws.GoalFirstRunPending || ws.EntryAgentName() != "Duck Dinner Manager" || len(ws.GetAgentInstances()) != 1 || len(ws.Tasks) != 0 {
					t.Fatalf("workspace goal, lead or idle state wrong: %v", err)
				}
				notes, err := f.builder.sessionStore.ListNotesByWorkspace(t.Context(), wid)
				if err != nil || len(notes) != 1 || notes[0].ID != ws.SharedData["assistant_project_note_id"] {
					t.Fatal(err, notes)
				}
				note, err := f.builder.sessionStore.GetNote(t.Context(), notes[0].ID)
				if err != nil || note.Content != words {
					t.Fatal("source words", err, note)
				}
			}
			if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before+1 {
				t.Fatal("duplicate workspace")
			}
			cards := reloadedConversation(t, f.draftServerFixture, edited["conversation_id"].(string))["projects"].([]any)
			if len(cards) != 1 || cards[0].(map[string]any)["result"].(map[string]any)["note"] != true {
				t.Fatal(cards)
			}
		})
	}
}

func TestAssistantProjectRefusesStaleSetup(t *testing.T) {
	for _, mode := range []string{"source changed", "model changed", "another message", "another chat", "manager taken", "owner changed"} {
		t.Run(mode, func(t *testing.T) {
			f := newWorkspaceReaderFixture(t)
			f.provider.script = []llm.ChatResponse{projectCall(false)}
			reply := f.ask(t, "", projectPrompt)
			card := reply["project"].(map[string]any)
			id := card["conversation_id"].(string)
			before := len(f.builder.workspaceFileStore.CachedWorkspaces())
			switch mode {
			case "source changed":
				if _, err := f.builder.sessionStore.DB().ExecContext(t.Context(), `UPDATE messages SET content='Changed' WHERE session_id=? AND role='user'`, id); err != nil {
					t.Fatal(err)
				}
			case "manager taken":
				if err := f.builder.st.CreateAgent("Duck Dinner Manager", nil); err != nil {
					t.Fatal(err)
				}
			case "owner changed":
				if _, err := f.builder.sessionStore.DB().ExecContext(t.Context(), `UPDATE personal_assistant_state SET state_version=state_version+1`); err != nil {
					t.Fatal(err)
				}
			case "model changed":
				if err := f.builder.configManager.SetSystemModel("", ""); err != nil {
					t.Fatal(err)
				}
			case "another message":
				if err := f.builder.sessionStore.AddMessage(t.Context(), id, &session.Message{Role: session.RoleUser, Content: "Wait"}); err != nil {
					t.Fatal(err)
				}
			case "another chat":
				card["conversation_id"] = f.ask(t, "", "Hello")["conversation"].(map[string]any)["id"]
			}
			if status, body := projectAction(t, f, card, "setup", nil); status != 409 || len(f.builder.workspaceFileStore.CachedWorkspaces()) != before {
				t.Fatal(status, body)
			}
		})
	}
}

func TestAssistantProjectDoublePress(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	before := len(f.builder.workspaceFileStore.CachedWorkspaces())
	payload, err := json.Marshal(map[string]any{"conversation_id": card["conversation_id"], "revision": card["revision"]})
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	responses := make(chan int, 2)
	for range 2 {
		go func() {
			r := httptest.NewRequest(http.MethodPost, "/api/personal-assistant/projects/"+card["id"].(string)+"/setup", strings.NewReader(string(payload)))
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			<-start
			f.handler.ServeHTTP(w, r)
			responses <- w.Code
		}()
	}
	close(start)
	a, b := <-responses, <-responses
	if a != 200 && b != 200 || a != 200 && a != 409 || b != 200 && b != 409 {
		t.Fatal(a, b)
	}
	status, saved := projectAction(t, f, card, "setup", nil)
	result, ok := saved["result"].(map[string]any)
	if status != 200 || !ok || result["note"] != true || len(f.builder.workspaceFileStore.CachedWorkspaces()) != before+1 {
		t.Fatal(status, saved)
	}
	var count int
	if err := f.builder.sessionStore.DB().QueryRowContext(t.Context(), `SELECT COUNT(*) FROM workspace_notes WHERE workspace_id=?`, result["workspace_id"]).Scan(&count); err != nil || count != 1 {
		t.Fatal(err, count)
	}
}

func TestAssistantProjectInterruptedNote(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	before := len(f.builder.workspaceFileStore.CachedWorkspaces())
	db := f.builder.sessionStore.DB()
	if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER interrupt_note BEFORE INSERT ON workspace_notes BEGIN SELECT RAISE(ABORT,'unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	setup := func() map[string]any {
		status, saved := projectAction(t, f, card, "setup", nil)
		result, ok := saved["result"].(map[string]any)
		if status != 200 || !ok || result["manager"] != true || result["goal"] != true {
			t.Fatal(status, saved)
		}
		return result
	}
	partial := setup()
	if partial["note"] != false || partial["retry_note"] != true {
		t.Fatal(partial)
	}
	if _, err := db.ExecContext(t.Context(), `DROP TRIGGER interrupt_note`); err != nil {
		t.Fatal(err)
	}
	// A different turn's metadata changes the chat epoch but not the
	// accepted project's words or its one outstanding delivery.
	id := card["conversation_id"].(string)
	if err := f.builder.sessionStore.AddMessage(t.Context(), id, &session.Message{Role: session.RoleUser, Content: "Hello"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(t.Context(), `UPDATE messages SET content='Hello again' WHERE session_id=? AND content='Hello'`, id); err != nil {
		t.Fatal(err)
	}
	owner := assistantcontext.SaveOwner{UserID: "local"}
	if err := db.QueryRowContext(t.Context(), `SELECT hq_workspace_id,global_agent_profile_name,state_version FROM personal_assistant_state WHERE user_id='local'`).Scan(&owner.WorkspaceID, &owner.AgentName, &owner.StateVersion); err != nil {
		t.Fatal(err)
	}
	offers := session.ProjectOffers{DB: db}
	stale, err := offers.List(t.Context(), owner, id)
	if err != nil || len(stale) != 1 || stale[0].NoteSaved {
		t.Fatal("lost partial receipt", err)
	}
	cards := reloadedConversation(t, f.draftServerFixture, card["conversation_id"].(string))["projects"].([]any)
	if cards[0].(map[string]any)["result"].(map[string]any)["note"] != false {
		t.Fatal("reload silently wrote the note")
	}
	if _, err := db.ExecContext(t.Context(), `UPDATE messages SET content='Different request' WHERE session_id=? AND content=?`, id, projectPrompt); err != nil {
		t.Fatal(err)
	}
	if changed := setup(); changed["note"] != false || changed["retry_note"] != nil {
		t.Fatal("retry copied changed source", changed)
	}
	if _, err := db.ExecContext(t.Context(), `UPDATE messages SET content=? WHERE session_id=? AND content='Different request'`, projectPrompt, id); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		result := setup()
		if result["workspace_id"] != partial["workspace_id"] || result["note"] != true || result["retry_note"] != nil || len(f.builder.workspaceFileStore.CachedWorkspaces()) != before+1 {
			t.Fatal(result)
		}
	}
	note, err := f.builder.sessionStore.GetNote(t.Context(), card["id"].(string))
	if err != nil || note.Content != projectPrompt {
		t.Fatal("wrong source after unrelated edit", err)
	}
	if status, _ := f.call(t, http.MethodDelete, "/api/notes/"+card["id"].(string), nil); status >= 300 {
		t.Fatal(status)
	}
	// A competing request already read the stale snapshot before the
	// winner delivered and the person deleted the note.
	if err := offers.SaveNote(t.Context(), owner, stale[0], note); !errors.Is(err, session.ErrProjectChanged) {
		t.Fatal("stale retry reinserted a deleted note", err)
	}
	if deleted := setup(); deleted["note"] != false || deleted["retry_note"] != nil {
		t.Fatal("replay restored a deleted note", deleted)
	}
}

func TestAssistantProjectReview(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	before := len(f.builder.workspaceFileStore.CachedWorkspaces())
	f.provider.script = []llm.ChatResponse{projectCall(false), {Content: "Rest it for about five minutes."}}
	reply := f.ask(t, "", projectPrompt)
	card, ok := reply["project"].(map[string]any)
	if !ok || card["name"] != "Duck Dinner" || card["manager"] != "Duck Dinner Manager" || card["model"] != "sonnet" || card["provider"] != "claude_code" || reply["confirmation"] != nil || !strings.Contains(reply["response"].(string), "Seven dishes") {
		t.Fatal(reply)
	}
	assertNoPanelExecutionAuthority(t, f.provider.requests[0])
	id := card["conversation_id"].(string)
	changes := map[string]any{"name": "Harvest Supper", "brief": "Only the shopping list.\nKeep it seasonal."}
	status, edited := projectAction(t, f, card, "change", changes)
	if status != 200 || edited["revision"] == card["revision"] || edited["manager"] != "Harvest Supper Manager" || edited["brief"] != "Only the shopping list. Keep it seasonal." {
		t.Fatal(status, edited)
	}
	if status, _ := projectAction(t, f, card, "change", changes); status != 409 {
		t.Fatal("stale revision accepted", status)
	}
	stored := reloadedConversation(t, f.draftServerFixture, id)["projects"].([]any)
	if len(stored) != 1 || stored[0].(map[string]any)["revision"] != edited["revision"] {
		t.Fatal(stored)
	}
	ordinary := f.ask(t, id, "How long do I rest duck breast?")
	if ordinary["project"] != nil || ordinary["confirmation"] != nil || !strings.Contains(ordinary["response"].(string), "five minutes") {
		t.Fatal(ordinary)
	}
	for _, tool := range f.provider.requests[1].Tools {
		if tool.Name == "assistant_propose_project" {
			t.Fatal("offered a project on a standalone question")
		}
	}
	if status, _ := projectAction(t, f, edited, "change", changes); status != 409 {
		t.Fatal("old message accepted", status)
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before {
		t.Fatal("review created a workspace")
	}
}

func TestAssistantProjectClarification(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{readerCall("assistant_propose_project", map[string]any{"question": "What would you like to plan?"}), projectCall(true)}
	question := f.ask(t, "", "Help me plan a project.")
	if question["project"] != nil || question["response"] != "What would you like to plan?" {
		t.Fatal(question)
	}
	id := question["conversation"].(map[string]any)["id"].(string)
	reply := f.ask(t, id, projectPrompt)
	if reply["project"] == nil {
		t.Fatal(reply)
	}
}

func TestAssistantProjectDoesNotRequireOptionalDetails(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{{Content: "How many guests?"}, readerCall("assistant_propose_project", map[string]any{"question": "What date?"})}
	for range f.provider.script {
		reply := f.ask(t, "", projectPrompt)
		card, ok := reply["project"].(map[string]any)
		if !ok || card["name"] != "Duck Dinner" || !strings.HasSuffix(card["brief"].(string), "seven dishes.") || strings.Contains(reply["response"].(string), "?") {
			t.Fatal(reply)
		}
	}
}

func TestAssistantProjectPlanningContextQuestion(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{{Content: "Five minutes."}}
	reply := f.ask(t, "", "I'm planning dinner. How long should I rest duck breast?")
	if reply["project"] != nil || reply["response"] != "Five minutes." {
		t.Fatal(reply)
	}
}

func TestAssistantProjectNewOpenerAfterCollision(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	if err := f.builder.configManager.SetSystemModel("", ""); err != nil {
		t.Fatal(err)
	}
	if err := f.builder.st.CreateAgent("Merger Manager", nil); err != nil {
		t.Fatal(err)
	}
	prior := f.ask(t, "", "Help me plan Merger. Keep the negotiations confidential.")
	if prior["project"] != nil || !strings.Contains(prior["response"].(string), "?") {
		t.Fatal(prior)
	}
	words := "Please " + projectPrompt
	reply := f.ask(t, prior["conversation"].(map[string]any)["id"].(string), words)
	card := reply["project"].(map[string]any)
	if status, saved := projectAction(t, f, card, "setup", nil); status != 200 || saved["name"] != "Duck Dinner" {
		t.Fatal(status, saved)
	}
	note, err := f.builder.sessionStore.GetNote(t.Context(), card["id"].(string))
	if err != nil || note.Content != words {
		t.Fatal("new project inherited earlier description", err)
	}
}

func TestAssistantProjectFolderConflictKeepsReviewEditable(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	if err := os.Mkdir(filepath.Join(f.builder.workspaceFileStore.BasePath(), "duck-dinner"), 0750); err != nil {
		t.Fatal(err)
	}
	if status, saved := projectAction(t, f, card, "setup", nil); status != 409 {
		t.Fatal(status, saved)
	}
	if _, found := f.builder.st.GetAgent("Duck Dinner Manager"); found {
		t.Fatal("seeded a manager for an occupied folder")
	}
	status, changed := projectAction(t, f, card, "change", map[string]any{"name": "Harvest Dinner", "brief": card["brief"]})
	if status != 200 {
		t.Fatal(status, changed)
	}
	if status, saved := projectAction(t, f, changed, "setup", nil); status != 200 || saved["result"].(map[string]any)["note"] != true {
		t.Fatal(status, saved)
	}
}

func TestAssistantProjectRetryAfterConfirmedRollback(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	db := f.builder.sessionStore.DB()
	if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER interrupt_project BEFORE INSERT ON workspaces WHEN NEW.name='Duck Dinner' BEGIN SELECT RAISE(ABORT,'unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if status, saved := projectAction(t, f, card, "setup", nil); status != 409 {
		t.Fatal("should keep review after rollback", status, saved)
	}
	if _, found := f.builder.st.GetAgent("Duck Dinner Manager"); found {
		t.Fatal("manager survived rollback")
	}
	if _, err := db.ExecContext(t.Context(), `DROP TRIGGER interrupt_project`); err != nil {
		t.Fatal(err)
	}
	if status, saved := projectAction(t, f, card, "setup", nil); status != 200 || saved["result"].(map[string]any)["note"] != true {
		t.Fatal(status, saved)
	}
}

func TestAssistantProjectInitialGoalAndEffectiveModel(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	db := f.builder.sessionStore.DB()
	if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER require_initial_goal BEFORE INSERT ON workspaces WHEN NEW.name='Duck Dinner' AND COALESCE(json_extract(NEW.mission_state_json,'$.mission'),'')='' BEGIN SELECT RAISE(ABORT,'late goal'); END`); err != nil {
		t.Fatal(err)
	}
	status, saved := projectAction(t, f, card, "setup", nil)
	result := saved["result"].(map[string]any)
	if status != 200 || result["goal"] != true || result["manager"] != true {
		t.Fatal(status, saved)
	}
	wid := result["workspace_id"].(string)
	name := card["manager"].(string)
	profile, found := f.builder.st.GetAgent(name)
	if !found || profile.Settings.Model != card["model"] {
		t.Fatal("wrong global model")
	}
	copy := *profile
	copy.Settings.Model = "different"
	if err := f.builder.workspaceStore.SaveWorkspaceAgent(wid, name, &copy); err != nil {
		t.Fatal(err)
	}
	if profile.Settings.Model != card["model"] {
		t.Fatal("test changed global model")
	}
	if err := f.builder.workspaceStore.Update(wid, func(ws *workspace.Workspace) error { ws.Mission = ""; return nil }); err != nil {
		t.Fatal(err)
	}
	cards := reloadedConversation(t, f.draftServerFixture, card["conversation_id"].(string))["projects"].([]any)
	result = cards[0].(map[string]any)["result"].(map[string]any)
	if result["manager"] != false || result["goal"] != false || result["note"] != true {
		t.Fatal("receipt ignored local changes", result)
	}
}

func TestAssistantProjectWithoutModel(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	if err := f.builder.configManager.SetSystemModel("", ""); err != nil {
		t.Fatal(err)
	}
	reply := f.ask(t, "", projectPrompt)
	card, ok := reply["project"].(map[string]any)
	if !ok || card["model"] != "" || card["provider"] != "" || card["name"] != "Duck Dinner" || utf8.RuneCountInString(card["brief"].(string)) > 300 || len(f.provider.requests) != 0 {
		t.Fatal(reply)
	}
}
