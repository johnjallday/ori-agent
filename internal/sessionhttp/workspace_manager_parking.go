package sessionhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

// A workspace's own manager goes to the Trash with its workspace and comes
// back when it is restored (see internal/store/manager_parking.go for where it
// waits). Only the manager this workspace's create operation made is parked,
// decided by the provenance in its definition; an assigned manager, or one
// another workspace still lists, stays in Your Agents.
//
// Trash and parking succeed or fail together: every failure ends with the
// manager either parked and recorded on the trashed row, or back under its
// name with nothing recorded.

// AgentNameFollower moves a best-effort record keyed by an agent's name (the
// Agent Map position, the activity log) from one name to another.
type AgentNameFollower func(ctx context.Context, from, to string) error

// SetAgentNameFollowers wires the records outside this package that follow a
// manager when it is parked or returned.
func (h *Handler) SetAgentNameFollowers(followers ...AgentNameFollower) {
	h.agentNameFollowers = followers
}

func (h *Handler) followAgentName(ctx context.Context, from, to string) {
	for _, follow := range h.agentNameFollowers {
		if follow == nil {
			continue
		}
		if err := follow(ctx, from, to); err != nil {
			logger.Warn("A record kept by agent name did not follow a parked or returned manager", logger.Fields{"error": err.Error()})
		}
	}
}

// parkedManager is one manager this request parked.
type parkedManager struct {
	workspaceID string
	name        string
}

// managerParkError refuses a trash whose manager could not be parked. Nothing
// was moved.
type managerParkError struct {
	name string
	err  error
}

func (e *managerParkError) Error() string {
	return fmt.Sprintf("The workspace was not moved to the Trash: its manager %q could not be moved with it. Try again.", e.name)
}

func (e *managerParkError) Unwrap() error { return e.err }

// managerParking reports whether this server can park managers: an agent
// store that parks (not AGENT_STORE_PATH), a session store that can move
// conversations and verify references, and the folder workspace store.
func (h *Handler) managerParking() (agentstore.ManagerParker, session.AgentSessionRekeyer, bool) {
	parker, parks := h.agentStore.(agentstore.ManagerParker)
	rekeyer, rekeys := h.store.(session.AgentSessionRekeyer)
	_, verified := h.store.(session.AgentReferenceReader)
	return parker, rekeyer, parks && rekeys && verified && h.workspaceStore != nil
}

// ownManagerCandidates lists the names that may be the workspace's own
// manager, the entry agent first, then any other agent its create operation
// made. The store parks only the one whose definition names the workspace.
func ownManagerCandidates(entry string, roster []rosterEntry) []string {
	var names []string
	if name, ok := ownEntryAgentName(entry, roster); ok {
		names = append(names, name)
	}
	for _, instance := range roster {
		name, ok := ownEntryAgentName(instance.Name, roster)
		if !ok {
			continue
		}
		seen := false
		for _, existing := range names {
			seen = seen || strings.EqualFold(existing, name)
		}
		if !seen {
			names = append(names, name)
		}
	}
	return names
}

// parkManagers parks the own manager of each workspace in ids, before any of
// them moves to the Trash. On a failure it puts back what it parked and
// returns a managerParkError.
func (h *Handler) parkManagers(ctx context.Context, ids ...string) ([]parkedManager, error) {
	parker, rekeyer, ok := h.managerParking()
	if !ok {
		return nil, nil
	}
	var parked []parkedManager
	for _, id := range ids {
		ws, err := h.workspaceStore.Get(id)
		if err != nil || ws == nil {
			continue
		}
		for _, name := range ownManagerCandidates(ws.EntryAgentName(), folderRoster(ws)) {
			workspaceID := id
			did, err := parker.ParkWorkspaceManager(ctx, name, workspaceID, h.entryAgentAllowed(ctx, name, workspaceID, func(profile *agent.Agent) bool {
				return profile.WorkspaceManager.ManagesWorkspace(workspaceID)
			}))
			if err != nil {
				h.unparkManagers(ctx, parked)
				return nil, &managerParkError{name: name, err: err}
			}
			if !did {
				continue
			}
			parked = append(parked, parkedManager{workspaceID: workspaceID, name: name})
			// Its conversations must leave the name with it, or a later agent
			// with the same name would list and delete them.
			if _, err := rekeyer.RekeyAgentSessions(ctx, name, session.ParkedAgentName(workspaceID)); err != nil {
				h.unparkManagers(ctx, parked)
				return nil, &managerParkError{name: name, err: err}
			}
			h.followAgentName(ctx, name, session.ParkedAgentName(workspaceID))
			break
		}
	}
	return parked, nil
}

