package orchestrationhttp

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agentcomm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func addBackupCheck(t *testing.T, store workspace.Store, id string) *workspace.Task {
	t.Helper()
	check, err := workspace.NewBacklogService(store).AddBackupCheck(id, "run-1", workspace.BackupEvidence{OwnFolder: true, Folder: "Songs"}, time.Now())
	if err != nil || check == nil {
		t.Fatalf("AddBackupCheck = %v, %v", check, err)
	}
	return check
}

// The server reads the evidence at the press and takes nobody's word for it.
func TestTicketHandler_BackupCheck(t *testing.T) {
	_, store := newTicketTestMux(t)
	ws := newTicketHandlerWorkspace(t, store, "Alpha")
	check := addBackupCheck(t, store, ws.ID)

	var evidence workspace.BackupEvidence
	var readErr error
	th := NewTicketHandler(workspace.NewTicketService(store))
	th.SetBackupEvidenceReader(func(context.Context, string) (workspace.BackupEvidence, error) { return evidence, readErr })
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets", th.TicketCollectionHandler)
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/backup-check", th.TicketBackupCheckHandler)
	mine := createTicketViaAPI(t, mux, ws.ID, `{"state":"backlog","title":"Check that Songs has a backup"}`)

	press := func(id, body string, code int, says string) {
		t.Helper()
		rec := doTicketRequest(t, mux, http.MethodPost, "/api/workspaces/"+ws.ID+"/tickets/"+id+"/backup-check", body)
		if rec.Code != code || !strings.Contains(rec.Body.String(), says) {
			t.Fatalf("%s = %d %s, want %d %q", body, rec.Code, rec.Body.String(), code, says)
		}
	}
	press(mine.ID, `{"how":"own_word"}`, http.StatusConflict, "not_backup_check")
	press("missing", `{"how":"own_word"}`, http.StatusNotFound, "")
	press(check.ID, `{"how":"own_word","actor":"agent"}`, http.StatusForbidden, "person_only")
	press(check.ID, `{"how":"own_word","actor":"user","run_id":"run-9"}`, http.StatusForbidden, "person_only")
	press(check.ID, `{"how":"without"}`, http.StatusBadRequest, "how")
	press(check.ID, `{"how":"observed"}`, http.StatusConflict, "no_fresh_backup")

	observed := time.Now().UTC()
	evidence = workspace.BackupEvidence{OwnFolder: true, Folder: "Songs", Fresh: true, ObservedAt: &observed}
	readErr = errors.New("not ready")
	press(check.ID, `{"how":"observed"}`, http.StatusConflict, "no_fresh_backup")
	readErr = nil
	press(check.ID, `{"how":"observed"}`, http.StatusOK, `"how":"observed"`)
}

