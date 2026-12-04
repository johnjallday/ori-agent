package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// A workspace's own manager goes to the Trash with its workspace. While it is
// there it is "parked": complete, but not one of the owner's agents.
//
// The parked folder sits inside the member store that held the agent, at
// <agents dir>/.parked/<workspace id>/<Name>/. The folder moves untouched
// (definition, image, skills, skill state, MCP servers), and its runtime state
// moves to <state dir>/.parked/<workspace id>/<Name>.json. Every reader of the
// store already skips dot-folders, so a parked manager is invisible to lists,
// lookups, name checks and the staffing snapshot, across restarts, with no
// reader changed. The slot is keyed by workspace ID and the definition's
// workspace_manager.workspace_id must match it; the name decides nothing.
//
// Only *CompositeStore offers parking. With AGENT_STORE_PATH set the store is a
// plain fileStore, nothing is parked, and delete and restore behave as before.

// parkedDirName is the hidden folder parked managers wait in.
const parkedDirName = ".parked"

// ErrNoParkedManager reports that no manager is parked for a workspace: it had
// none, its manager was assigned or shared, or it was trashed before parking.
var ErrNoParkedManager = errors.New("no manager is parked with this workspace")

// ErrParkedManagerUnreadable reports a parked slot that holds no single
// definition naming the workspace. Its files are left exactly where they are.
var ErrParkedManagerUnreadable = errors.New("the manager parked with this workspace could not be read")

// ErrManagerParked refuses a write that would re-create a parked manager in
// the live store, such as a chat turn finishing after its workspace was
// trashed.
var ErrManagerParked = errors.New("this manager is in the Trash with its workspace")

// ManagerParker parks a workspace's own manager with its trashed workspace and
// returns it on restore.
type ManagerParker interface {
	// ParkWorkspaceManager parks name when its definition names workspaceID
	// and allow approves it, under the same fence as the store's guarded
	// delete. An agent that is not that workspace's own manager, is still used
	// elsewhere (allow says no), or cannot be found reports (false, nil). allow
	// receives a detached definition and must not call the agent store.
	ParkWorkspaceManager(ctx context.Context, name, workspaceID string, allow func(*agent.Agent) bool) (bool, error)
	// UnparkWorkspaceManager returns the manager parked for workspaceID under
	// its parked name when that name is free, otherwise under propose(taken).
	// A nil propose returns it under the same name or not at all.
	UnparkWorkspaceManager(ctx context.Context, workspaceID string, propose func(taken func(string) bool) string) (parkedName, name string, err error)
	// ParkedWorkspaceManager reports the name a manager is parked under.
	ParkedWorkspaceManager(workspaceID string) (string, error)
}

// parkableWorkspaceID refuses an ID that is not a safe single folder name.
func parkableWorkspaceID(id string) bool {
	return id != "" && len(id) <= 128 && strings.TrimSpace(id) == id && !strings.HasPrefix(id, ".") &&
		!strings.ContainsAny(id, "/\\\x00\r\n")
}

func (s *fileStore) parkedSlot(workspaceID string) string {
	return filepath.Join(s.agentsDir(), parkedDirName, workspaceID)
}

// removeEmptyParkedDirs removes a parked slot and the .parked folder above it,
// each only when it is empty.
func removeEmptyParkedDirs(slot string) {
	if os.Remove(slot) == nil {
		_ = os.Remove(filepath.Dir(slot))
	}
}

