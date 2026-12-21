package server

import (
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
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
		if !ok || card["name"] != "Duck Dinner" || strings.Contains(reply["response"].(string), "?") {
			t.Fatal(reply)
		}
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
