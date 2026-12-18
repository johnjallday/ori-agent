package workspaceupdates

import (
	"errors"
	"fmt"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Run a concurrent change between the initial identity snapshot and its
// recheck, including on the single allowed retry.
type afterWorkspaceRead struct {
	WorkspaceReader
	change func(string)
}

func (r afterWorkspaceRead) Get(id string) (*workspace.Workspace, error) {
	ws, err := r.WorkspaceReader.Get(id)
	if err == nil {
		r.change(id)
	}
	return ws, err
}

func TestSummary_SeenOnlyChangesWelcome(t *testing.T) {
	f := newRecoveryFixture(t)
	f.create(false)
	before, err := f.service.Summary(t.Context(), "local", "ws")
	if err != nil || before.Welcome.Unread != 0 || f.calls.Load() != 0 {
		t.Fatalf("read started delivery: %+v %v", before, err)
	}
	if _, err := f.service.Reconcile(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	got, err := f.service.Summary(t.Context(), "local", "ws")
	if err != nil || got.Welcome.Unread != 1 {
		t.Fatalf("grouping: %+v %v", got, err)
	}
	message := got.Welcome.Messages[0]
	seen, err := f.service.Acknowledge(t.Context(), "local", "ws", session.WelcomeAcknowledgement{SessionID: got.Welcome.SessionID, MessageID: message.MessageID, Revision: message.Revision})
	if err != nil || seen.Welcome.Unread != 0 {
		t.Fatalf("welcome still unread: %+v %v", seen, err)
	}
	if f.calls.Load() != 1 {
		t.Fatal("unexpected delivery or source calls", f.calls.Load())
	}
}

func TestSummary_RefusesMissingConversationOrLead(t *testing.T) {
	for _, mode := range []string{"deleted conversation", "missing lead", "replacement namesake", "duplicate names"} {
		t.Run(mode, func(t *testing.T) {
			f := newRecoveryFixture(t)
			f.create(false)
			if _, err := f.service.Reconcile(t.Context(), 0); err != nil {
				t.Fatal(err)
			}
			delivery := f.read()
			if mode == "deleted conversation" {
				if err := f.sessions.DeleteSession(t.Context(), delivery.SessionID); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := f.folders.Update("ws", func(ws *workspace.Workspace) error {
					switch mode {
					case "missing lead":
						ws.AgentInstances = nil
					case "replacement namesake":
						ws.AgentInstances[0].ID = "new-instance-same-name"
					case "duplicate names":
						other := ws.AgentInstances[0]
						other.ID = "duplicate-name"
						ws.AgentInstances = append(ws.AgentInstances, other)
					}
					return nil
				}); err != nil {
					t.Fatal(err)
				}
			}
			got, err := f.service.Summary(t.Context(), "local", "ws")
			if err != nil || got.Welcome.State == StateReady {
				t.Fatalf("invalid chat still ready: %+v %v", got, err)
			}
			old := delivery.Messages[0]
			if _, err := f.service.Acknowledge(t.Context(), "local", "ws", session.WelcomeAcknowledgement{SessionID: delivery.SessionID, MessageID: old.MessageID, Revision: old.Revision}); err == nil {
				t.Fatal("stale identity acknowledged old delivery")
			}
			f.assessed.Store(true)
			if _, err := f.service.Reconcile(t.Context(), 0); err != nil {
				t.Fatal(err)
			}
			if mode != "deleted conversation" {
				stored, err := f.sessions.GetSession(t.Context(), delivery.SessionID)
				if err != nil || len(stored.Messages) != 1 {
					t.Fatalf("recovery adopted or rewrote the old conversation: %+v %v", stored, err)
				}
			}
		})
	}
}

func TestSummary_RetriesOneVersionRaceWithoutWeakeningTheFence(t *testing.T) {
	for _, churning := range []bool{false, true} {
		t.Run(fmt.Sprint(churning), func(t *testing.T) {
			f := newRecoveryFixture(t)
			f.create(false)
			reads := 0
			f.service.workspaces = afterWorkspaceRead{f.service.workspaces, func(id string) {
				reads++
				if reads == 1 || churning {
					if err := f.folders.Update("ws", func(ws *workspace.Workspace) error { ws.Name = "Current name"; return nil }); err != nil {
						t.Fatal(err)
					}
				}
			}}
			got, err := f.service.Summary(t.Context(), "local", "ws")
			if reads != 4 {
				t.Fatal("unbounded or missing retry", reads)
			}
			if churning {
				if !errors.Is(err, ErrUnavailable) || got.WorkspaceID != "" {
					t.Fatalf("version fence relaxed: %+v %v", got, err)
				}
			} else if err != nil || got.Name != "Current name" {
				t.Fatalf("benign race did not recover: %+v %v", got, err)
			}
		})
	}
}

func TestSummary_RechecksOwnerAfterIndependentSources(t *testing.T) {
	f := newRecoveryFixture(t)
	f.create(false)
	if _, err := f.sessions.DB().ExecContext(t.Context(), `INSERT INTO users (id, created_at, updated_at) VALUES ('other', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	f.service.workspaces = afterWorkspaceRead{f.service.workspaces, func(id string) {
		if err := f.folders.Update("ws", func(ws *workspace.Workspace) error { ws.OwnerUserID = "other"; return nil }); err != nil {
			t.Fatal(err)
		}
	}}
	got, err := f.service.Summary(t.Context(), "local", "ws")
	if !errors.Is(err, ErrNotFound) || got.WorkspaceID != "" {
		t.Fatalf("late ownership transfer: %+v %v", got, err)
	}
}
