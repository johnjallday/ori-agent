package filejanitor

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const SetupDisclosureVersion = 1

// LinkedSetupCandidate is an owner-only view. Path is intentional here, never
// included in generic wizard/model/coordinator payloads or log messages.
type LinkedSetupCandidate struct {
	ReferenceID string `json:"reference_id"`
	Name        string `json:"name"`
	Path        string `json:"path"`
	// AgentsChange says the workspace's agents can change files in the folder
	// now. Setting Filing up there ends that, and the review says so
	// (linked-folder-becomes-place PRD 42).
	AgentsChange bool `json:"agents_change,omitempty"`
}

type LinkedSetupReview struct {
	State             string `json:"state"`
	BuildStation      bool   `json:"build_station,omitempty"`
	station           *stationBuild
	WorkspaceID       string                 `json:"workspace_id"`
	Candidates        []LinkedSetupCandidate `json:"candidates"`
	SelectedReference string                 `json:"reference_id,omitempty"`
	Revision          string                 `json:"review_revision,omitempty"`
	DisclosureVersion int                    `json:"disclosure_version"`
	Monitoring        bool                   `json:"monitoring"`
	Terms             SetupReviewTerms       `json:"terms"`
	CurrentMode       string                 `json:"current_mode,omitempty"`
	OperationID       string                 `json:"operation_id,omitempty"`
	Result            *ScanOperationReceipt  `json:"result,omitempty"`
	// Private binding facts are computed again at commit, never supplied by the
	// client. A reference remains a candidate until that explicit confirmation.
	rootPath           string
	rootIdentity       string
	bindingRevision    string
	settingsDigest     string
	capabilityRevision string
	accessRevision     string
}

type SetupReviewTerms struct {
	DeferDestination   bool        `json:"defer_destination,omitempty"` // this review leaves Filed/ to the first by-kind filing
	PrivacyMode        ContentMode `json:"privacy_mode"`
	FilingRootName     string      `json:"filing_root_name"`
	WatchEvents        []string    `json:"watch_events"`
	DebounceSeconds    int         `json:"debounce_seconds"`
	SettlingSeconds    int         `json:"settling_seconds"`
	DailyScanLocalTime string      `json:"daily_scan_local_time"`
	Timezone           string      `json:"timezone"`
	ExcludesFiled      bool        `json:"excludes_filed"`
}

// ReviewLinkedSetup only reads canonical state. In particular it must not call
// Status (whose persistence health probe creates a state directory), ConfirmSetup
// or an automation method. No raw client path can enter this boundary.
func (s *Service) ReviewLinkedSetup(workspaceID, ownerUserID, referenceID string, monitoring bool) (LinkedSetupReview, error) {
	settings, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return LinkedSetupReview{}, err
	}
	if settings.SetupPreparation == nil {
		return s.reviewLinkedSetup(workspaceID, ownerUserID, referenceID, "", monitoring, false)
	}
	return s.observeLinkedPreparation(workspaceID, ownerUserID, settings)
}

func (s *Service) observeLinkedPreparation(workspaceID, ownerUserID string, settings JanitorSettings) (LinkedSetupReview, error) {
	preparation := settings.SetupPreparation
	if preparation.OwnerUserID != ownerUserID {
		return LinkedSetupReview{State: "repair_required", WorkspaceID: workspaceID}, nil
	}
	current, _, err := s.validateLinkedPreparation(workspaceID, *preparation)
	if err != nil {
		return LinkedSetupReview{State: "preparation_changed", WorkspaceID: workspaceID,
			OperationID: preparation.ID, Revision: preparation.ReviewRevision, Monitoring: preparation.Monitoring, Terms: preparation.Terms}, nil
	}
	current.State, current.Revision, current.OperationID = "preparation_incomplete", preparation.ReviewRevision, preparation.ID
	receipt, found, err := s.preparedScanReceipt(workspaceID, *preparation)
	if err != nil {
		var domainError *SetupError
		if errors.As(err, &domainError) && domainError.Code == CodeInitialReceiptUnavailable {
			current.State = "result_unavailable"
			return current, nil
		}
		return LinkedSetupReview{}, err
	}
	if found && receipt.RootID == settings.RootID && receipt.PrivacyMode == ContentModeMetadataOnly {
		current.State, current.Result = "prepared", &receipt
	}
	return current, nil
}

