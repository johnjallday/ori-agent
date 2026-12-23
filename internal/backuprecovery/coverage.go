package backuprecovery

import (
	"context"
	"database/sql"
	"sort"
	"strings"
	"time"
)

// maxCoverageFolders bounds one coverage read. Past it the result is marked
// truncated, never reported as a healthy all-clear.
const maxCoverageFolders = 32

const (
	CoverageCovered    = "covered"
	CoverageNotCovered = "not_covered"
	CoverageUnknown    = "unknown"
)

// AdoptedFolder is host-owned input: the stored folder a workspace was created
// from or connected to, or an active Home library root. Path is compared inside
// this package and is never returned in any projection. Name is the folder's
// display name, handed back so the host knows which folder an answer is about.
type AdoptedFolder struct {
	WorkspaceID string
	Name        string
	Path        string
}

// FolderCoverage is one adopted folder's stored-evidence answer. It has no
// path, volume, repository, snapshot or credential field. Reason is a fixed
// code; Provider is a fixed provider id, never a provider-supplied label.
type FolderCoverage struct {
	WorkspaceID         string     `json:"workspace_id"`
	State               string     `json:"state"`
	Reason              string     `json:"reason"`
	Provider            string     `json:"provider,omitempty"`
	CoveringWorkspaceID string     `json:"covering_workspace_id,omitempty"`
	LastCompletedAt     *time.Time `json:"last_completed_at,omitempty"`
	ObservedAt          *time.Time `json:"observed_at,omitempty"`
	// Overdue is Backup & Recovery's own recency policy (Health.Recency) calling
	// the covering backup's last completion too old. The folder is still covered.
	Overdue bool `json:"overdue,omitempty"`
	// FolderName is host-side only: the name the caller gave the folder.
	FolderName string `json:"-"`
}

// CoverageConsole is one installed Backup & Recovery workspace in scope.
// Configured reports a saved configuration, not a successful read.
type CoverageConsole struct {
	WorkspaceID string `json:"workspace_id"`
	Configured  bool   `json:"configured"`
}

type CoverageRead struct {
	Folders  []FolderCoverage  `json:"folders"`
	Consoles []CoverageConsole `json:"consoles"`
	// Complete is false when an in-scope configuration could not be read or
	// either bound truncated the read. Truncated names the folder cap.
	Complete  bool `json:"complete"`
	Truncated bool `json:"truncated"`
}

// ReadFolderCoverage compares host-supplied adopted folders against the stored
// configuration sources and latest observations of the Backup & Recovery
// workspaces among workspaceIDs, in one read transaction. It performs no
// provider, filesystem or credential IO and returns no path. Folders whose
// workspace is not among workspaceIDs are dropped and make the read incomplete.
func (s *Service) ReadFolderCoverage(ctx context.Context, owner string, workspaceIDs []string, folders []AdoptedFolder) (CoverageRead, error) {
	result := CoverageRead{Folders: []FolderCoverage{}, Consoles: []CoverageConsole{}, Complete: true}
	if owner != "local" {
		return result, ErrWorkspaceUnavailable
	}
	release, err := s.enter()
	if err != nil {
		return result, err
	}
	defer release()
	ids, err := scopeIdentities(workspaceIDs)
	if err != nil {
		return result, err
	}
	inScope := map[string]bool{}
	for _, id := range ids {
		inScope[id] = true
	}
	candidates := make([]AdoptedFolder, 0, len(folders))
	seen := map[AdoptedFolder]bool{}
	for _, folder := range folders {
		if seen[folder] {
			continue
		}
		if !inScope[folder.WorkspaceID] {
			result.Complete = false
			continue
		}
		seen[folder] = true
		candidates = append(candidates, folder)
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].WorkspaceID != candidates[j].WorkspaceID {
			return candidates[i].WorkspaceID < candidates[j].WorkspaceID
		}
		return candidates[i].Path < candidates[j].Path
	})
	if len(candidates) > maxCoverageFolders {
		candidates = candidates[:maxCoverageFolders]
		result.Truncated = true
		result.Complete = false
	}

	type configuration struct {
		workspace string
		provider  string
		sources   []string
		state     string
		reason    string
		completed *time.Time
		observed  *time.Time
		overdue   bool
		// Time Machine only: each source's stored inclusion state and the
		// preference exclusions, so a folder deeper than a source is excluded
		// when listed. A deeper folder's own exclusion attribute is not read
		// here (stored-only); Time Machine sources default to adopted folders.
		sourceStates []string
		preferences  *tmPreferences
	}
	var configurations []configuration
	unreadable := false
	err = s.store.transaction(ctx, func(tx *sql.Tx) error {
		truncated, err := s.scanScopedBackupRecords(ctx, tx, owner, ids, maxSummaryWorkspaces, func(row scopedBackupRecord) {
			if row.failure != "" {
				unreadable = true
				return
			}
			console := CoverageConsole{WorkspaceID: row.id}
			if row.record.state != nil && row.record.state.Configuration != nil {
				console.Configured = true
				cfg := row.record.state.Configuration
				status := s.storedStatus(row.record)
				state, reason, completed := configurationCoverage(status)
				entry := configuration{workspace: row.id, provider: cfg.Provider, state: state, reason: reason, completed: completed, overdue: status.Health.Recency == "overdue"}
				// Observation time is not projection time or completion time. Do not
				// attach an earlier configuration's or suspect clock's observation.
				if status.EvidenceCurrent && status.Health.Observation != "clock_suspect" && !status.RemovalPending {
					entry.observed = status.LastSuccessfulRead
				}
				for _, source := range cfg.Sources {
					entry.sources = append(entry.sources, source.Path)
				}
				if observation := row.record.state.Observation; cfg.Provider == providerTimeMachine && status.EvidenceCurrent && observation != nil && observation.TimeMachine != nil {
					entry.sourceStates = append([]string(nil), observation.TimeMachine.Sources...)
					if observation.TimeMachine.PreferencesReadable {
						entry.preferences = &tmPreferences{exclusions: observation.TimeMachine.Exclusions, unresolved: observation.TimeMachine.ExclusionsUnresolved}
					}
				}
				configurations = append(configurations, entry)
			}
			result.Consoles = append(result.Consoles, console)
		})
		unreadable = unreadable || truncated
		return err
	})
	if err != nil {
		return CoverageRead{Folders: []FolderCoverage{}, Consoles: []CoverageConsole{}, Complete: false}, err
	}
	if unreadable {
		result.Complete = false
	}

	rank := map[string]int{CoverageNotCovered: 1, CoverageUnknown: 2, CoverageCovered: 3}
	for _, folder := range candidates {
		row := FolderCoverage{WorkspaceID: folder.WorkspaceID, FolderName: folder.Name}
		if !localPath(folder.Path) {
			row.State, row.Reason = CoverageUnknown, "folder_unavailable"
			result.Folders = append(result.Folders, row)
			continue
		}
		for _, cfg := range configurations {
			index := coveringSource(cfg.sources, folder.Path)
			if index < 0 {
				continue
			}
			state, reason := cfg.state, cfg.reason
			if cfg.provider == providerTimeMachine && state == CoverageCovered {
				state, reason = timeMachineFolderCoverage(folder.Path, cfg.sourceStates, index, cfg.preferences)
			}
			better := rank[state] > rank[row.State]
			if !better && state == row.State && state == CoverageCovered && cfg.completed != nil && row.LastCompletedAt != nil {
				better = cfg.completed.After(*row.LastCompletedAt)
				if cfg.overdue != row.Overdue {
					// A backup inside its own schedule covers the folder, whatever
					// another configuration's overdue one completed.
					better = row.Overdue
				}
			}
			if better {
				row.State, row.Reason, row.Provider, row.CoveringWorkspaceID = state, reason, cfg.provider, cfg.workspace
				row.LastCompletedAt = nil
				row.ObservedAt = cfg.observed
				row.Overdue = state == CoverageCovered && cfg.overdue
				if state == CoverageCovered && cfg.completed != nil {
					at := *cfg.completed
					row.LastCompletedAt = &at
				}
			}
		}
		if row.State == "" {
			switch {
			case unreadable:
				// An unreadable configuration might name this folder: unknown, never
				// a not-covered claim that the stored evidence cannot support.
				row.State, row.Reason = CoverageUnknown, "configuration_unavailable"
			case len(configurations) == 0:
				row.State, row.Reason = CoverageNotCovered, "no_configuration"
			default:
				row.State, row.Reason = CoverageNotCovered, "not_in_any_source"
			}
		}
		result.Folders = append(result.Folders, row)
	}
	return result, nil
}