// unparkManagers puts back managers this request parked, after the Trash
// failed. Their conversations return to their names.
func (h *Handler) unparkManagers(ctx context.Context, parked []parkedManager) {
	if len(parked) == 0 {
		return
	}
	parker, rekeyer, ok := h.managerParking()
	if !ok {
		return
	}
	ctx = context.WithoutCancel(ctx)
	for i := len(parked) - 1; i >= 0; i-- {
		p := parked[i]
		if _, _, err := parker.UnparkWorkspaceManager(ctx, p.workspaceID, nil); err != nil {
			logger.Error("A manager could not be put back after its workspace failed to move to the Trash", logger.Fields{"workspace_id": p.workspaceID, "error": err.Error()})
			continue
		}
		alias := session.ParkedAgentName(p.workspaceID)
		if _, err := rekeyer.RekeyAgentSessions(ctx, alias, p.name); err != nil {
			logger.Error("A put-back manager's conversations could not be moved back", logger.Fields{"workspace_id": p.workspaceID, "error": err.Error()})
		}
		h.followAgentName(ctx, alias, p.name)
	}
	h.invalidateAgentRoster()
}

// parkedNameFor returns the name the workspace's manager was parked under by
// this request, or "".
func parkedNameFor(parked []parkedManager, workspaceID string) string {
	for _, p := range parked {
		if p.workspaceID == workspaceID {
			return p.name
		}
	}
	return ""
}

// parkedFor returns this request's parked entries for one workspace.
func parkedFor(parked []parkedManager, workspaceID string) []parkedManager {
	var out []parkedManager
	for _, p := range parked {
		if p.workspaceID == workspaceID {
			out = append(out, p)
		}
	}
	return out
}

// stampParkedManager records on a trashed row the manager parked with it.
func stampParkedManager(sharedData map[string]any, name string) map[string]any {
	if name == "" {
		return sharedData
	}
	if sharedData == nil {
		sharedData = map[string]any{}
	}
	sharedData[session.ParkedManagerSharedDataKey] = map[string]any{"name": name}
	return sharedData
}

// invalidateAgentRoster drops the agent store's cached view of workspace
// agent copies, so a workspace that just left or returned is seen at once.
func (h *Handler) invalidateAgentRoster() {
	if invalidator, ok := h.agentStore.(interface{ InvalidateWorkspaceAgents() }); ok {
		invalidator.InvalidateWorkspaceAgents()
	}
}

// respondActiveWorkBlocksTrash refuses a move to the Trash while a ticket is
// running in the workspace or anything nested in it, as the group-only delete
// always has: trashing would pull the folder, and the manager, out from under
// the run.
func respondActiveWorkBlocksTrash(w http.ResponseWriter, workspaceID string, group bool, blocker string, err error) {
	if err != nil {
		logger.Error("Failed to check active work before moving a workspace to the Trash", logger.Fields{"id": workspaceID, "error": err})
		_ = orihttp.RespondInternalError(w, "Failed to delete workspace")
		return
	}
	noun := "workspace"
	if group {
		noun = "group"
	}
	_ = orihttp.RespondConflict(w, fmt.Sprintf("Stop the running ticket in %q before deleting this %s.", blocker, noun))
}

// recordHomeRemovalParking marks a Home the reviewed removal trashed with the
// manager parked for it. A Home that was deleted rather than trashed, or a
// mark that cannot be written, puts the manager back.
func (h *Handler) recordHomeRemovalParking(ctx context.Context, stationID string, trashed bool, parked []parkedManager) {
	name := parkedNameFor(parked, stationID)
	if name == "" {
		return
	}
	if !trashed {
		h.unparkManagers(ctx, parked)
		return
	}
	row, err := h.store.GetWorkspace(ctx, stationID)
	if err == nil && row != nil {
		row.SharedData = stampParkedManager(row.SharedData, name)
		err = h.store.UpdateWorkspace(ctx, row)
	}
	if err != nil || row == nil {
		h.unparkManagers(ctx, parked)
		return
	}
	h.invalidateAgentRoster()
}

