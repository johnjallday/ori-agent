package workspace

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// UpdateChatSetup normally publishes nothing until the probe and grant both
// succeed. A mirror/save failure can, however, be reported after a write. In
// that case compare the actual records before undo, never replace a workspace
// snapshot or roll another person's intervening toolbox edit back by name.
func UpdateChatSetup(store Store, id string, apply func(*Workspace) error) error {
	var before, after chatSetupState
	var staged bool
	err := store.Update(id, func(ws *Workspace) error {
		before = chatSetupStateOf(ws)
		if err := apply(ws); err != nil {
			return err
		}
		after = chatSetupStateOf(ws)
		staged = true
		return nil
	})
	if err == nil || !staged {
		return err
	}
	live, getErr := store.Get(id)
	if getErr != nil {
		return errors.Join(err, fmt.Errorf("could not verify workspace cleanup: check connections, skills and agent access in the workspace toolbox: %w", getErr))
	}
	if sameSetupState(chatSetupStateOf(live), before) {
		return err
	}
	undo := store.Update(id, func(ws *Workspace) error {
		now := chatSetupStateOf(ws)
		if sameSetupState(now, before) {
			return nil
		}
		if !sameSetupState(now, after) {
			return errors.New("workspace access changed during cleanup; later edits were preserved")
		}
		ws.mu.Lock()
		defer ws.mu.Unlock()
		ws.MCPBindings, ws.SkillBindings, ws.AgentMCPAccess, ws.Toolboxes, ws.ToolboxAssignments = before.Connections, before.Skills, before.Access, before.Toolboxes, before.Pins
		return nil
	})
	live, getErr = store.Get(id)
	if getErr != nil {
		return errors.Join(err, undo, errors.New("check connections, skills and agent access in the workspace toolbox; cleanup could not be verified"))
	}
	now := chatSetupStateOf(live)
	if sameSetupState(now, before) {
		return err
	}
	var remaining []string
	for _, b := range now.Connections {
		if newSetupRecord(b, before.Connections, after.Connections) {
			remaining = append(remaining, "connection "+b.ServerName+" ("+b.ID+")")
		}
	}
	for _, b := range now.Skills {
		if newSetupRecord(b, before.Skills, after.Skills) {
			remaining = append(remaining, "skill link "+b.SkillName+" ("+b.ID+")")
		}
	}
	for _, a := range now.Access {
		if newSetupRecord(a, before.Access, after.Access) {
			remaining = append(remaining, "access for "+a.AgentInstanceID)
		}
	}
	for _, a := range now.Pins {
		if newSetupRecord(a, before.Pins, after.Pins) {
			remaining = append(remaining, "assignment for "+a.AgentInstanceID)
		}
	}
	for _, b := range now.Toolboxes {
		if newSetupRecord(b, before.Toolboxes, after.Toolboxes) {
			remaining = append(remaining, fmt.Sprintf("toolbox %s version %d", b.Name, b.Version))
		}
	}
	if len(remaining) > 0 {
		return errors.Join(err, undo, fmt.Errorf("check or remove in the workspace toolbox: %s", strings.Join(remaining, ", ")))
	}
	return errors.Join(err, undo)
}

type chatSetupState struct {
	Connections []MCPBinding
	Skills      []SkillBinding
	Access      []AgentMCPAccess
	Toolboxes   []ToolboxDefinition
	Pins        []AgentToolboxAssignment
}

func chatSetupStateOf(w *Workspace) chatSetupState {
	return chatSetupState{w.GetMCPBindings(), w.GetSkillBindings(), w.ListAgentMCPAccess(), w.GetToolboxes(), w.ListToolboxAssignments()}
}
func sameSetupState[T any](a, b T) bool {
	left, e1 := json.Marshal(a)
	right, e2 := json.Marshal(b)
	return e1 == nil && e2 == nil && bytes.Equal(left, right)
}
func newSetupRecord[T any](value T, before, after []T) bool {
	for _, x := range before {
		if sameSetupState(value, x) {
			return false
		}
	}
	for _, x := range after {
		if sameSetupState(value, x) {
			return true
		}
	}
	return false
}