// parkManagerUnlocked moves one of this store's agents into the workspace's
// parked slot. Assumes the lock is held.
func (s *fileStore) parkManagerUnlocked(name, workspaceID string, allow func(*agent.Agent) bool) (bool, error) {
	if s.unreadableErrorUnlocked(name) != nil {
		return false, nil
	}
	// An edit made on disk since Ori loaded the agent is parked as it is on
	// disk, the same way RenameAgent moves it.
	changed, err := s.definitionChangedOnDiskUnlocked(name)
	if err != nil {
		return false, err
	}
	if changed {
		if err := s.reloadAgentUnlocked(name); err != nil {
			return false, nil
		}
	}
	live := s.agents[name]
	if live == nil || isMarkedSystemAgent(live) || !live.WorkspaceManager.ManagesWorkspace(workspaceID) {
		return false, nil
	}
	definition := &agent.Agent{}
	adoptAgentDefinition(definition, cloneAgentDefinition(live))
	definition.DefaultToolbox = live.DefaultToolbox.Clone()
	if !allow(definition) {
		return false, nil
	}
	folder := filepath.Join(s.agentsDir(), name)
	if info, err := os.Lstat(folder); err != nil || !info.IsDir() {
		return false, nil
	}
	if err := s.persistStateUnlocked(name); err != nil {
		return false, err
	}
	slot := s.parkedSlot(workspaceID)
	if _, err := os.Lstat(slot); err == nil {
		// A slot an earlier restore could not empty is kept, not overwritten.
		stale := slot + ".stale-" + time.Now().UTC().Format("20060102T150405.000000000Z")
		if err := os.Rename(slot, stale); err != nil {
			return false, err
		}
	} else if !os.IsNotExist(err) {
		return false, err
	}
	if err := os.MkdirAll(slot, 0o750); err != nil {
		return false, err
	}
	if err := s.stateStore().Park(name, workspaceID); err != nil {
		removeEmptyParkedDirs(slot)
		return false, fmt.Errorf("park manager state: %w", err)
	}
	if err := os.Rename(folder, filepath.Join(slot, name)); err != nil {
		if unparkErr := s.stateStore().Unpark(workspaceID, name, name); unparkErr != nil {
			logger.Warn("Could not put a manager's state back after its folder failed to park", logger.Fields{"agent": name, "error": unparkErr.Error()})
		}
		removeEmptyParkedDirs(slot)
		return false, fmt.Errorf("park manager folder: %w", err)
	}
	delete(s.agents, name)
	delete(s.definitionHashes, name)
	delete(s.knownDefinitions, name)
	delete(s.staffingWitnesses, name)
	if err := s.writeIndexUnlocked(); err != nil {
		logger.Warn("Agent index not updated after parking a manager", logger.Fields{"agent": name, "error": err.Error()})
	}
	return true, nil
}

// parkedManagerUnlocked finds the one parked folder whose definition names
// workspaceID. Assumes the lock is held.
func (s *fileStore) parkedManagerUnlocked(workspaceID string) (string, error) {
	slot := s.parkedSlot(workspaceID)
	entries, err := os.ReadDir(slot)
	if os.IsNotExist(err) {
		return "", ErrNoParkedManager
	}
	if err != nil {
		return "", ErrParkedManagerUnreadable
	}
	found := ""
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") || !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		data, err := os.ReadFile(filepath.Join(slot, entry.Name(), definitionFileName)) // #nosec G304 -- a directory entry under the store's own parked slot
		if err != nil {
			continue
		}
		var definition agent.Agent
		if json.Unmarshal(data, &definition) != nil || !definition.WorkspaceManager.ManagesWorkspace(workspaceID) {
			continue
		}
		if found != "" {
			return "", ErrParkedManagerUnreadable
		}
		found = entry.Name()
	}
	if found == "" {
		return "", ErrParkedManagerUnreadable
	}
	return found, nil
}