// managerReturn is what restore did with a workspace's parked manager.
type managerReturn struct {
	workspaceID string
	from, to    string
	returned    bool
	// lost: a manager was parked with the workspace but could not be
	// returned. The workspace is restored anyway, in the "set up a Manager"
	// state.
	lost bool
}

// managerNotReturnedMessage is shown when a restored workspace's manager could
// not come back.
const managerNotReturnedMessage = "Its manager could not be brought back. Set up a Manager to work here again."

// returnManager brings back the manager parked with a restored workspace:
// under its old name when that is free, otherwise under the next free name by
// the rule that names a new manager. recorded is the name on the trashed row.
func (h *Handler) returnManager(ctx context.Context, workspaceID, workspaceName, recorded string) managerReturn {
	result := managerReturn{workspaceID: workspaceID, from: recorded}
	parker, rekeyer, ok := h.managerParking()
	if !ok {
		result.lost = recorded != ""
		return result
	}
	propose := func(taken func(string) bool) string { return workspacemanager.Propose(workspaceName, taken) }
	parkedName, name, err := parker.UnparkWorkspaceManager(ctx, workspaceID, propose)
	if err != nil {
		if !errors.Is(err, agentstore.ErrNoParkedManager) {
			logger.Warn("A restored workspace's manager could not be brought back", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
		result.lost = recorded != "" || !errors.Is(err, agentstore.ErrNoParkedManager)
		return result
	}
	result.from, result.to, result.returned = parkedName, name, true
	alias := session.ParkedAgentName(workspaceID)
	if _, err := rekeyer.RekeyAgentSessions(ctx, alias, name); err != nil {
		logger.Error("A returned manager's conversations could not be moved back", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
	h.followAgentName(ctx, alias, name)
	if name != parkedName {
		h.followReturnedManagerName(workspaceID, parkedName, name)
	}
	return result
}

// clearLostManager takes a manager that could not come back out of the
// restored workspace's manager slot, so the workspace shows the existing "set
// up a Manager" state. Without this the workspace's own copy of the agent
// would stand in for it. The copy stays on disk; nothing is deleted.
func (h *Handler) clearLostManager(workspaceID, name string) {
	name = strings.TrimSpace(name)
	if name == "" || h.workspaceTaskStore == nil {
		return
	}
	if err := h.workspaceTaskStore.Update(workspaceID, func(ws *workspace.Workspace) error {
		entryWasLost := strings.EqualFold(strings.TrimSpace(ws.EntryAgentName()), name)
		kept := ws.AgentInstances[:0]
		for _, instance := range ws.AgentInstances {
			if strings.EqualFold(strings.TrimSpace(instance.Name), name) && instance.RoleSource == workspace.RoleSourceCreated {
				continue
			}
			kept = append(kept, instance)
		}
		ws.AgentInstances = kept
		if entryWasLost {
			return ws.SetEntryAgentName("")
		}
		return nil
	}); err != nil {
		logger.Warn("A restored workspace still lists a manager that could not come back", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
}

// followReturnedManagerName points everything in the restored workspace that
// names its manager at the name it came back under.
func (h *Handler) followReturnedManagerName(workspaceID, from, to string) {
	if h.workspaceTaskStore == nil {
		return
	}
	// The copy moves first: saving the renamed roster backfills a copy for any
	// name that has none, which would replace the workspace's own settings with
	// a fresh copy of the global definition.
	if renamer, ok := h.workspaceTaskStore.(workspace.WorkspaceAgentRenamer); ok {
		if err := renamer.RenameWorkspaceAgent(workspaceID, from, to); err != nil {
			logger.Warn("A restored workspace's own copy of its manager kept the old name", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
	}
	if err := h.workspaceTaskStore.Update(workspaceID, func(ws *workspace.Workspace) error {
		workspace.RenameAgentReferences(ws, from, to)
		return nil
	}); err != nil {
		logger.Warn("A restored workspace still names its manager's old name", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
}
