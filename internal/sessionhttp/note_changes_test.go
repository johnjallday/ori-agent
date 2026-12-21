package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Exercise the actual tool, local DB, versioned decision and HTTP projection.
// Only the execution of the model and its durable outcome are simulated.
type reviewFixture struct {
	*Handler
	id string
	t  *testing.T
}

func newReviewFixture(t *testing.T) *reviewFixture {
	h, cleanup := createTestHandler(t)
	t.Cleanup(cleanup)
	id := createTestWorkspace(t, h, "Market")
	h.SetWorkspaceTaskStore(session.NewWorkspaceStoreAdapter(h.store))
	fs, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fs.Close() })
	if err := fs.Save(&workspace.Workspace{ID: id, Name: "Market", Status: workspace.StatusActive}); err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(fs)
	h.SetNoteReviewRuns(func(string, string, string) bool { return true }, func(_ context.Context, owner, ticket, run string) bool {
		return owner == id && run != "failed"
	})
	return &reviewFixture{h, id, t}
}

func (f *reviewFixture) begin(ticket, run string) {
	if _, err := f.store.DB().ExecContext(f.t.Context(), `INSERT INTO workspace_runs (id,workspace_id,profile_id,profile_version,profile_snapshot_json,executor_json,scope_json,policy_json,environment_json,prompt,status,created_at,updated_at) VALUES (?,?,'test','1','{}','{}',json_object('target_task_id',?),'{}','{}','','succeeded',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, run, f.id, ticket); err != nil {
		f.t.Fatal(err)
	}
	if err := f.workspaceTaskStore.Update(f.id, func(ws *workspace.Workspace) error {
		if _, err := ws.GetTask(ticket); err != nil {
			return ws.AddTask(workspace.Task{ID: ticket, WorkspaceID: f.id, CurrentRunID: run, TicketVersion: 1, TicketState: workspace.TicketStateInProgress, Status: workspace.TaskStatusInProgress})
		}
		return ws.MutateTask(ticket, func(t *workspace.Task) error {
			t.CurrentRunID, t.TicketState, t.Status = run, workspace.TicketStateInProgress, workspace.TaskStatusInProgress
			t.TicketVersion++
			return nil
		})
	}); err != nil {
		f.t.Fatal(err)
	}
}

func (f *reviewFixture) save(ticket, run, id, name, content string) string {
	f.t.Helper()
	p := chathttp.NewWorkspaceToolProvider(f.store, f.workspaceTaskStore, f.id)
	p.SetRunTaskID(ticket)
	p.SetFileStore(f.workspaceStore)
	for _, tool := range p.Tools() {
		if tool.Definition().Name != "workspace_save_note" {
			continue
		}
		args, _ := json.Marshal(map[string]string{"note_id": id, "name": name, "content": content})
		out, err := tool.Call(workspace.WithTicketRun(f.t.Context(), f.id, ticket, run), string(args))
		var result struct{ ID, Warning string }
		_, failed := f.workspaceTaskStore.(rejectTicketUpdate)
		if err != nil || json.Unmarshal([]byte(out), &result) != nil || result.ID == "" || (result.Warning != "") != failed {
			f.t.Fatalf("save: %s %v", out, err)
		}
		return result.ID
	}
	f.t.Fatal("missing tool")
	return ""
}

func (f *reviewFixture) finish(ticket string) {
	if err := f.workspaceTaskStore.Update(f.id, func(ws *workspace.Workspace) error {
		return ws.MutateTask(ticket, func(t *workspace.Task) error {
			t.ApplyRunOutcome(workspace.TicketRunResult{Outcome: workspace.TicketRunSucceeded, RunID: t.CurrentRunID})
			workspace.RecordTaskExecution(t, "success", "", time.Now(), 0)
			return nil
		})
	}); err != nil {
		f.t.Fatal(err)
	}
}

func (f *reviewFixture) reviews() []noteReview {
	r := httptest.NewRequest("GET", "/", nil)
	r.SetPathValue("studioID", f.id)
	w := httptest.NewRecorder()
	f.HandleNoteReviews(w, r)
	var got struct {
		Tickets []noteReview `json:"tickets"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		f.t.Fatal(w.Body.String())
	}
	return got.Tickets
}

func (f *reviewFixture) decide(row noteReview, to workspace.TicketState) error {
	var restored []string
	for _, n := range row.Notes {
		if n.Restored {
			restored = append(restored, n.ID)
		}
	}
	_, err := f.TransitionNoteReview(f.t.Context(), workspace.NewTicketService(f.workspaceTaskStore), f.id, row.ID, row.RunID, restored, workspace.TicketTransitionInput{IfVersion: row.Version, To: to, Actor: workspace.TicketActorUser})
	return err
}

