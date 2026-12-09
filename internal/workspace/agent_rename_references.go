package workspace

import (
	"fmt"
	"os"
	"strings"
)

// RenameAgentReferences points everything in one workspace that names an
// agent at a new name: its roster, its entry agent, and the From/To of its
// tickets and scheduled tickets. It is used when a restored workspace's
// manager comes back under the next free name, so nothing outside this one
// workspace changes. Names compare case-insensitively, as the roster does.
func RenameAgentReferences(ws *Workspace, from, to string) {
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if ws == nil || from == "" || to == "" || from == to {
		return
	}
	follow := func(value *string) {
		if strings.EqualFold(strings.TrimSpace(*value), from) {
			*value = to
		}
	}
	for i := range ws.AgentInstances {
		follow(&ws.AgentInstances[i].Name)
	}
	if raw, ok := ws.GetSharedData(sharedDataEntryAgentNameKey); ok {
		if entry, isString := raw.(string); isString && strings.EqualFold(strings.TrimSpace(entry), from) {
			ws.SetSharedData(sharedDataEntryAgentNameKey, to)
		}
	}
	for i := range ws.Tasks {
		follow(&ws.Tasks[i].From)
		follow(&ws.Tasks[i].To)
	}
	for i := range ws.ScheduledTasks {
		follow(&ws.ScheduledTasks[i].From)
		follow(&ws.ScheduledTasks[i].To)
	}
	// A Base's manager that leads it (base-lead-is-your-manager) is named in
	// the Base's role records too; they follow so it comes back as the lead.
	if state := ws.GetAssistantProgramState(); state != nil {
		follow(&state.PrimaryName)
		for i := range state.HomeBindings.Bindings {
			follow(&state.HomeBindings.Bindings[i].AgentName)
		}
		for i := range state.HomeEquipped {
			follow(&state.HomeEquipped[i].AgentName)
		}
		for i := range state.StaffingReceipts {
			follow(&state.StaffingReceipts[i].AgentName)
		}
		ws.SetAssistantProgramState(state)
	}
}

// WorkspaceAgentRenamer moves a workspace's own copy of an agent to a new
// name, keeping its workspace-local settings.
type WorkspaceAgentRenamer interface {
	RenameWorkspaceAgent(workspaceID, from, to string) error
}

// RenameWorkspaceAgent moves the copy under from to to. A workspace with no
// copy under from is left alone; an existing copy under to is never
// overwritten.
func (s *FileStore) RenameWorkspaceAgent(workspaceID, from, to string) error {
	ag, ok, err := s.GetWorkspaceAgent(workspaceID, from)
	if err != nil || !ok {
		return err
	}
	if _, exists, err := s.GetWorkspaceAgent(workspaceID, to); err != nil {
		return err
	} else if exists {
		return fmt.Errorf("the workspace already has an agent copy named %q", to)
	}
	if err := s.SaveWorkspaceAgent(workspaceID, to, ag); err != nil {
		return err
	}
	if s.hasLocalConfig() {
		// An installation-local copy is a reference; the old one is simply no
		// longer listed by the roster.
		return nil
	}
	folder, err := s.GetFolderPath(workspaceID)
	if err != nil {
		return err
	}
	oldDir, err := workspaceAgentDir(folder, from)
	if err != nil {
		return err
	}
	newDir, err := workspaceAgentDir(folder, to)
	if err != nil || newDir == oldDir {
		return err
	}
	return os.RemoveAll(oldDir)
}

// RenameWorkspaceAgent renames the copy in the workspace folder, which is the
// copy the roster reads.
func (s *SyncStore) RenameWorkspaceAgent(workspaceID, from, to string) error {
	if s == nil || s.fileSync == nil {
		return fmt.Errorf("workspace folder storage is unavailable")
	}
	return s.fileSync.RenameWorkspaceAgent(workspaceID, from, to)
}

// RenameWorkspaceAgent forwards through the snapshot decorator.
func (s *AgentSnapshotStore) RenameWorkspaceAgent(workspaceID, from, to string) error {
	renamer, ok := s.Store.(WorkspaceAgentRenamer)
	if !ok {
		return fmt.Errorf("wrapped store cannot rename workspace agent copies")
	}
	return renamer.RenameWorkspaceAgent(workspaceID, from, to)
}
