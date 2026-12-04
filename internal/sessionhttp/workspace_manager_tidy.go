package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
)

// Managers left behind by deletes made before parking existed are tidied once,
// on the next start. A manager whose workspace is restorable in the Trash is
// parked with it, through the same path a delete uses. A manager whose
// workspace can no longer come back stays in Your Agents and is labelled on
// the Agents page. Nothing is deleted or renamed. Not knowing is not deleted:
// a missing workspace, or anything Ori could not read, means no action.

// ManagerTidyMarker is the data-dir file recording a finished tidy.
const ManagerTidyMarker = "workspace_managers_tidied.json"

// managerWorkspaceState is what Ori positively knows about the workspace an
// own manager was made for.
type managerWorkspaceState int

const (
	managerWorkspaceUnknown    managerWorkspaceState = iota // could not read, or missing: do nothing
	managerWorkspaceLive                                    // nothing to do
	managerWorkspaceRestorable                              // in the Trash and can come back
	managerWorkspaceGone                                    // record gone, or in the Trash and cannot come back
)

// managerWorkspace classifies the workspace an own manager was made for. The
// tidy and the Agents page label both use it, so they follow one rule.
func (h *Handler) managerWorkspace(ctx context.Context, workspaceID string) managerWorkspaceState {
	if workspaceID == "" || h.store == nil {
		return managerWorkspaceUnknown
	}
	row, err := h.store.GetWorkspace(ctx, workspaceID)
	if errors.Is(err, session.ErrWorkspaceNotFound) {
		return managerWorkspaceGone
	}
	if err != nil || row == nil {
		return managerWorkspaceUnknown
	}
	switch row.Status {
	case session.WorkspaceStatusMissing:
		return managerWorkspaceUnknown
	case session.WorkspaceStatusTrashed:
		if workspaceRestorable(row) {
			return managerWorkspaceRestorable
		}
		return managerWorkspaceGone
	default:
		return managerWorkspaceLive
	}
}

// ManagerOfDeletedWorkspace reports whether an own manager's workspace can no
// longer come back, for the "Manager of a deleted workspace" label. The
// caller leaves out agents another workspace still lists.
func (h *Handler) ManagerOfDeletedWorkspace(ctx context.Context, provenance *agent.WorkspaceManagerProvenance) bool {
	if provenance == nil {
		return false
	}
	return h.managerWorkspace(ctx, provenance.WorkspaceID) == managerWorkspaceGone
}

// ManagerTidyReport is what one tidy did. The marker file holds the same.
type ManagerTidyReport struct {
	RanAt    time.Time `json:"ran_at"`
	Parked   []string  `json:"parked"`
	Labelled []string  `json:"labelled"`
	Skipped  []string  `json:"skipped,omitempty"`
	Backup   string    `json:"backup,omitempty"`
	// Complete is false when something could not be read; the tidy then
	// runs again on the next start.
	Complete bool `json:"complete"`
}