// The older task update can neither take Ori's mark off the check nor put it on
// another ticket.
func TestTaskUpdate_CannotForgeOrRemoveTheBackupCheckMark(t *testing.T) {
	_, store := newTicketTestMux(t)
	ws := newTicketHandlerWorkspace(t, store, "Alpha")
	check := addBackupCheck(t, store, ws.ID)
	other, err := workspace.NewTicketService(store).Create(workspace.TicketCreateInput{WorkspaceID: ws.ID, State: workspace.TicketStateBacklog,
		Title: "Mine", Source: workspace.TicketSourceGoalSuggestion})
	if err != nil {
		t.Fatal(err)
	}
	th := NewTaskHandler(store, agentcomm.NewCommunicator(store), nil, nil)
	for id, mark := range map[string]string{check.ID: `null`, other.ID: `{"precondition":"backup_protection","source":"host"}`} {
		body := `{"task_id":"` + id + `","context":{"note":"kept","goal_suggestion":` + mark + `}}`
		rec := httptest.NewRecorder()
		th.handleUpdateTask(rec, httptest.NewRequest(http.MethodPut, "/api/orchestration/tasks", strings.NewReader(body)))
		if rec.Code != http.StatusOK {
			t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
		}
	}
	fresh, err := store.Get(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	for i := range fresh.Tasks {
		task := &fresh.Tasks[i]
		if task.Context["note"] != "kept" || workspace.IsBackupCheck(task) != (task.ID == check.ID) {
			t.Fatalf("%s: context = %+v", task.Description, task.Context)
		}
	}
}

// Nor can it take a ticket's move off, which is what keeps agents away from it, or
// write another one.
func TestTaskUpdate_CannotChangeATicketsMove(t *testing.T) {
	_, store := newTicketTestMux(t)
	ws := newTicketHandlerWorkspace(t, store, "Alpha")
	create := func(context map[string]any) string {
		t.Helper()
		ticket, err := workspace.NewTicketService(store).Create(workspace.TicketCreateInput{WorkspaceID: ws.ID, State: workspace.TicketStateBacklog,
			Title: "Sort", Source: workspace.TicketSourceGoalSuggestion, Context: context})
		if err != nil {
			t.Fatal(err)
		}
		return ticket.ID
	}
	stored := (&workspace.TicketMove{Cannot: "stored reason"}).Context()
	move, plain := create(map[string]any{workspace.TicketMoveContextKey: stored}), create(nil)
	th := NewTaskHandler(store, agentcomm.NewCommunicator(store), nil, nil)
	forged := `{"moves":[{"into":"X","items":["Other song"]}]}`
	for _, sent := range []struct{ id, value string }{{move, "null"}, {move, forged}, {plain, forged}} {
		rec := httptest.NewRecorder()
		th.handleUpdateTask(rec, httptest.NewRequest(http.MethodPut, "/api/orchestration/tasks",
			strings.NewReader(`{"task_id":"`+sent.id+`","context":{"goal_move":`+sent.value+`}}`)))
		if rec.Code != http.StatusOK {
			t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
		}
		fresh, err := store.Get(ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		for i := range fresh.Tasks {
			ticket := workspace.NewTicket(&fresh.Tasks[i], ws.ID, "")
			if (ticket.Kind == workspace.TicketKindMove) != (ticket.ID == move) || ticket.ID == move && ticket.Move.Cannot != "stored reason" {
				t.Fatalf("after %s: %s %+v", sent.value, ticket.Kind, ticket.Move)
			}
		}
	}
}

func addQuestion(t *testing.T, store workspace.Store, id string) *workspace.Ticket {
	t.Helper()
	ticket, err := workspace.NewTicketService(store).Create(workspace.TicketCreateInput{WorkspaceID: id, State: workspace.TicketStateBacklog,
		Title: "How do you want it sorted?", Source: workspace.TicketSourceGoalSuggestion,
		Context: map[string]any{workspace.TicketQuestionContextKey: workspace.NewTicketQuestion([]string{"By year", "By artist"}).Context()}})
	if err != nil {
		t.Fatal(err)
	}
	return ticket
}

// A press names a choice by its place, and the words come from the ticket.
func TestTicketHandler_AnswerQuestion(t *testing.T) {
	_, store := newTicketTestMux(t)
	ws := newTicketHandlerWorkspace(t, store, "Alpha")
	question, check := addQuestion(t, store, ws.ID), addBackupCheck(t, store, ws.ID)
	th := NewTicketHandler(workspace.NewTicketService(store))
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/workspaces/{studioID}/tickets/{ticketID}/answer", th.TicketAnswerHandler)
	press := func(id, body string, code int, says string) {
		t.Helper()
		rec := doTicketRequest(t, mux, http.MethodPost, "/api/workspaces/"+ws.ID+"/tickets/"+id+"/answer", body)
		if rec.Code != code || !strings.Contains(rec.Body.String(), says) {
			t.Fatalf("%s = %d %s, want %d %q", body, rec.Code, rec.Body.String(), code, says)
		}
	}
	press(check.ID, `{"choice":0}`, http.StatusConflict, "not_question")
	press("missing", `{"choice":0}`, http.StatusNotFound, "")
	press(question.ID, `{"choice":0,"actor":"agent"}`, http.StatusForbidden, "person_only")
	press(question.ID, `{"choice":0,"actor":"user","run_id":"run-9"}`, http.StatusForbidden, "person_only")
	press(question.ID, `{}`, http.StatusBadRequest, "Write an answer first.")
	press(question.ID, `{"choice":7}`, http.StatusBadRequest, "no such choice")
	press(question.ID, `{"choice":1}`, http.StatusOK, `"text":"By artist"`)
	press(question.ID, `{"choice":1}`, http.StatusOK, `"text":"By artist"`)
	press(question.ID, `{"text":"By mood"}`, http.StatusConflict, `"current"`)
}

// The older task update cannot make a ticket a question, stop it being one, or
// write its choices or answer.
func TestTaskUpdate_CannotChangeATicketsQuestion(t *testing.T) {
	_, store := newTicketTestMux(t)
	ws := newTicketHandlerWorkspace(t, store, "Alpha")
	question := addQuestion(t, store, ws.ID)
	plain, err := workspace.NewTicketService(store).Create(workspace.TicketCreateInput{WorkspaceID: ws.ID, State: workspace.TicketStateBacklog,
		Title: "Plain", Source: workspace.TicketSourceGoalSuggestion})
	if err != nil {
		t.Fatal(err)
	}
	th := NewTaskHandler(store, agentcomm.NewCommunicator(store), nil, nil)
	forged := `{"choices":["X","Y"],"answer":{"text":"X"}}`
	for _, sent := range []struct{ id, value string }{{question.ID, "null"}, {question.ID, forged}, {plain.ID, forged}} {
		rec := httptest.NewRecorder()
		th.handleUpdateTask(rec, httptest.NewRequest(http.MethodPut, "/api/orchestration/tasks",
			strings.NewReader(`{"task_id":"`+sent.id+`","context":{"goal_question":`+sent.value+`}}`)))
		if rec.Code != http.StatusOK {
			t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
		}
		fresh, err := store.Get(ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		for i := range fresh.Tasks {
			ticket := workspace.NewTicket(&fresh.Tasks[i], ws.ID, "")
			if (ticket.Question != nil) != (ticket.ID == question.ID) || ticket.Question != nil && (ticket.Question.Choices[0] != "By year" || ticket.Question.Answer != nil) {
				t.Fatalf("after %s: %+v", sent.value, ticket.Question)
			}
		}
	}
}

// A person's Cancel over HTTP goes on without a backup. A caller that says it is
// an agent or a run does not.
func TestTicketHandler_CancelSettlesTheBackupCheckOnlyForAPerson(t *testing.T) {
	for body, settles := range map[string]bool{
		`{"to":"cancelled"}`:                                      true,
		`{"to":"cancelled","actor":"user"}`:                       true,
		`{"to":"cancelled","actor":"agent","actor_id":"Manager"}`: false,
		`{"to":"cancelled","actor":"user","run_id":"run-9"}`:      false,
		`{"to":"cancelled","actor":"scheduler"}`:                  false,
	} {
		mux, store := newTicketTestMux(t)
		ws := newTicketHandlerWorkspace(t, store, "Alpha")
		check := addBackupCheck(t, store, ws.ID)
		rec := doTicketRequest(t, mux, http.MethodPost, "/api/workspaces/"+ws.ID+"/tickets/"+check.ID+"/transition", body)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", body, rec.Code, rec.Body.String())
		}
		if got := decodeTicket(t, rec).BackupCheckSettled != nil; got != settles {
			t.Errorf("%s settles = %v, want %v", body, got, settles)
		}
	}
}
