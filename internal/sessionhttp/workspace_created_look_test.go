package sessionhttp

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

type createdLookTickets struct{}

func (createdLookTickets) Open(string, string, string) (string, error) { return "t", nil }
func (createdLookTickets) Finish(string, string, string, bool) error   { return nil }
func (createdLookTickets) CreateBacklog(string, string, string, string) (string, error) {
	return "", nil
}
func (createdLookTickets) Start(string, string) error { return nil }

// A workspace created on an existing folder asks for the same first look the
// Look around button starts, once it has a lead (link-folder-look PRD 5);
// groups, guided Documents workspaces and leaderless workspaces do not.
func TestStartCreatedLookAsksForTheAnchoredLookOnlyWithALead(t *testing.T) {
	type call struct{ owner, id, agent, link string }
	var calls []call
	dir := t.TempDir()
	service := folderagent.NewService(folderagent.Deps{
		Store:   folderagent.NewStore(func(id string) (string, error) { return filepath.Join(dir, id), nil }),
		Tickets: createdLookTickets{},
		AssignedRoot: func(_ context.Context, owner, id, agent, link string) (string, string, bool) {
			calls = append(calls, call{owner, id, agent, link})
			return "", "", false // the recheck refuses: nothing starts in this test
		},
	})
	h := &Handler{}
	h.SetFolderManagerService(service)
	workspace := func(change func(*agentworkspace.Workspace)) *agentworkspace.Workspace {
		ws := &agentworkspace.Workspace{ID: "ws", OwnerUserID: "local", Name: "Archive",
			AgentInstances: []agentworkspace.AgentInstance{{ID: "i", Name: "Archive Manager", NodeID: "n", EntryPoint: true}}}
		if change != nil {
			change(ws)
		}
		return ws
	}
	response := map[string]any{}
	h.startCreatedLook(t.Context(), workspace(nil), "anchor", response)
	if len(calls) != 1 || calls[0] != (call{"local", "ws", "Archive Manager", "anchor"}) {
		t.Fatalf("calls = %+v", calls)
	}
	if response["look_started"] != nil {
		t.Fatal("a refused look was reported as started")
	}
	for name, change := range map[string]func(*agentworkspace.Workspace){
		"group":     func(ws *agentworkspace.Workspace) { ws.Kind = "group" },
		"no lead":   func(ws *agentworkspace.Workspace) { ws.AgentInstances = nil },
		"Documents": func(ws *agentworkspace.Workspace) { ws.SharedData = map[string]any{guidedPurposeKey: documentsPurpose} },
	} {
		calls = nil
		h.startCreatedLook(t.Context(), workspace(change), "anchor", map[string]any{})
		if len(calls) != 0 {
			t.Fatalf("%s asked for a look: %+v", name, calls)
		}
	}
}