// TidyLeftoverManagers runs the one-time tidy. It never fails the start: each
// agent is handled on its own, and an incomplete run is retried next start.
func (h *Handler) TidyLeftoverManagers(ctx context.Context, dataDir string, now func() time.Time) *ManagerTidyReport {
	if now == nil {
		now = time.Now
	}
	parker, _, parks := h.managerParking()
	if !parks || dataDir == "" {
		return nil
	}
	markerPath := filepath.Join(dataDir, ManagerTidyMarker)
	if _, err := os.Stat(markerPath); err == nil {
		return nil
	}
	// The Workspace Directory must be there to know anything about the agents
	// in it; an unmounted drive is "not knowing", retried next start.
	if status, ok := h.agentStore.(interface {
		RootStatus() agentstore.AgentRootStatus
	}); ok && !status.RootStatus().Available {
		return nil
	}
	backuper, canBackup := h.agentStore.(interface{ BackupAgent(name, dest string) error })
	snapshot := agentstore.ReadStaffingSnapshot(ctx, h.agentStore)
	report := &ManagerTidyReport{RanAt: now().UTC(), Parked: []string{}, Labelled: []string{}, Complete: snapshot.Complete}
	backupDir := filepath.Join(dataDir, "recovery", "manager-tidy-"+report.RanAt.Format("20060102T150405Z"))

	for _, profile := range snapshot.Profiles {
		ag, ok := h.agentStore.GetAgent(profile.Name)
		if !ok || ag == nil || ag.WorkspaceManager == nil {
			continue
		}
		workspaceID := ag.WorkspaceManager.WorkspaceID
		switch h.managerWorkspace(ctx, workspaceID) {
		case managerWorkspaceGone:
			report.Labelled = append(report.Labelled, profile.Name)
		case managerWorkspaceRestorable:
			if !canBackup {
				report.Skipped = append(report.Skipped, profile.Name)
				report.Complete = false
				continue
			}
			if err := backuper.BackupAgent(profile.Name, backupDir); err != nil {
				logger.Warn("Left a manager in place: its recovery copy could not be made", logger.Fields{"agent": profile.Name, "error": err.Error()})
				report.Skipped = append(report.Skipped, profile.Name)
				report.Complete = false
				continue
			}
			report.Backup = backupDir
			parked, err := h.parkLeftoverManager(ctx, parker, profile.Name, workspaceID)
			if err != nil {
				logger.Warn("Left a manager in place: it could not be parked with its trashed workspace", logger.Fields{"agent": profile.Name, "error": err.Error()})
				report.Skipped = append(report.Skipped, profile.Name)
				report.Complete = false
				continue
			}
			if parked {
				report.Parked = append(report.Parked, profile.Name)
			}
		case managerWorkspaceUnknown:
			// A missing workspace (a drive that is not connected) or an
			// unreadable record: nothing happens.
		}
	}
	sort.Strings(report.Parked)
	sort.Strings(report.Labelled)
	if len(report.Parked) == 0 {
		report.Backup = ""
		_ = os.RemoveAll(backupDir)
	}
	if report.Complete {
		if data, err := json.MarshalIndent(report, "", "  "); err == nil {
			if err := os.WriteFile(markerPath, append(data, '\n'), 0o600); err != nil {
				logger.Warn("The manager tidy ran but its marker could not be written; it runs again next start", logger.Fields{"error": err.Error()})
			}
		}
	}
	if len(report.Parked) > 0 || len(report.Labelled) > 0 {
		logger.Info("Tidied managers of deleted workspaces", logger.Fields{"parked": len(report.Parked), "labelled": len(report.Labelled), "backup": report.Backup})
	}
	return report
}

// parkLeftoverManager parks a manager whose workspace is already in the Trash,
// through the same store path and still-used check a delete uses, then
// records it on the trashed row. A row that cannot be marked returns it.
func (h *Handler) parkLeftoverManager(ctx context.Context, parker agentstore.ManagerParker, name, workspaceID string) (bool, error) {
	_, rekeyer, _ := h.managerParking()
	parked, err := parker.ParkWorkspaceManager(ctx, name, workspaceID, h.entryAgentAllowed(ctx, name, workspaceID, func(profile *agent.Agent) bool {
		return profile.WorkspaceManager.ManagesWorkspace(workspaceID)
	}))
	if err != nil || !parked {
		return false, err
	}
	done := []parkedManager{{workspaceID: workspaceID, name: name}}
	if _, err := rekeyer.RekeyAgentSessions(ctx, name, session.ParkedAgentName(workspaceID)); err != nil {
		h.unparkManagers(ctx, done)
		return false, err
	}
	h.followAgentName(ctx, name, session.ParkedAgentName(workspaceID))
	row, err := h.store.GetWorkspace(ctx, workspaceID)
	if err == nil && row != nil {
		row.SharedData = stampParkedManager(row.SharedData, name)
		err = h.store.UpdateWorkspace(ctx, row)
	}
	if err != nil || row == nil {
		h.unparkManagers(ctx, done)
		if err == nil {
			err = session.ErrWorkspaceNotFound
		}
		return false, err
	}
	h.invalidateAgentRoster()
	return true, nil
}
