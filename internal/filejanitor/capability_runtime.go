package filejanitor

import (
	"path/filepath"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
)

// CapabilityRuntime adapts this service to the Workspace Capability registry,
// so an installed `file-janitor` record can report health derived from the real
// Janitor service rather than from anything persisted on the workspace (FR-6).
//
// It is deliberately read-only. Installing a capability record must not request
// folder access or start automation (FR-20), so this type implements only
// Runtime — not Installer — and the registry's install hook is a no-op for File
// Janitor by omission rather than by an empty method that could later grow one.
//
// This adapter lives in the Janitor package (not the registry package) so the
// dependency points the right way: the capability registry knows nothing about
// the Janitor, and the Janitor names the registry's small interface.
type CapabilityRuntime struct {
	service *Service
	// automation is the watcher/schedule lifecycle, needed only for removal.
	// It is set after construction because the automation is itself built from
	// the service, so the two cannot be wired in one step.
	automation WatcherLifecycle
}

// NewCapabilityRuntime wraps a Janitor service as a capability runtime. A nil
// service yields a runtime that reports the capability as unavailable rather
// than panicking, so a wiring failure degrades one capability instead of the
// workspace (FR-145).
func NewCapabilityRuntime(service *Service) *CapabilityRuntime {
	return &CapabilityRuntime{service: service}
}

// HasConfiguredJanitorState implements workspacecapability.LegacyStateProbe: it
// reports whether this workspace completed File Janitor setup before
// capabilities existed. A pending requirement is not sufficient.
//
// It is deliberately strict. IsSetUp requires an approved root AND a directory
// reference AND a completed-setup timestamp, so a state file that exists but
// records no grant — a workspace that opened the panel and stopped — is not
// treated as evidence the capability was in use.
func (r *CapabilityRuntime) HasConfiguredJanitorState(workspaceID string) bool {
	if r == nil || r.service == nil || r.service.store == nil {
		return false
	}
	configured, err := r.service.HasConfiguredSetup(workspaceID)
	return err == nil && configured
}

// HasConfiguredSetup reads consent records only. It does not probe or list the
// selected folder, or try to repair readiness for a revoked or missing root.
func (s *Service) HasConfiguredSetup(workspaceID string) (bool, error) {
	settings, err := s.store.LoadSettings(workspaceID)
	return err == nil && settings.IsSetUp(), err
}

// CapabilityStatus derives the File Janitor station/card status for a workspace.
//
// The state is chosen by the required display priority (PRD design 8.4) through
// the registry's shared helper, so this and the Map station can never disagree
// about which of several simultaneous conditions wins.
func (r *CapabilityRuntime) CapabilityStatus(workspaceID string) (workspacecapability.Status, error) {
	if r == nil || r.service == nil {
		return workspacecapability.Status{
			State:  workspacecapability.StatusUnavailable,
			Detail: "Filing is not available.",
		}, nil
	}

	settings, err := r.service.store.LoadSettings(workspaceID)
	if err != nil {
		return workspacecapability.Status{}, err
	}

	if !settings.IsSetUp() {
		return workspacecapability.Status{
			State:      workspacecapability.StatusSetupNeeded,
			Detail:     "Setup was not completed. You can remove this installation.",
			Configured: false,
		}, nil
	}

	readiness := r.service.evaluateReadiness(settings)
	reviewCount := r.pendingReviewCount(workspaceID)

	// Collect every condition that currently applies; the helper picks the one
	// the user most needs to act on.
	applicable := []workspacecapability.StatusState{workspacecapability.StatusWatching}
	if settings.ManualScansOnly() {
		applicable = []workspacecapability.StatusState{workspacecapability.StatusReady}
	}
	if readiness.State == ReadinessNeedsAttention {
		applicable = append(applicable, workspacecapability.StatusNeedsAttention)
	}
	if reviewCount > 0 {
		applicable = append(applicable, workspacecapability.StatusReviewReady)
	}
	if settings.Paused && !settings.ManualScansOnly() {
		applicable = append(applicable, workspacecapability.StatusPaused)
	}

	state := workspacecapability.HighestPriorityStatus(applicable...)
	return workspacecapability.Status{
		State:             state,
		Detail:            capabilityStatusDetail(state, reviewCount),
		ReviewCount:       reviewCount,
		FolderDisplayName: folderDisplayName(settings.RootPath),
		Configured:        true,
	}, nil
}

// pendingReviewCount counts candidates still awaiting a decision.
//
// A scan-state read failure is not escalated: the folder access and automation
// checks in readiness are what report a broken install, and refusing to render
// a station because a count could not be loaded would be a worse outcome than
// rendering it without one.
func (r *CapabilityRuntime) pendingReviewCount(workspaceID string) int {
	state, err := r.service.store.LoadScanState(workspaceID)
	if err != nil {
		logger.Warn("File Janitor could not read scan state for its status", logger.Fields{
			"workspace_id": workspaceID,
			"error":        err.Error(),
		})
		return 0
	}
	count := 0
	for _, candidate := range state.Candidates {
		if candidate.State == CandidatePending {
			count++
		}
	}
	return count
}

