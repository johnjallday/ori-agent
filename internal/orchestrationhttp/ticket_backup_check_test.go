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