func TestNoteReviewsKeepOnlyTheApprovedVersionAcrossAttempts(t *testing.T) {
	for _, ticket := range []string{"first", "other"} {
		t.Run(ticket, func(t *testing.T) {
			f := newReviewFixture(t)
			f.begin("first", "a")
			prefix := strings.Repeat("more than a preview\n", 24)
			id := f.save("first", "a", "", "List", prefix+"2 lemons\nBread\nMilk")
			f.finish("first")
			row := f.reviews()[0]
			if len(row.Notes[0].Changes) > 0 {
				t.Fatal("first review has changes")
			}
			if err := f.decide(row, workspace.TicketStateDone); err != nil {
				t.Fatal(err)
			}
			if len(f.reviews()) != 0 {
				t.Fatal("did not close")
			}
			f.begin(ticket, "b")
			f.save(ticket, "b", id, "Draft", "3 lemons")
			if n := f.reviews()[0].Notes[0]; len(n.Changes) > 0 || n.Summary != "" {
				t.Fatal("leaked draft")
			}
			f.save(ticket, "b", id, "Groceries", prefix+"4 lemons\nBread\nTea")
			f.finish(ticket)
			for range 2 {
				n := f.reviews()[0].Notes[0]
				got, _ := json.Marshal(n.Changes)
				if string(got) != `[{"name":true,"removed":"List","added":"Groceries"},{"removed":"2 lemons","added":"4 lemons"},{"removed":"Milk","added":"Tea"}]` {
					t.Fatalf("changes: %s", got)
				}
			}
			ws, _ := f.workspaceTaskStore.Get(f.id)
			payload, _ := json.Marshal(ws.Tasks)
			if strings.Contains(string(payload), "lemons") {
				t.Fatal("note text on ticket")
			}
			if err := f.decide(f.reviews()[0], workspace.TicketStateInProgress); err != nil {
				t.Fatal(err)
			}
			f.begin(ticket, "c")
			f.save(ticket, "c", id, "List", "5 lemons")
			f.finish(ticket)
			if len(f.reviews()[0].Notes[0].Changes) > 0 {
				t.Fatal("treated changes request as approval")
			}
		})
	}
}

type rejectTicketUpdate struct{ workspace.Store }

func (rejectTicketUpdate) Update(string, func(*workspace.Workspace) error) error {
	return errors.New("ticket write failed")
}

func TestNoteReviewsFailedFirstLinkRetainsBaseline(t *testing.T) {
	f := newReviewFixture(t)
	f.begin("a", "first")
	id := f.save("a", "first", "", "List", "2 lemons")
	f.finish("a")
	if err := f.decide(f.reviews()[0], workspace.TicketStateDone); err != nil {
		t.Fatal(err)
	}
	f.begin("a", "second")
	store := f.workspaceTaskStore
	f.SetWorkspaceTaskStore(rejectTicketUpdate{store})
	f.save("a", "second", id, "List", "3 lemons")
	f.SetWorkspaceTaskStore(store)
	if len(f.reviews()) != 0 {
		t.Fatal("unlinked output exposed")
	}
	f.save("a", "second", id, "List", "4 lemons")
	f.finish("a")
	got := f.reviews()[0].Notes[0].Changes
	if len(got) != 1 || *got[0].Removed != "2 lemons" || *got[0].Added != "4 lemons" {
		t.Fatal("lost approval after link failure", got)
	}
}

func TestNoteReviewsApprovalIsAtomicAndRequiresExactFirstOutput(t *testing.T) {
	f := newReviewFixture(t)
	f.begin("a", "first")
	id := f.save("a", "first", "", "List", "2 lemons")
	f.finish("a")
	row := f.reviews()[0]
	original := f.note(id)
	original.Content = "different file, same timestamp"
	if err := f.store.UpdateNote(t.Context(), original); err != nil {
		t.Fatal(err)
	}
	if err := f.decide(row, workspace.TicketStateDone); !errors.Is(err, workspace.ErrTicketVersionConflict) {
		t.Fatal("accepted replacement", err)
	}
	original.Content = "2 lemons"
	if err := f.store.UpdateNote(t.Context(), original); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().ExecContext(t.Context(), `CREATE TRIGGER refuse_approval BEFORE UPDATE ON workspaces BEGIN SELECT RAISE(ABORT,'save failed'); END`); err != nil {
		t.Fatal(err)
	}
	if err := f.decide(row, workspace.TicketStateDone); err == nil {
		t.Fatal("failed ticket save looked accepted")
	}
	ws, err := f.workspaceTaskStore.Get(f.id)
	if err != nil || ws.Tasks[0].RunNotes[0].ApprovedVersion != "" {
		t.Fatal("approval survived failed decision", err)
	}
}

func TestNoteChangesHandleInsertionsDeletionsAndLargeReplacements(t *testing.T) {
	for _, tc := range []struct{ before, after, want string }{
		{"a\nb", "a\n\nb", `[{"added":""}]`}, {"a\nb", "a", `[{"removed":"b"}]`}, {"a", "a", "null"},
	} {
		got, _ := json.Marshal(noteChanges(session.NoteVersion{Content: tc.before}, session.NoteVersion{Content: tc.after}))
		if string(got) != tc.want {
			t.Errorf("%s != %s", got, tc.want)
		}
	}
	a, b := strings.Repeat("a\n", 1000)+"old", strings.Repeat("b\n", 1000)+"new"
	if got := noteChanges(session.NoteVersion{Content: a}, session.NoteVersion{Content: b}); len(got) != 1 || *got[0].Removed != a || *got[0].Added != b {
		t.Fatal("lost long change")
	}
}
