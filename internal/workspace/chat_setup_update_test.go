package workspace

import (
	"errors"
	"testing"
)

type postSaveError struct {
	Store
	fail bool
}

func (s *postSaveError) Update(id string, fn func(*Workspace) error) error {
	err := s.Store.Update(id, fn)
	if s.fail && err == nil {
		s.fail = false
		return errors.New("injected post-save error")
	}
	return err
}
func TestFailedChatSaveRestoresOnlyItsConnectionAndToolboxChange(t *testing.T) {
	ws, def := newLegacyBridgeWorkspace(t)
	for _, a := range ws.AgentInstances {
		if _, err := ws.SetToolboxAssignment(AgentToolboxAssignment{AgentInstanceID: a.ID, ToolboxID: def.ID}); err != nil {
			t.Fatal(err)
		}
	}
	s := &postSaveError{NewInMemoryStore(), true}
	if err := s.Save(ws); err != nil {
		t.Fatal(err)
	}
	before := chatSetupStateOf(ws)
	err := UpdateChatSetup(s, ws.ID, func(w *Workspace) error {
		if err := w.UpsertMCPBinding(MCPBinding{ID: "chat", ServerName: "notebook", ExplicitAccess: true, Enabled: true}); err != nil {
			return err
		}
		return w.GrantChatConnections("inst-1", []string{"chat"})
	})
	if err == nil {
		t.Fatal("post-save error hidden")
	}
	after, err := s.Get(ws.ID)
	if err != nil || !sameSetupState(before, chatSetupStateOf(after)) {
		t.Fatalf("rollback lost a binding, assignment or toolbox version: %v", err)
	}
}