// coveringSource is the index of a configured source that is the folder or
// one of its ancestors, or -1. Both are clean absolute paths; comparison is
// exact and resolves no links, so a spelling mismatch reads as not covered,
// never as covered. The nearest (longest) such source wins.
func coveringSource(sources []string, folder string) int {
	best := -1
	for i, source := range sources {
		if (folder == source || strings.HasPrefix(folder, source+"/")) && (best < 0 || len(source) > len(sources[best])) {
			best = i
		}
	}
	return best
}

// timeMachineFolderCoverage narrows a covering Time Machine configuration to
// one folder: an excluded source, ancestor or listed folder is not covered;
// anything the stored evidence cannot decide is unknown.
func timeMachineFolderCoverage(folder string, sourceStates []string, index int, preferences *tmPreferences) (string, string) {
	if index >= len(sourceStates) {
		return CoverageUnknown, "evidence_unavailable"
	}
	switch timeMachineFolderState(folder, sourceStates[index], preferences) {
	case timeMachineIncluded:
		return CoverageCovered, "completed_backup_observed"
	case timeMachineExcluded:
		return CoverageNotCovered, "source_excluded"
	default:
		return CoverageUnknown, "evidence_unavailable"
	}
}

// configurationCoverage maps one configuration's stored status to the state it
// gives the folders its sources contain. Only a current observation with at
// least one completed backup covers; evidence that is stale, from an earlier
// configuration, clock-suspect or pending removal is unknown, and so is Time
// Machine evidence read without Full Disk Access.
func configurationCoverage(status Status) (state, reason string, completed *time.Time) {
	switch {
	case status.RemovalPending || status.Health.Observation == "clock_suspect" || status.Health.Recency == "clock_suspect":
		return CoverageUnknown, "evidence_unavailable", nil
	case status.EvidenceCurrent && status.TimeMachine != nil && status.TimeMachine.PermissionRequired:
		return CoverageUnknown, "permission_required", nil
	case status.LastSuccessfulRead == nil:
		return CoverageNotCovered, "no_completed_backup_observed", nil
	case !status.EvidenceCurrent:
		return CoverageUnknown, "evidence_unavailable", nil
	case status.LastCompletedAt == nil:
		return CoverageNotCovered, "no_completed_backup_observed", nil
	case status.Health.Observation == "stale":
		return CoverageUnknown, "evidence_stale", nil
	case status.Health.Observation == "current":
		return CoverageCovered, "completed_backup_observed", status.LastCompletedAt
	default:
		return CoverageUnknown, "evidence_unavailable", nil
	}
}