// ReviewSetupSelection projects the same terms for a trusted workspace-scoped
// picker selection. No directory reference or folder authority is written here.
func (s *Service) ReviewSetupSelection(workspaceID, ownerUserID, selectedPath string, monitoring bool) (LinkedSetupReview, error) {
	if selectedPath == "" {
		return LinkedSetupReview{}, setupErr(CodeFolderChanged, "Choose the folder again.", RepairChooseFolder, nil)
	}
	return s.reviewLinkedSetup(workspaceID, ownerUserID, "", selectedPath, monitoring, false)
}

func (s *Service) reviewLinkedSetup(workspaceID, ownerUserID, referenceID, selectedPath string, monitoring, continuing bool) (LinkedSetupReview, error) {
	return s.reviewSetup(workspaceID, ownerUserID, referenceID, selectedPath, monitoring, continuing, nil)
}

func (s *Service) reviewSetup(workspaceID, ownerUserID, referenceID, selectedPath string, monitoring, continuing bool, station *stationBuild) (LinkedSetupReview, error) {
	var review LinkedSetupReview
	ws, err := s.readWorkspace(workspaceID)
	if err != nil || ws == nil || !linkedSetupOwned(ws, ownerUserID) ||
		(ws.Status != "" && ws.Status != workspace.StatusActive) ||
		strings.EqualFold(ws.Kind, "group") || (station == nil && !ws.HasInstalledCapability(workspace.CapabilityFileJanitor)) {
		return review, setupErr(CodeWorkspaceMissing, "This workspace is unavailable for Filing setup.", "", nil)
	}
	// Folder snapshots carry capability provenance, but lifecycle may already
	// have changed in the primary store before a disk mirror is updated.
	primary, err := s.workspaces.Get(workspaceID)
	if err != nil || primary == nil || !linkedSetupOwned(primary, ownerUserID) ||
		(primary.Status != "" && primary.Status != workspace.StatusActive) {
		return review, setupErr(CodeWorkspaceMissing, "This workspace is unavailable for Filing setup.", "", nil)
	}
	if station != nil && (!station.matches(ws, ownerUserID) || !station.matches(primary, ownerUserID) || (!continuing && (ws.HasInstalledCapability(workspace.CapabilityFileJanitor) || primary.HasInstalledCapability(workspace.CapabilityFileJanitor)))) {
		return review, stationChanged()
	}
	settings, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return review, err
	}
	automation := s.reviewAutomationSettings(settings)
	review = LinkedSetupReview{
		BuildStation: station != nil, station: station, WorkspaceID: workspaceID, Candidates: []LinkedSetupCandidate{},
		DisclosureVersion: SetupDisclosureVersion, Monitoring: monitoring,
		Terms: setupReviewTerms(automation),
	}
	// Purchase provides the workspace, not access or a layout. Its fresh
	// folder review uses the same inside as a station. Previously accepted
	// reviews retain the terms that were actually displayed and hashed.
	if expansionWorkspace(ws) {
		review.Terms.DeferDestination = !continuing || (settings.SetupPreparation != nil && settings.SetupPreparation.Terms.DeferDestination)
	}
	if settings.IsSetUp() && !continuing {
		review.State = "configured"
		review.CurrentMode = "pending"
		switch {
		case settings.ManualScansOnly():
			review.CurrentMode = "manual"
		case !settings.AutomationApprovedAt.IsZero() && settings.Paused:
			review.CurrentMode = "paused"
		case !settings.Paused:
			review.CurrentMode = "monitoring"
		}
		return review, nil
	}
	if !settings.AccessRevokedAt.IsZero() {
		review.State = "revoked"
		return review, nil
	}
	if !continuing && hasJanitorAccessResources(ws) {
		review.State = "repair_required"
		return review, nil
	}
	// A pre-tombstone revoke leaves an empty settings file, as can corruption.
	// Neither is evidence of never-configured state. Keep the explicit picker
	// repair instead of turning a surviving adopted reference into new consent.
	settingsPath, err := s.store.settingsPath(workspaceID)
	if err != nil {
		return review, err
	}
	scanPath, err := s.store.scanStatePath(workspaceID)
	if err != nil {
		return review, err
	}
	for _, path := range []string{settingsPath, scanPath} {
		// A fresh station offer checked by StationAvailable may contain the
		// exact pre-install stop note. Never ignore a scan or a legacy record.
		if station != nil && path == settingsPath && settings.StoppedStationPart == "plot" {
			continue
		}
		if _, err := os.Stat(path); err == nil && !continuing {
			review.State = "repair_required"
			return review, nil
		} else if err != nil && !os.IsNotExist(err) {
			return review, err
		}
	}
	folder, err := s.store.resolver.GetFolderPath(workspaceID)
	if err != nil {
		return review, err
	}
	folder, err = filepath.EvalSymlinks(folder)
	if err != nil {
		return review, err
	}
	for _, ref := range ws.DirectoryReferences {
		if ref.Purpose != "" || !filepath.IsAbs(ref.Path) || ref.ID == "" {
			continue
		}
		candidatePath := filepath.Clean(ref.Path)
		// Check both lexical and resolved containment. Unavailable outside links
		// stay visible as repairable candidates, not quietly ignored in favour
		// of a different same-named folder.
		if isInsideSetupFolder(folder, candidatePath) {
			continue
		}
		if resolved, err := filepath.EvalSymlinks(candidatePath); err == nil && isInsideSetupFolder(folder, resolved) {
			continue
		}
		review.Candidates = append(review.Candidates, LinkedSetupCandidate{
			ReferenceID: ref.ID, Name: ref.Name, Path: candidatePath, AgentsChange: ws.AgentsCanChangeFolder(candidatePath),
		})
	}
	if selectedPath != "" {
		if !expansionWorkspace(ws) || settings.PendingFolderGrant != nil && !continuing {
			return LinkedSetupReview{}, setupErr(CodeFolderChanged, "Open this workspace’s current Filing setup.", RepairRetry, nil)
		}
		root, err := resolveSetupRoot(selectedPath)
		if err != nil || isInsideSetupFolder(folder, root) || isInsideSetupFolder(root, folder) {
			return LinkedSetupReview{}, setupErr(CodeFolderChanged, "Choose an available inbox folder outside the workspace.", RepairChooseFolder, nil)
		}
		// Use one stable provisional ID until the exact confirmed operation
		// creates the scoped link. Its identity joins the normal review digest.
		candidate := LinkedSetupCandidate{ReferenceID: selectedSetupReference(workspaceID, root), Name: filepath.Base(root), Path: root}
		for _, attached := range review.Candidates {
			if attached.ReferenceID == candidate.ReferenceID {
				if attached.Path != root || attached.Name != candidate.Name {
					return LinkedSetupReview{}, setupErr(CodeFolderChanged, "The selected folder link changed.", RepairChooseFolder, nil)
				}
				break
			}
			if attached.Path == root {
				return LinkedSetupReview{}, setupErr(CodeFolderChanged, "This folder is already linked. Review the attached folder instead.", RepairChooseFolder, nil)
			}
		}
		if _, err := ws.GetDirectoryReference(candidate.ReferenceID); err != nil {
			review.Candidates = append(review.Candidates, candidate)
		}
		if referenceID != "" && referenceID != candidate.ReferenceID {
			return LinkedSetupReview{}, setupErr(CodeFolderChanged, "This folder selection changed. Review it again.", RepairChooseFolder, nil)
		}
		referenceID = candidate.ReferenceID
	}
	sort.Slice(review.Candidates, func(i, j int) bool { return review.Candidates[i].ReferenceID < review.Candidates[j].ReferenceID })
	referenceID = strings.TrimSpace(referenceID)
	if referenceID == "" {
		switch len(review.Candidates) {
		case 0:
			review.State = "no_candidate"
			return review, nil
		case 1:
			referenceID = review.Candidates[0].ReferenceID
		default:
			review.State = "choose_folder"
			return review, nil
		}
	}
	var selected *LinkedSetupCandidate
	for i := range review.Candidates {
		if review.Candidates[i].ReferenceID == referenceID {
			selected = &review.Candidates[i]
			break
		}
	}
	if selected == nil {
		return LinkedSetupReview{}, setupErr(CodeFolderChanged, "That attached folder is no longer available. Review the current folder choices.", RepairChooseFolder, nil)
	}
	review.SelectedReference = referenceID
	root, err := resolveSetupRoot(selected.Path)
	if err != nil {
		review.State = "folder_unavailable"
		return review, nil
	}
	info, err := os.Stat(root) // #nosec G304 -- canonical root resolved from an owned directory reference, read-only identity check
	if err != nil || platformFileID(info) == "" {
		review.State = "folder_unavailable"
		return review, nil
	}
	if err := s.ensureRootAvailable(workspaceID, root); err != nil {
		var setupError *SetupError
		if errors.As(err, &setupError) && setupError.Code == CodeFolderConflict {
			review.State = "folder_conflict"
			return review, nil
		}
		return review, err
	}
	if station != nil && (diridentity.Of(info) != station.Look.Witness || selected.ReferenceID != station.Look.ReferenceID) {
		return review, stationChanged()
	}
	review.State, review.rootPath, review.rootIdentity = "review", root, platformFileID(info)
	install, _ := ws.GetInstalledCapability(workspace.CapabilityFileJanitor)
	accessDigest := setupAccessRevision
	if station != nil {
		accessDigest = stationAccess
		install = workspace.InstalledCapability{}
	}
	review.accessRevision, err = accessDigest(ws)
	if err != nil {
		return LinkedSetupReview{}, err
	}
	if !continuing {
		primaryAccess, err := accessDigest(primary)
		if err != nil || primaryAccess != review.accessRevision {
			review.State = "repair_required"
			return review, nil
		}
	}
	// Resource associations are the expected consequence of the reviewed grant,
	// not a new install. Identity/version/removal remain bound.
	install.OwnedResources = nil
	review.capabilityRevision, err = setupDigest(install)
	if err != nil {
		return LinkedSetupReview{}, err
	}
	// Bind the actual candidate set as well as the choice: adding/removing an
	// ambiguous link invalidates an earlier one-candidate confirmation.
	binding := struct {
		Owner, WorkspaceOwner, Root, Identity string
		Review                                LinkedSetupReview
		Install                               workspace.InstalledCapability
	}{strings.TrimSpace(ownerUserID), ws.OwnerUserID, root, review.rootIdentity, review, install}
	review.bindingRevision, err = setupDigest(binding)
	if err != nil {
		return LinkedSetupReview{}, err
	}
	if station != nil {
		review.bindingRevision, err = setupDigest([]any{review.bindingRevision, station})
		if err != nil {
			return LinkedSetupReview{}, err
		}
	}
	review.settingsDigest, err = setupDigest(settings)
	if err != nil {
		return LinkedSetupReview{}, err
	}
	review.Revision, err = setupDigest([]string{review.bindingRevision, review.settingsDigest, review.accessRevision})
	if err != nil {
		return LinkedSetupReview{}, err
	}
	return review, nil
}

func selectedSetupReference(workspaceID, root string) string {
	return uuid.NewSHA1(uuid.NameSpaceURL, []byte("ori-filing-selection\x00"+workspaceID+"\x00"+root)).String()
}

func setupDigest(value any) (string, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:]), nil
}

func linkedSetupOwned(ws *workspace.Workspace, owner string) bool {
	owner = strings.TrimSpace(owner)
	if owner == "" {
		return false
	}
	workspaceOwner := strings.TrimSpace(ws.OwnerUserID)
	if workspaceOwner == "" {
		workspaceOwner = userprofile.LocalUserID
	}
	return workspaceOwner == owner
}

func isInsideSetupFolder(folder, candidate string) bool {
	rel, err := filepath.Rel(folder, candidate)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