// capabilityStatusDetail is the short text shown beside the station and on the
// compact card. Status must always be readable as words, not only as a colour
// or badge (FR-96).
func capabilityStatusDetail(state workspacecapability.StatusState, reviewCount int) string {
	switch state {
	case workspacecapability.StatusNeedsAttention:
		return "Needs attention"
	case workspacecapability.StatusSetupNeeded:
		return "Choose a folder to manage."
	case workspacecapability.StatusReviewReady:
		return strconv.Itoa(reviewCount) + " ready for review"
	case workspacecapability.StatusPaused:
		return "Paused"
	case workspacecapability.StatusWatching:
		return "Watching"
	case workspacecapability.StatusReady:
		return "Ready · Manual scans"
	default:
		return ""
	}
}

// folderDisplayName reduces the managed root to a safe short name for the
// station and console header. The full authorized path stays in Settings; a
// station is not the place to render an entire home-directory path (FR-95).
func folderDisplayName(root string) string {
	trimmed := strings.TrimSpace(root)
	if trimmed == "" {
		return ""
	}
	return filepath.Base(filepath.Clean(trimmed))
}

// SetAutomation gives the runtime the watcher/schedule lifecycle it must stop
// before access is released. Nil leaves removal working but unable to stop
// automation, which the removal path treats as a failure rather than proceeding
// — releasing a folder while a watcher still points at it is the one ordering
// that must not happen (FR-26).
func (r *CapabilityRuntime) SetAutomation(automation WatcherLifecycle) {
	if r == nil {
		return
	}
	r.automation = automation
}

// StopCapabilityAutomation implements workspacecapability.AutomationController.
func (r *CapabilityRuntime) StopCapabilityAutomation(workspaceID string) error {
	if r == nil || r.automation == nil {
		return nil
	}
	return r.automation.RemoveWatcher(workspaceID)
}

// OnCapabilityRemove implements workspacecapability.Remover: it releases the
// folder grant and clears active configuration, keeping the audit journal.
//
// This is the existing revoke path, deliberately reused rather than
// reimplemented. Revoke already stops automation, drops the directory reference
// and binding, clears the settings and any content consent, and stales pending
// candidates while leaving the action journal intact — which is exactly what
// removal must do to the Janitor's own state (FR-26, FR-29).
//
// Automation is passed as nil because the capability service has already
// stopped it by this point; passing it again would be a second RemoveWatcher
// for a watcher that is gone.
func (r *CapabilityRuntime) OnCapabilityRemove(workspaceID string) error {
	if r == nil || r.service == nil {
		return nil
	}
	settings, err := r.service.store.LoadSettings(workspaceID)
	if err != nil {
		return err
	}
	if !settings.IsSetUp() {
		// Nothing was ever granted, so there is nothing to release. Removal of
		// an unconfigured install is a record deletion and no more.
		return nil
	}
	_, err = r.service.RevokeAccess(nil, workspaceID)
	return err
}

// DescribeCapabilityRemoval implements workspacecapability.RemovalDescriber.
//
// Every string here is what the confirmation shows. The folder is named by its
// display name so a confirmation dialog does not render a full home-directory
// path, and the retained list is stated positively: a user uninstalling
// something that has been moving their files needs to know the record of what
// it did survives.
func (r *CapabilityRuntime) DescribeCapabilityRemoval(workspaceID string) (workspacecapability.RemovalFacts, error) {
	if r == nil || r.service == nil {
		return workspacecapability.RemovalFacts{}, nil
	}
	settings, err := r.service.store.LoadSettings(workspaceID)
	if err != nil {
		return workspacecapability.RemovalFacts{}, err
	}
	facts := workspacecapability.RemovalFacts{
		ManagedFolder: folderDisplayName(settings.RootPath),
		RetainedAudit: []string{
			"The history of everything Filing filed, trashed, or restored.",
			"Your settings and past decisions, kept inactive for the record.",
		},
	}
	if settings.IsSetUp() {
		facts.Automation = []string{
			"Watching this folder for new files.",
			"The daily catch-up scan.",
		}
	}
	return facts, nil
}

// Compile-time checks that this adapter satisfies the registry's contracts.
var (
	_ workspacecapability.Runtime              = (*CapabilityRuntime)(nil)
	_ workspacecapability.LegacyStateProbe     = (*CapabilityRuntime)(nil)
	_ workspacecapability.Remover              = (*CapabilityRuntime)(nil)
	_ workspacecapability.AutomationController = (*CapabilityRuntime)(nil)
	_ workspacecapability.RemovalDescriber     = (*CapabilityRuntime)(nil)
)