// unparkManagerUnlocked moves a parked folder back as name and loads it as it
// is on disk; the definition is never rewritten. Assumes the lock is held.
func (s *fileStore) unparkManagerUnlocked(workspaceID, parkedName, name string) error {
	slot := s.parkedSlot(workspaceID)
	parked := filepath.Join(slot, parkedName)
	target := filepath.Join(s.agentsDir(), name)
	if _, err := os.Lstat(target); err == nil {
		return ErrStaffingNameTaken
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(parked, target); err != nil {
		return fmt.Errorf("return parked manager: %w", err)
	}
	if err := s.stateStore().Unpark(workspaceID, parkedName, name); err != nil {
		logger.Warn("A returned manager's statistics could not be moved back", logger.Fields{"agent": name, "error": err.Error()})
	}
	if err := s.reloadAgentUnlocked(name); err != nil || s.agents[name] == nil {
		delete(s.unreadable, name)
		if moveErr := os.Rename(target, parked); moveErr != nil {
			logger.Warn("A returned manager could not be loaded or parked again", logger.Fields{"agent": name, "error": moveErr.Error()})
		} else if parkErr := s.stateStore().Park(name, workspaceID); parkErr == nil && name != parkedName {
			_ = os.Rename(s.stateStore().parkedPath(workspaceID, name), s.stateStore().parkedPath(workspaceID, parkedName))
		}
		return ErrParkedManagerUnreadable
	}
	removeEmptyParkedDirs(slot)
	return nil
}

// nameTakenUnlocked is the strict-create rule: any loaded, unreadable or
// retired record in either member, compared case-insensitively, and any folder
// already at the target path. Assumes the member locks are held.
func nameTakenUnlocked(target *fileStore, members []*fileStore, candidate string) bool {
	if staffingCreateNameAvailable(StaffingSnapshot{}, candidate) != nil || strings.HasPrefix(candidate, ".") {
		return true
	}
	for _, member := range members {
		for existing := range member.agents {
			if strings.EqualFold(existing, candidate) {
				return true
			}
		}
		for existing := range member.unreadable {
			if strings.EqualFold(existing, candidate) {
				return true
			}
		}
	}
	_, err := os.Lstat(filepath.Join(target.agentsDir(), candidate))
	return !os.IsNotExist(err)
}

// withParkingLocks holds the composite's root selection and each usable
// member's mutation lock, in the order the staffing fence takes them. root is
// nil when the Workspace Directory is unavailable.
func (c *CompositeStore) withParkingLocks(ctx context.Context, use func(system, root *fileStore) error) error {
	c.mu.RLock()
	defer c.mu.RUnlock()
	system, ok := c.system.(*fileStore)
	if !ok {
		return ErrStaffingSourceChanged
	}
	system.mu.Lock()
	defer system.mu.Unlock()
	var root *fileStore
	if c.root != nil && c.root != system && inspectAgentRoot(c.rootPath) == "" {
		root = c.root
		root.mu.Lock()
		defer root.mu.Unlock()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return use(system, root)
}

// ParkWorkspaceManager implements ManagerParker.
func (c *CompositeStore) ParkWorkspaceManager(ctx context.Context, name, workspaceID string, allow func(*agent.Agent) bool) (parked bool, err error) {
	name = strings.TrimSpace(name)
	if name == "" || allow == nil || !parkableWorkspaceID(workspaceID) {
		return false, nil
	}
	err = c.withParkingLocks(ctx, func(system, root *fileStore) error {
		// The root first, as owner() looks: an older copy in the data dir never
		// stands in for the user's agent.
		for _, member := range []*fileStore{root, system} {
			if member == nil {
				continue
			}
			if _, ok := member.agents[name]; !ok {
				continue
			}
			var parkErr error
			parked, parkErr = member.parkManagerUnlocked(name, workspaceID, allow)
			return parkErr
		}
		return nil
	})
	if errors.Is(err, ErrStaffingSourceChanged) {
		return false, nil
	}
	if parked {
		c.InvalidateWorkspaceAgents()
	}
	return parked, err
}

// findParkedLocked returns the member holding workspaceID's parked manager and
// the name it is parked under. While the Workspace Directory is missing (an
// unmounted drive), "not in the data dir" cannot be told apart from "none":
// that is ErrAgentRootUnavailable, never ErrNoParkedManager. Assumes
// withParkingLocks is held.
func findParkedLocked(c *CompositeStore, system, root *fileStore, workspaceID string) (*fileStore, string, error) {
	for _, member := range []*fileStore{root, system} {
		if member == nil {
			continue
		}
		name, err := member.parkedManagerUnlocked(workspaceID)
		if errors.Is(err, ErrNoParkedManager) {
			continue
		}
		return member, name, err
	}
	if root == nil && inspectAgentRoot(c.rootPath) == RootReasonMissing {
		return nil, "", ErrAgentRootUnavailable
	}
	return nil, "", ErrNoParkedManager
}

// ParkedWorkspaceManager implements ManagerParker.
func (c *CompositeStore) ParkedWorkspaceManager(workspaceID string) (name string, err error) {
	if !parkableWorkspaceID(workspaceID) {
		return "", ErrNoParkedManager
	}
	err = c.withParkingLocks(context.Background(), func(system, root *fileStore) error {
		var findErr error
		_, name, findErr = findParkedLocked(c, system, root, workspaceID)
		return findErr
	})
	return name, err
}

// UnparkWorkspaceManager implements ManagerParker.
func (c *CompositeStore) UnparkWorkspaceManager(ctx context.Context, workspaceID string, propose func(taken func(string) bool) string) (parkedName, name string, err error) {
	if !parkableWorkspaceID(workspaceID) {
		return "", "", ErrNoParkedManager
	}
	err = c.withParkingLocks(ctx, func(system, root *fileStore) error {
		owner, parked, findErr := findParkedLocked(c, system, root, workspaceID)
		if findErr != nil {
			return findErr
		}
		parkedName = parked
		members := []*fileStore{system}
		if root != nil {
			members = append(members, root)
		}
		taken := func(candidate string) bool { return nameTakenUnlocked(owner, members, candidate) }
		name = parked
		if taken(name) {
			if propose == nil {
				return ErrStaffingNameTaken
			}
			name = propose(taken)
			if name == "" || taken(name) {
				return ErrStaffingNameTaken
			}
		}
		return owner.unparkManagerUnlocked(workspaceID, parked, name)
	})
	if err != nil {
		return parkedName, "", err
	}
	c.InvalidateWorkspaceAgents()
	return parkedName, name, nil
}

// BackupAgent copies one of the user's agents (its folder and its runtime
// state) into dest/<Name>/, so a startup tidy keeps a recovery copy of what
// it is about to move. Nothing is moved or changed.
func (c *CompositeStore) BackupAgent(name, dest string) error {
	return c.withParkingLocks(context.Background(), func(system, root *fileStore) error {
		for _, member := range []*fileStore{root, system} {
			if member == nil {
				continue
			}
			if _, ok := member.agents[name]; !ok {
				continue
			}
			target := filepath.Join(dest, name)
			if err := copyTree(filepath.Join(member.agentsDir(), name), target, nil); err != nil {
				return err
			}
			state, err := os.ReadFile(member.stateStore().path(name)) // #nosec G304 -- the store's own state file
			if os.IsNotExist(err) {
				return nil
			}
			if err != nil {
				return err
			}
			// #nosec G703 -- target is the caller's recovery folder joined with the name of an agent this store already holds (a single folder name, never a request value).
			return os.WriteFile(filepath.Join(target, ".runtime_state.json"), state, 0o600)
		}
		return fmt.Errorf("agent %q not found", name)
	})
}

// hasParkedManager reports whether a manager is parked for workspaceID in
// either member, without loading it.
func (c *CompositeStore) hasParkedManager(workspaceID string) bool {
	if !parkableWorkspaceID(workspaceID) {
		return false
	}
	c.mu.RLock()
	root := c.root
	c.mu.RUnlock()
	for _, member := range []memberStore{c.system, root} {
		fs, ok := member.(*fileStore)
		if !ok || fs == nil {
			continue
		}
		if info, err := os.Stat(fs.parkedSlot(workspaceID)); err == nil && info.IsDir() {
			return true
		}
	}
	return false
}
