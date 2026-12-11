package filejanitor

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/logger"

	workspace "github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
)

// LegacyBindingAlias is the alias of the workspace MCP binding scoped to the
// approved inbox root. It is separate from the workspace's own files binding so
// the janitor root can carry a strictly smaller tool allowlist than the
// workspace folder does.
//
// The value is frozen at its pre-rename spelling: it is already persisted as
// the MCPBinding.Alias on every existing workspace's workspace.json. Every
// lookup that finds, repairs, or removes the Janitor's own binding matches on
// this exact alias; changing it would orphan the existing binding and leave an
// upgraded workspace looking for one that no longer answers to its own name.
const LegacyBindingAlias = "downloads_janitor_root"

// filesystemServerName is the MCP server template both bindings instantiate.
const filesystemServerName = "filesystem"

// JanitorReadTools is the complete set of filesystem MCP tools the Curator
// agent may use against the approved root: listing and metadata only.
//
// Everything absent from this list is absent by design. `read_file` is excluded
// so metadata-only mode cannot read contents (FR-113), and every mutation tool
// (`move_file`, `delete_file`, `copy_file`, `write_file`, `create_directory`)
// is excluded so the agent can never mutate the folder (FR-112). Approved moves
// are issued by the Janitor service itself, not through the agent's tools.
var JanitorReadTools = []string{
	"list_directory",
	"list_directory_with_sizes",
	"search_files",
	"get_file_info",
}

// forbiddenAgentTools are the tools that must never appear on the Janitor
// binding. Listed explicitly so a regression is caught by name rather than by
// the allowlist happening to be short.
var forbiddenAgentTools = []string{
	"read_file",
	"read_text_file",
	"read_media_file",
	"move_file",
	"delete_file",
	"copy_file",
	"write_file",
	"edit_file",
	"create_directory",
}

// Setup failure codes. They are stable identifiers the UI maps to a repair
// action; the accompanying message is the only thing shown to the user, so raw
// OS error text never reaches the client (FR-110).
const (
	CodeInvalidPath        = "invalid_path"
	CodeRootMissing        = "root_missing"
	CodeNotADirectory      = "not_a_directory"
	CodePermissionDenied   = "permission_denied"
	CodeDestinationBlocked = "destination_blocked"
	CodeBindingFailed      = "binding_failed"
	CodePersistenceFailed  = "persistence_failed"
	CodeWorkspaceMissing   = "workspace_missing"
	CodeNotConfigured      = "not_configured"
	CodePending            = "pending"
	// CodeFolderConflict reports a folder already managed by another
	// workspace's File Janitor, including one that merely contains or sits
	// inside it (FR-49).
	CodeFolderConflict        = "folder_conflict"
	CodeFolderChanged         = "folder_changed"
	CodePrivacyReviewRequired = "privacy_review_required"
)

// Repair actions the UI can offer for a failing component.
const (
	RepairChooseFolder    = "choose_folder"
	RepairGrantPermission = "grant_permission"
	RepairRelinkFolder    = "relink_folder"
	RepairRetry           = "retry"
)

// SetupError is a user-relayable setup or readiness failure. Code and Message
// are safe to return over the API; cause is kept for server logs only and is
// never serialized.
type SetupError struct {
	Code    string
	Message string
	Repair  string
	// ConflictWorkspaceID names the workspace already managing the requested
	// folder, for a folder_conflict. It lets the UI offer a route to that
	// workspace instead of leaving the user to find it (FR-49). It is only ever
	// returned to the authorized local owner, who is the only caller that
	// reaches this code path at all.
	ConflictWorkspaceID string
	cause               error
}

func (e *SetupError) Error() string {
	if e == nil {
		return ""
	}
	if e.cause != nil {
		return fmt.Sprintf("%s: %s (%v)", e.Code, e.Message, e.cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *SetupError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

func setupErr(code, message, repair string, cause error) *SetupError {
	return &SetupError{Code: code, Message: message, Repair: repair, cause: cause}
}

// permissionGuidance is the actionable message for a folder Ori is not allowed
// to read. On macOS it names the specific Files & Folders control; it never
// asks for Full Disk Access, which is broader than this feature needs (FR-16).
func permissionGuidance(label string) string {
	if label == "" {
		label = "this folder"
	}
	if runtime.GOOS == "darwin" {
		return fmt.Sprintf("Ori does not have permission to read %s. Open System Settings → Privacy & Security → Files and Folders, allow Ori access to the folder, then try again.", label)
	}
	return fmt.Sprintf("Ori does not have permission to read %s. Check the folder's permissions and try again.", label)
}

// WorkspaceStore is the slice of workspace persistence the Janitor needs:
// reading a workspace and atomically updating it.
type WorkspaceStore interface {
	Get(id string) (*workspace.Workspace, error)
	Update(id string, fn func(*workspace.Workspace) error) error
}

// FolderWorkspaceSource reads the canonical workspace.json record. Template
// provenance — including the directory requirement this feature was created
// for — has no SQLite column, so a store whose Get serves the SQLite mirror
// returns it empty. Stores that can reach disk implement this, and the service
// prefers it whenever provenance matters.
type FolderWorkspaceSource interface {
	GetFolderWorkspace(id string) (*workspace.Workspace, error)
}

// Service owns File Janitor setup and readiness for every workspace. It is
// the only component that resolves a user's folder selection into a configured
// root, and the only one that grants the workspace's Janitor MCP binding.
type Service struct {
	store      *Store
	workspaces WorkspaceStore
	scanner    *Scanner
	mover      Mover
	// conditionalMover files reviewed documents into chosen folders and puts them
	// back; the legacy category path keeps using mover.
	conditionalMover ConditionalMover
	exampleMemory    exampleMemory
	// suggestionModel reaches the Filing agent's own model for "Ask <agent> what
	// to send" (send_suggestion.go); nil leaves the agent slice unavailable.
	suggestionModel SuggestionModel
	trash           TrashRemover
	notifier        Notifier
	provider        ClassificationProvider
	// The host receives only durable applied/undone action IDs. Learning may
	// fail independently; it never changes the user's file-action result.
	reviewedKnowledge ReviewedKnowledgeObserver
	// automation reports whether the watcher and daily schedule are actually
	// registered. Until it is wired, those checks stay pending — which keeps a
	// workspace out of Ready rather than overstating what is running.
	automation AutomationStatus
	now        func() time.Time
	// claimMu serializes folder claims across workspaces.
	//
	// The conflict check reads every other workspace's settings and then writes
	// this one's, so two setups running at once can both observe an unclaimed
	// folder and both take it. The window is narrow but reachable — two browser
	// tabs, or a blueprint setup racing an in-place one — and the result is two
	// File Janitors proposing and acting on the same files.
	//
	// Setup is rare and user-initiated, so serializing the whole claim (check,
	// grant, persist) costs nothing worth optimizing.
	claimMu sync.Mutex
	// prepareMu single-flights explicit setup confirmations. Setup is rare; a
	// bounded service lock avoids a permanent per-workspace lock registry.
	buildActivity    buildActivity
	prepareMu        sync.Mutex
	stationLook      func(string, string) (StationLook, error)
	stationInstaller StationInstaller
	placementMemory  placementMemory
	stationRead      stationReadHost
}

// NewService wires the Janitor service to its settings store and the workspace
// store that owns directory references and MCP bindings.
func NewService(store *Store, workspaces WorkspaceStore) *Service {
	return &Service{store: store, workspaces: workspaces, scanner: NewScanner(store, workspaces), now: time.Now}
}

// ReviewedKnowledgeObserver is a best-effort host-owned evidence notification
// seam. Neither file names/paths nor journal objects cross it. A missed event
// is recovered later from durable journal state; an observer cannot approve
// memory or change the outcome of a user's file operation.
type ReviewedKnowledgeObserver interface {
	MoveApplied(workspaceID, actionID string)
	UndoSucceeded(workspaceID, actionID string)
}

func (s *Service) SetReviewedKnowledgeObserver(observer ReviewedKnowledgeObserver) {
	if s != nil {
		s.reviewedKnowledge = observer
	}
}

// Learning is a consequence of a file action, never part of its transaction.
// A host observer failure must not make a durable applied move/undo look
// replayable or change the user's receipt. No source paths enter this seam.
func (s *Service) notifyReviewedKnowledge(workspaceID, actionID string, undone bool) {
	if s == nil || s.reviewedKnowledge == nil {
		return
	}
	defer func() {
		if recover() != nil {
			logger.Warn("File Janitor reviewed-knowledge notification deferred", logger.Fields{
				"workspace_id": workspaceID, "action_id": actionID,
			})
		}
	}()
	if undone {
		s.reviewedKnowledge.UndoSucceeded(workspaceID, actionID)
	} else {
		s.reviewedKnowledge.MoveApplied(workspaceID, actionID)
	}
}

// Status is the full setup/readiness picture for one workspace.
type Status struct {
	Guidance  CuratorGuidanceStatus `json:"guidance"`
	Settings  JanitorSettings       `json:"settings"`
	Readiness Readiness             `json:"readiness"`
	// Applies reports whether this workspace is a File Janitor workspace at
	// all. The UI mounts its panel only when it is true, so the Janitor surface
	// never appears on an unrelated workspace.
	Applies bool `json:"applies"`
	// Privacy states in plain language what Ori reads and where anything read
	// goes. It travels with every status response so no surface can show the
	// feature without showing its privacy posture.
	Privacy PrivacyState `json:"privacy"`
	// Suggestion describes the folder the workspace's template asked for. It is
	// present before setup so the UI can pre-fill the picker; it is never a
	// resolved path and never implies access.
	Suggestion      *SetupSuggestion `json:"suggestion,omitempty"`
	DownloadsReview string           `json:"downloads_review,omitempty"`
	DocumentsReview bool             `json:"documents_review,omitempty"`
}

// SetupSuggestion is the unresolved folder request recorded on the workspace at
// creation time, echoed back for the setup card.
type SetupSuggestion struct {
	Key                  string `json:"key"`
	Label                string `json:"label,omitempty"`
	SuggestedPath        string `json:"suggested_path,omitempty"`
	AccessDisclosure     string `json:"access_disclosure,omitempty"`
	ReviewSelectedFolder bool   `json:"review_selected_folder,omitempty"`
	// FilingRootName is the destination folder name that will be created inside
	// the chosen root, so the card can state exactly where files will go.
	FilingRootName string `json:"filing_root_name"`
	// DailyScanLocalTime is the catch-up time the card shows, in local time.
	DailyScanLocalTime string `json:"daily_scan_local_time"`
}

// DirectoryRequirementKey is the directory key the built-in Downloads Janitor
// preset declares, and the key already recorded in every existing workspace's
// TemplateProvenance. New blueprints may declare the canonical
// `file-janitor-root` instead; MatchesDirectoryRequirementKey accepts both
// (FR-134).
const DirectoryRequirementKey = "downloads-root"

// matchesDirectoryRequirementKey reports whether a declared directory
// requirement belongs to File Janitor, under either the legacy preset key or
// the canonical one. Every lookup goes through this rather than comparing
// against DirectoryRequirementKey directly, so a workspace created from a new
// blueprint is not treated as having no folder requirement at all.
func matchesDirectoryRequirementKey(key string) bool {
	return workspacecapability.FileJanitorDefinition().Setup.MatchesDirectoryRequirementKey(key)
}

// ApproveAutomation records the user's explicit approval of unattended work and
// resumes it.
//
// It exists as its own operation, rather than a Paused=false write, because
// approval and pausing answer different questions. Approval is a one-time
// statement that the user was shown what the watcher and the daily scan do and
// said yes; pausing is a reversible operational choice afterwards. Collapsing
// them would make "the user paused it" indistinguishable from "the user never
// approved it", and setup would keep reporting itself unfinished for a
// workspace that is merely quiet.
//
// Idempotent: the approval timestamp is written once and a repeat call simply
// resumes, so a retry after a timeout cannot rewrite when consent was given.
func (s *Service) ApproveAutomation(workspaceID string) (Status, error) {
	if _, err := s.store.UpdateSettings(workspaceID, func(settings *JanitorSettings) error {
		if settings.AutomationApprovedAt.IsZero() {
			settings.AutomationApprovedAt = s.clock()
		}
		recordMonitoringDecision(settings)
		invalidateSetupPreparation(settings)
		settings.Paused = false
		settings.LastAssistedAutomation = nil
		return nil
	}); err != nil {
		return Status{}, err
	}
	return s.Status(workspaceID)
}

// SetPaused pauses or resumes unattended scanning. It changes nothing else:
// settings, pending candidates, and history all survive, so resuming picks up
// where the user left off.
func (s *Service) SetPaused(workspaceID string, paused bool) (Status, error) {
	if _, err := s.store.UpdateSettings(workspaceID, func(settings *JanitorSettings) error {
		if err := refuseUnreviewedManualActivation(*settings, paused); err != nil {
			return err
		}
		settings.Paused = paused
		invalidateSetupPreparation(settings)
		settings.LastAssistedAutomation = nil
		return nil
	}); err != nil {
		return Status{}, err
	}
	return s.Status(workspaceID)
}

// readWorkspace loads a workspace, preferring the canonical folder record so
// callers see fields (template provenance above all) that the SQLite mirror
// does not carry.
func (s *Service) readWorkspace(workspaceID string) (*workspace.Workspace, error) {
	if s == nil || s.workspaces == nil {
		return nil, errors.New("workspace storage is unavailable")
	}
	return readWorkspaceRecord(s.workspaces, workspaceID)
}

// readWorkspaceRecord prefers the canonical folder record and falls back to the
// store's own Get. Shared by the service and the scanner so both agree on where
// a workspace's truth lives.
func readWorkspaceRecord(store WorkspaceStore, workspaceID string) (*workspace.Workspace, error) {
	if store == nil {
		return nil, errors.New("workspace storage is unavailable")
	}
	if folders, ok := store.(FolderWorkspaceSource); ok {
		if ws, err := folders.GetFolderWorkspace(workspaceID); err == nil && ws != nil {
			return ws, nil
		}
	}
	return store.Get(workspaceID)
}

// AppliesTo reports whether File Janitor belongs to a workspace: one that has
// the capability installed, one created from the built-in template, or one
// already configured. Every UI surface — the Map station, the Details card, the
// console — mounts on this answer, and it is decided server-side from what is
// persisted rather than trusted from the client.
//
// The install record is checked FIRST because it is the only signal an in-place
// install leaves. A workspace the user installed File Janitor into has no
// template provenance, no settings until setup finishes, and no pending
// directory requirement until the wizard runs — so without this, installing
// succeeded and then nothing appeared anywhere, which is indistinguishable from
// the install having failed (FR-93).
func (s *Service) AppliesTo(workspaceID string) bool {
	if settings, err := s.store.LoadSettings(workspaceID); err == nil && settings.IsSetUp() {
		return true
	}
	ws, err := s.readWorkspace(workspaceID)
	if err != nil || ws == nil {
		return false
	}
	if ws.HasInstalledCapability(workspace.CapabilityFileJanitor) {
		return true
	}
	if ws.IsFromTemplate(LegacyTemplateID) {
		return true
	}
	for _, req := range ws.PendingDirectoryRequirements() {
		if matchesDirectoryRequirementKey(req.Key) {
			return true
		}
	}
	return false
}

// ExpansionRunPrefix identifies the normal creator's HQ Filing operation. It
// selects the reviewed setup presentation only; it is not proof of payment.
const ExpansionRunPrefix = "filing-expansion:"

func expansionWorkspace(ws *workspace.Workspace) bool {
	p := ws.GetTemplateProvenance()
	return !ws.IsAnchored() && p != nil && p.Builtin && p.TemplateID == "file-janitor" &&
		p.AssistantSetup != nil && strings.HasPrefix(p.AssistantSetup.RunID, ExpansionRunPrefix)
}

// LegacyTemplateID is the built-in template a Downloads Janitor workspace was
// created from, before the blueprint was retired in favor of File Janitor. It
// persists in every such workspace's TemplateProvenance, so AppliesTo must keep
// recognizing it by this exact value.
const LegacyTemplateID = "downloads-janitor"

// Status returns the workspace's settings plus a fresh readiness evaluation.
func (s *Service) Status(workspaceID string) (Status, error) {
	settings, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return Status{}, err
	}
	return s.statusWithSettings(workspaceID, settings), nil
}

func (s *Service) statusWithSettings(workspaceID string, settings JanitorSettings) Status {
	status := Status{
		Guidance:        s.CuratorGuidance(workspaceID),
		Settings:        settings,
		Readiness:       s.evaluateReadiness(settings),
		DocumentsReview: settings.IsSetUp() && documentsFolder(settings.RootPath),
		Applies:         s.AppliesTo(workspaceID),
		Privacy:         s.Privacy(settings),
	}
	if !settings.IsSetUp() {
		status.Suggestion = s.suggestion(workspaceID, settings)
	}
	return status
}

// suggestion reads the unresolved directory requirement recorded on the
// workspace at creation. A workspace whose provenance is missing still gets a
// usable card: the caller sees the defaults, not an error.
func (s *Service) suggestion(workspaceID string, settings JanitorSettings) *SetupSuggestion {
	out := &SetupSuggestion{
		Key:                DirectoryRequirementKey,
		FilingRootName:     settings.FilingRootName,
		DailyScanLocalTime: settings.DailyScanLocalTime,
	}
	ws, err := s.readWorkspace(workspaceID)
	if err != nil || ws == nil {
		return out
	}
	out.ReviewSelectedFolder = expansionWorkspace(ws) && settings.AccessRevokedAt.IsZero()
	for _, req := range ws.PendingDirectoryRequirements() {
		if !matchesDirectoryRequirementKey(req.Key) && len(ws.PendingDirectoryRequirements()) > 1 {
			continue
		}
		out.Key = req.Key
		out.Label = req.Label
		out.SuggestedPath = req.SuggestedPath
		out.AccessDisclosure = req.AccessDisclosure
		break
	}
	if recipe, ok := ws.TemplateAutomationRecipeFor(out.Key); ok && recipe.DailyScan != nil {
		if normalized, err := workspace.NormalizeLocalTimeOfDay(recipe.DailyScan.LocalTime); err == nil {
			out.DailyScanLocalTime = normalized
		}
	}
	return out
}

// SetupRequest is a user-confirmed folder selection. Path is the only
// caller-supplied path anywhere in the feature, and it is accepted exactly once
// — at explicit confirmation — after which every later path is derived from the
// stored root.
type SetupRequest struct {
	WorkspaceID string
	// Path is the folder the user picked or confirmed. "~" is expanded here,
	// server-side, and only now (FR-13).
	Path string
	// DailyScanLocalTime and Timezone are optional; empty keeps the current or
	// default values.
	DailyScanLocalTime string
	Timezone           string
	// Paused, when set, records whether unattended automation should be running
	// after this confirmation. Tri-state on purpose: nil keeps the workspace's
	// current setting, which is what every pre-wizard caller wants.
	//
	// The Setup Wizard confirms the folder with Paused=true, so approving a
	// folder grants access and nothing else — the watcher and the daily scan
	// start only when the user approves *them*, a step later, having read what
	// they do. Without this, choosing a folder would silently switch on
	// automation the user had not been shown yet.
	Paused *bool
	// Operation is supplied only by the owner-scoped assistant setup bridge.
	// Manual File Janitor setup leaves it nil and retains its existing path API.
	Operation *FolderGrantOperation
	// Internal reviewed-link bindings; never accepted as arbitrary HTTP paths.
	ExpectedRootIdentity string
	DirectoryReferenceID string
	// Only Relink may replace a capability-owned anchor's path. Normal setup
	// of another folder must not silently move the workspace's anchor.
	relinkAnchor bool
}

type FolderGrantOperation struct {
	RunID         string
	OperationID   string
	PreparationID string
}

// ConfirmSetup validates a confirmed folder selection and configures the
// workspace for it. It is idempotent: repeating it with the same folder updates
// the existing directory reference and binding rather than creating duplicates
// (FR-24).
//
// Ordering is deliberate. Everything that can fail — path validation, the
// destination directory, the workspace binding — happens before the settings
// record is written, so a failed setup never leaves a workspace that looks
// configured (FR-14, FR-17, FR-19).
func (s *Service) ConfirmSetup(req SetupRequest) (Status, error) {
	return s.confirmSetup(req, "", nil)
}

func (s *Service) confirmSetup(req SetupRequest, downloadOwner string, verifyDownloads DownloadsRoot) (Status, error) {
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	if workspaceID == "" {
		return Status{}, setupErr(CodeWorkspaceMissing, "This workspace is unavailable.", "", nil)
	}

	var root string
	var err error
	if verifyDownloads == nil {
		root, err = resolveSetupRoot(req.Path)
		if err != nil {
			return Status{}, err
		}
	}

	// Hold the claim lock across conflict detection, the durable pending marker,
	// the filesystem/workspace consequences, and the final receipt.
	s.claimMu.Lock()
	defer s.claimMu.Unlock()

	current, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return Status{}, err
	}
	if verifyDownloads != nil {
		root, err = resolveDownloadsRoot(verifyDownloads)
		if err == nil {
			err = requireDownloadsSettings(current, root)
		}
		if err != nil {
			return Status{}, err
		}
		ws, readErr := s.readWorkspace(workspaceID)
		if readErr != nil || ws == nil || !ws.HasInstalledCapability(workspace.CapabilityFileJanitor) {
			return Status{}, setupErr(CodeWorkspaceMissing, "Install Filing before allowing access to Downloads.", "", readErr)
		}
		if managed, err := s.StoredManagedRoot(downloadOwner, workspaceID); err == nil &&
			managed.Path == root && s.checkDirectoryAccess(current).Status != ComponentFailed {
			return s.statusWithSettings(workspaceID, current), nil
		}
		if current.ContentMode != ContentModeMetadataOnly {
			return Status{}, setupErr(CodePrivacyReviewRequired, "Review the workspace’s Filing privacy settings before allowing Downloads access.", "", nil)
		}
		for _, binding := range ws.MCPBindings {
			if !strings.EqualFold(strings.TrimSpace(binding.Alias), LegacyBindingAlias) {
				continue
			}
			if !preparationAccessMatches(ws, &SetupPreparation{ReferenceID: current.DirectoryReferenceID}, root) {
				return Status{}, setupErr(CodeFolderChanged, "Existing Filing access needs repair in workspace settings. Downloads was not relinked.", "", nil)
			}
			break
		}
		req.DirectoryReferenceID = ws.AnchorDirectoryReferenceID()
		if req.DirectoryReferenceID == "" {
			return Status{}, setupErr(CodeFolderChanged, "The Downloads anchor is unavailable.", "", nil)
		}
	}
	operation := req.Operation
	if operation == nil && !current.IsSetUp() && current.AccessRevokedAt.IsZero() {
		ws, err := s.readWorkspace(workspaceID)
		if err != nil || ws == nil {
			return Status{}, setupErr(CodeWorkspaceMissing, "This workspace is unavailable.", "", err)
		}
		if expansionWorkspace(ws) {
			return Status{}, setupErr(CodePrivacyReviewRequired, "Review the chosen folder before allowing Filing to prepare its first scan.", RepairChooseFolder, nil)
		}
	}
	if operation != nil {
		operation.RunID = strings.TrimSpace(operation.RunID)
		operation.OperationID = strings.TrimSpace(operation.OperationID)
		if operation.RunID == "" || operation.OperationID == "" {
			return Status{}, setupErr(CodeFolderChanged, "This folder permission request is no longer current. Choose the folder again.", RepairChooseFolder, nil)
		}
		if err := s.validatePreparationBoundary(current, operation.PreparationID); err != nil {
			return Status{}, err
		}
		if !current.AccessRevokedAt.IsZero() {
			return Status{}, setupErr(CodeFolderChanged, "Folder access was removed. Choose and approve the folder again.", RepairChooseFolder, nil)
		}
		if current.LastFolderGrant != nil && current.LastFolderGrant.OperationID == operation.OperationID {
			if current.LastFolderGrant.RunID != operation.RunID || current.RootID != current.LastFolderGrant.RootID || filepath.Clean(current.RootPath) != filepath.Clean(root) {
				return Status{}, setupErr(CodeFolderChanged, "The folder changed after this permission was granted. Review the current folder before continuing.", RepairChooseFolder, nil)
			}
			return s.Status(workspaceID)
		}
		if current.ContentMode != ContentModeMetadataOnly {
			return Status{}, setupErr(CodePrivacyReviewRequired, "This workspace is not in metadata-only mode. Review its privacy settings before assisted setup continues.", RepairRetry, nil)
		}
		if current.IsSetUp() && filepath.Clean(current.RootPath) != filepath.Clean(root) {
			return Status{}, setupErr(CodeFolderChanged, "This workspace already uses a different folder. Review it manually before changing access.", RepairChooseFolder, nil)
		}
		if current.PendingFolderGrant != nil {
			pending := current.PendingFolderGrant
			if pending.RunID != operation.RunID || pending.OperationID != operation.OperationID {
				return Status{}, setupErr(CodeFolderConflict, "Another folder permission is already being completed for this workspace.", RepairRetry, nil)
			}
			if filepath.Clean(pending.RootPath) != filepath.Clean(root) {
				return Status{}, setupErr(CodeFolderChanged, "A different folder was selected for this permission. Choose the folder again.", RepairChooseFolder, nil)
			}
		}
	} else if current.PendingFolderGrant != nil {
		return Status{}, setupErr(CodeFolderConflict, "Assistant setup is completing a folder permission. Finish or pause it before changing the folder manually.", RepairRetry, nil)
	}

	// Validate non-path settings before recording an assisted pending marker.
	dailyTime := current.DailyScanLocalTime
	if t := strings.TrimSpace(req.DailyScanLocalTime); t != "" {
		normalized, timeErr := workspace.NormalizeLocalTimeOfDay(t)
		if timeErr != nil {
			return Status{}, setupErr(CodeInvalidPath, "The daily scan time must be a 24-hour time such as 09:00.", RepairRetry, timeErr)
		}
		dailyTime = normalized
	}
	timezone := current.Timezone
	if tz := strings.TrimSpace(req.Timezone); tz != "" {
		if _, tzErr := time.LoadLocation(tz); tzErr != nil {
			return Status{}, setupErr(CodeInvalidPath, "That timezone is not recognized.", RepairRetry, tzErr)
		}
		timezone = tz
	}

	if err := s.ensureRootAvailable(workspaceID, root); err != nil {
		return Status{}, err
	}
	rootID := current.RootID
	rootChanged := rootID == "" || !current.AccessRevokedAt.IsZero() || filepath.Clean(current.RootPath) != filepath.Clean(root)
	if !rootChanged && req.Paused != nil {
		if err := refuseUnreviewedManualActivation(current, *req.Paused); err != nil {
			return Status{}, err
		}
	}
	if operation != nil && current.PendingFolderGrant != nil {
		rootID = current.PendingFolderGrant.RootID
	} else if rootChanged {
		rootID = uuid.New().String()
	}
	if operation != nil && current.PendingFolderGrant == nil {
		pending := &PendingFolderGrant{
			RunID: operation.RunID, OperationID: operation.OperationID,
			RootPath: root, RootID: rootID, StartedAt: s.clock(),
		}
		if _, err := s.store.UpdateSettings(workspaceID, func(settings *JanitorSettings) error {
			if settings.PendingFolderGrant != nil {
				return setupErr(CodeFolderConflict, "Another folder permission is already being completed for this workspace.", RepairRetry, nil)
			}
			if err := s.validatePreparationBoundary(*settings, operation.PreparationID); err != nil {
				return err
			}
			settings.PendingFolderGrant = pending
			settings.LastAssistedAutomation = nil
			return nil
		}); err != nil {
			return Status{}, setupErr(CodePersistenceFailed, "Ori could not save the pending folder permission.", RepairRetry, err)
		}
	}

	filingRootName := current.FilingRootName
	if !isSafeDirectoryName(filingRootName) {
		filingRootName = DefaultFilingRootName
	}
	// These are the first external consequences of an assisted grant. Its
	// operation/root marker is durable before either one can happen.
	if operation != nil {
		if err := s.validatePreparationBoundary(current, operation.PreparationID); err != nil {
			return Status{}, err
		}
	}
	info, err := os.Lstat(root) // #nosec G304 G703 -- canonical approved root; pin its identity at the grant, never on a picture read
	if err != nil || !info.IsDir() {
		return Status{}, setupErr(CodeFolderChanged, "The reviewed folder changed. Choose it again.", RepairChooseFolder, err)
	}
	witness := platformFileID(info)
	if req.ExpectedRootIdentity != "" && witness != req.ExpectedRootIdentity {
		return Status{}, setupErr(CodeFolderChanged, "The reviewed folder changed. Choose it again.", RepairChooseFolder, nil)
	}
	var preparation *SetupPreparation
	if operation != nil && operation.PreparationID != "" {
		preparation = current.SetupPreparation
	}
	deferDestination := current.DeferredDestination || preparation != nil && (preparation.Station != nil || preparation.Terms.DeferDestination)
	if !deferDestination {
		if err := ensureFilingRoot(filepath.Join(root, filingRootName)); err != nil {
			return Status{}, err
		}
	}
	referenceID, err := s.ensureWorkspaceAccess(workspaceID, root, req.DirectoryReferenceID, preparation, req.relinkAnchor)
	if err != nil {
		return Status{}, err
	}

	// Freeze the adopted spelling at the explicit grant boundary, never during
	// a group/facts read or migration. Do not invent proof for old alias data.
	ws, err := s.readWorkspace(workspaceID)
	if err != nil || ws == nil {
		return Status{}, setupErr(CodeFolderChanged, "The approved folder reference is unavailable. Review access again.", RepairChooseFolder, err)
	}
	ref, err := ws.GetDirectoryReference(referenceID)
	if err != nil || ref == nil {
		return Status{}, setupErr(CodeFolderChanged, "The approved folder reference changed. Review access again.", RepairChooseFolder, err)
	}
	resolvedReference, err := resolveSetupRoot(ref.Path)
	if err != nil || resolvedReference != root {
		return Status{}, setupErr(CodeFolderChanged, "The approved folder reference changed. Review access again.", RepairChooseFolder, err)
	}
	proof := &ApprovedReferenceSpelling{RootID: rootID, ReferenceID: referenceID, Path: ref.Path, Witness: shelfWitness(rootID, witness)}
	completedAt := s.clock()
	if _, err := s.store.UpdateSettings(workspaceID, func(settings *JanitorSettings) error {
		if operation != nil {
			if err := requirePreparation(*settings, operation.PreparationID); err != nil {
				return err
			}
			pending := settings.PendingFolderGrant
			if pending == nil || pending.RunID != operation.RunID || pending.OperationID != operation.OperationID ||
				pending.RootID != rootID || filepath.Clean(pending.RootPath) != filepath.Clean(root) {
				return setupErr(CodeFolderChanged, "The pending folder permission changed. Review it before continuing.", RepairChooseFolder, nil)
			}
		}
		if operation == nil || operation.PreparationID == "" {
			invalidateSetupPreparation(settings)
		}
		settings.WorkspaceID = workspaceID
		settings.RootID = rootID
		settings.RootPath = root
		settings.FilingRootName = filingRootName
		settings.DeferredDestination = deferDestination
		settings.DirectoryReferenceID = referenceID
		settings.ApprovedReference = proof
		settings.DailyScanLocalTime = dailyTime
		settings.Timezone = timezone
		settings.LastAssistedAutomation = nil
		if rootChanged {
			settings.FilingMethod, settings.MethodRevision = "", ""
			settings.AutomationApprovedAt = time.Time{}
			settings.SetupDecision = nil
		}
		if req.Paused != nil {
			if err := refuseUnreviewedManualActivation(*settings, *req.Paused); err != nil {
				return err
			}
			settings.Paused = *req.Paused
		}
		settings.AccessRevokedAt = time.Time{}
		if verifyDownloads != nil && rootChanged {
			settings.SetupDecision = &SetupDecision{Mode: SetupModeManual, RootID: rootID, DecidedAt: completedAt}
		}
		if settings.SetupCompletedAt.IsZero() {
			settings.SetupCompletedAt = completedAt
		}
		if operation != nil {
			settings.LastFolderGrant = &FolderGrantReceipt{
				RunID: operation.RunID, OperationID: operation.OperationID,
				RootID: rootID, DirectoryReference: referenceID, CompletedAt: completedAt,
			}
			settings.PendingFolderGrant = nil
		}
		return nil
	}); err != nil {
		if errors.Is(err, ErrInvalidSettings) {
			return Status{}, setupErr(CodeInvalidPath, "That folder configuration is not valid.", RepairRetry, err)
		}
		var domainError *SetupError
		if errors.As(err, &domainError) {
			return Status{}, domainError
		}
		return Status{}, setupErr(CodePersistenceFailed, "Ori could not save this workspace's Filing settings.", RepairRetry, err)
	}

	return s.Status(workspaceID)
}

func (s *Service) clock() time.Time {
	if s == nil || s.now == nil {
		return time.Now()
	}
	return s.now()
}

// resolveSetupRoot turns a user-confirmed selection into the normalized
// absolute path the rest of the feature derives everything from. This is the
// only place "~" is expanded, and the only place a caller-supplied path is
// accepted at all.
func resolveSetupRoot(raw string) (string, error) {
	// Canonicalize first: absolute, cleaned, and symlink-resolved. Everything
	// below — and every ownership, overlap, and containment check afterwards —
	// speaks about the real directory rather than whatever spelling or link the
	// caller happened to submit (FR-47).
	abs, err := canonicalizeRoot(raw)
	if err != nil {
		return "", err
	}

	info, err := os.Stat(abs)
	if err != nil {
		switch {
		case os.IsNotExist(err):
			return "", setupErr(CodeRootMissing, "That folder no longer exists. Choose a folder that is on this computer.", RepairChooseFolder, err)
		case os.IsPermission(err):
			return "", setupErr(CodePermissionDenied, permissionGuidance("that folder"), RepairGrantPermission, err)
		default:
			return "", setupErr(CodeInvalidPath, "Ori could not open that folder.", RepairChooseFolder, err)
		}
	}
	if !info.IsDir() {
		return "", setupErr(CodeNotADirectory, "That is a file, not a folder. Choose one inbox-style folder, such as Downloads or Desktop.", RepairChooseFolder, nil)
	}
	// Too-broad selections are refused before any grant is recorded (FR-48).
	if err := rejectUnsafeRoot(abs, DefaultRootGuards()); err != nil {
		return "", err
	}
	// Readability is part of validation, not a later surprise: a folder Ori
	// cannot list is not a folder Ori can tidy.
	entries, err := os.Open(abs) // #nosec G304 -- abs is the user's explicitly confirmed folder selection
	if err != nil {
		if os.IsPermission(err) {
			return "", setupErr(CodePermissionDenied, permissionGuidance("that folder"), RepairGrantPermission, err)
		}
		return "", setupErr(CodeInvalidPath, "Ori could not read that folder.", RepairChooseFolder, err)
	}
	defer func() { _ = entries.Close() }()
	if _, err := entries.Readdirnames(1); err != nil && err.Error() != "EOF" {
		if os.IsPermission(err) {
			return "", setupErr(CodePermissionDenied, permissionGuidance("that folder"), RepairGrantPermission, err)
		}
	}
	return abs, nil
}

// ensureFilingRoot creates <root>/Filed if it is missing. Repeating it is
// harmless, and it never creates a category folder — those appear only when an
// approved move needs one (FR-19, FR-82).
func ensureFilingRoot(path string) error {
	if strings.TrimSpace(path) == "" {
		return setupErr(CodeDestinationBlocked, "Ori could not work out where to file your downloads.", RepairRetry, nil)
	}
	info, err := os.Stat(path)
	switch {
	case err == nil && info.IsDir():
		// Already there — which proves nothing about whether Ori may write into
		// it. A pre-existing read-only Filed/ is precisely the case MkdirAll
		// would never surface, so it is probed here too (FR-52).
		return verifyFilingRootWritable(path)
	case err == nil:
		return setupErr(CodeDestinationBlocked, fmt.Sprintf("A file named %q already exists in that folder, so Ori cannot create the folder it files into. Rename or move it, then try again.", filepath.Base(path)), RepairRetry, nil)
	case !os.IsNotExist(err):
		if os.IsPermission(err) {
			return setupErr(CodePermissionDenied, permissionGuidance("that folder"), RepairGrantPermission, err)
		}
		return setupErr(CodeDestinationBlocked, "Ori could not prepare the folder it files into.", RepairRetry, err)
	}
	if err := os.MkdirAll(path, 0o750); err != nil {
		if os.IsPermission(err) {
			return setupErr(CodePermissionDenied, permissionGuidance("that folder"), RepairGrantPermission, err)
		}
		return setupErr(CodeDestinationBlocked, "Ori could not create the folder it files into.", RepairRetry, err)
	}
	return verifyFilingRootWritable(path)
}

// verifyFilingRootWritable proves an approved move will actually be able to
// file something, at the moment the user grants access (FR-52).
//
// Existence is not enough: a Filed/ directory that exists but cannot be written
// to would let setup report Ready and then fail on the user's first approved
// move — the worst possible time to discover it. The probe writes and removes
// a single file inside the destination, so it tests the real permission rather
// than inferring it from mode bits (which say nothing useful when the folder is
// owned by another user or governed by an ACL).
//
// It runs only at setup, not on every readiness poll: repeatedly creating and
// deleting files in the user's folder to answer a status request would be a
// side effect nobody asked for.
func verifyFilingRootWritable(path string) error {
	probe, err := os.CreateTemp(path, ".ori-write-check-*")
	if err != nil {
		if os.IsPermission(err) {
			return setupErr(CodePermissionDenied, permissionGuidance("the folder Ori files into"), RepairGrantPermission, err)
		}
		return setupErr(CodeDestinationBlocked,
			"Ori cannot write into the folder it files into, so approved moves would fail. Check the folder's permissions and try again.",
			RepairRetry, err)
	}
	name := probe.Name()
	_ = probe.Close()
	if err := os.Remove(name); err != nil {
		// The probe wrote successfully, which is what was being tested. Failing
		// setup because cleanup did not work would be worse than the stray
		// zero-byte file it leaves behind, which is logged so it can be found.
		logger.Warn("File Janitor could not remove its write-check file", logger.Fields{"error": err.Error()})
	}
	return nil
}

// ensureWorkspaceAccess records the approved root as a workspace directory
// reference and grants exactly one read-only filesystem binding for it,
// returning the reference ID. Both are idempotent, so repeating setup with the
// same folder updates rather than duplicates (FR-24).
func (s *Service) ensureWorkspaceAccess(workspaceID, root, selectedReference string, preparation *SetupPreparation, relinkAnchor bool) (string, error) {
	if s.workspaces == nil {
		return "", setupErr(CodeWorkspaceMissing, "This workspace is unavailable.", "", nil)
	}
	var referenceID string
	err := s.workspaces.Update(workspaceID, func(ws *workspace.Workspace) error {
		if ws == nil {
			return errors.New("workspace is nil")
		}
		if err := validatePreparationWorkspace(ws, preparation, root); err != nil {
			return err
		}
		// Before linking a new folder, make sure the workspace's pre-existing
		// filesystem access is explicit. Ori synthesizes an all-tools binding
		// covering every directory reference when a workspace has no explicit
		// filesystem binding — linking the janitor folder into that would silently
		// hand the agent mutation tools over the approved root.
		pinExistingFilesystemAccess(ws)

		var createdReference bool
		if selectedReference != "" {
			ref, err := ws.GetDirectoryReference(selectedReference)
			if err != nil && preparation != nil && preparation.FromSelection && !relinkAnchor &&
				selectedReference == preparation.ReferenceID && selectedReference == selectedSetupReference(workspaceID, root) {
				selected := workspace.DirectoryReference{ID: selectedReference, WorkspaceID: workspaceID, Name: filepath.Base(root), Path: root}
				if err := ws.AddDirectoryReference(selected); err != nil {
					return err
				}
				createdReference = true
				ref, err = ws.GetDirectoryReference(selectedReference)
			}
			if err != nil || ref.Purpose != "" {
				return setupErr(CodeFolderChanged, "The attached folder changed. Review access again.", RepairChooseFolder, nil)
			}
			if relinkAnchor {
				if ws.AnchorDirectoryReferenceID() != selectedReference {
					return setupErr(CodeFolderChanged, "The workspace anchor changed. Choose it again.", RepairChooseFolder, nil)
				}
				ref.Path, ref.Name = root, filepath.Base(root)
				if err := ws.UpdateDirectoryReference(*ref); err != nil {
					return err
				}
			}
			resolved, err := resolveSetupRoot(ref.Path)
			if err != nil || resolved != root {
				return setupErr(CodeFolderChanged, "The attached folder changed. Review access again.", RepairChooseFolder, nil)
			}
			referenceID = selectedReference
		} else {
			referenceID, createdReference = ensureDirectoryReference(ws, root)
		}
		if referenceID == "" {
			return errors.New("directory reference was not recorded")
		}
		bindingID := ensureJanitorBinding(ws, root)
		// A folder linked earlier so agents could change it stops being theirs to
		// change once Filing manages it: moves here are the service's own.
		ws.NarrowLinkedFolders(root)

		// Record what this capability now owns, so relink and uninstall can
		// release exactly the right resources without guessing from names
		// (FR-27). A directory reference that already existed is marked shared:
		// it belongs to whoever created it, and removal must leave it alone.
		//
		// No-ops when the capability is not installed — a workspace still using
		// the legacy path has nothing to attach ownership to, and setup must
		// keep working for it either way.
		ws.RecordCapabilityResource(workspace.CapabilityFileJanitor, workspace.CapabilityResource{
			Kind:   workspace.ResourceDirectoryReference,
			ID:     referenceID,
			Shared: !createdReference,
		})
		if bindingID != "" {
			// The binding carries File Janitor's own alias and a tool allowlist
			// no other feature grants, so it is always exclusively ours.
			ws.RecordCapabilityResource(workspace.CapabilityFileJanitor, workspace.CapabilityResource{
				Kind: workspace.ResourceMCPBinding,
				ID:   bindingID,
			})
		}
		return nil
	})
	if err != nil {
		var setupError *SetupError
		if errors.As(err, &setupError) {
			return "", setupError
		}
		return "", setupErr(CodeBindingFailed, "Ori could not link that folder to this workspace.", RepairRetry, err)
	}
	return referenceID, nil
}

// pinExistingFilesystemAccess materializes the synthesized workspace-filesystem
// binding as an explicit one when the workspace has none, freezing it at the
// roots it covers today. Without this, adding the janitor reference would
// widen that synthesized binding to include the approved root with its full
// tool set.
func pinExistingFilesystemAccess(ws *workspace.Workspace) {
	if ws == nil || ws.IsAnchored() {
		return
	}
	for _, binding := range ws.MCPBindings {
		if strings.EqualFold(strings.TrimSpace(binding.ServerName), filesystemServerName) {
			return
		}
	}
	roots := existingDirectoryRoots(ws)
	if len(roots) == 0 {
		return
	}
	_ = ws.UpsertProvisionedMCPBinding(workspace.MCPBinding{
		ID:         uuid.New().String(),
		ServerName: filesystemServerName,
		Alias:      "workspace_filesystem",
		Enabled:    true,
		Scope:      map[string]any{"roots": roots},
	})
}

// existingDirectoryRoots lists the absolute directory-reference paths a
// workspace already links, mirroring how Ori's synthesized filesystem binding
// derives its roots.
func existingDirectoryRoots(ws *workspace.Workspace) []string {
	seen := map[string]struct{}{}
	roots := make([]string, 0, len(ws.DirectoryReferences))
	for _, ref := range ws.DirectoryReferences {
		path := strings.TrimSpace(ref.Path)
		if path == "" {
			continue
		}
		cleaned := filepath.Clean(path)
		if !filepath.IsAbs(cleaned) {
			continue
		}
		key := strings.ToLower(cleaned)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		roots = append(roots, cleaned)
	}
	sort.Strings(roots)
	return roots
}

// defaultReferenceX/Y match the canvas position workspace creation gives its
// own directory reference (see sessionhttp.newWorkspaceDirectoryReference).
const (
	defaultReferenceX = 400
	defaultReferenceY = 300
)

// ensureDirectoryReference returns the ID of the workspace's directory
// reference for root, creating one only if no reference already points there.
// It also reports whether the reference was CREATED here. A reference that
// already existed belongs to whatever added it — the user, or another feature —
// so File Janitor records it as shared and, on removal, releases only its own
// association rather than deleting a folder link someone else relies on
// (FR-27).
func ensureDirectoryReference(ws *workspace.Workspace, root string) (referenceID string, created bool) {
	target := filepath.Clean(root)
	for _, ref := range ws.DirectoryReferences {
		if filepath.Clean(ref.Path) == target {
			return ref.ID, false
		}
	}
	if err := ws.AddDirectoryReference(workspace.DirectoryReference{
		Name: filepath.Base(target),
		Path: target,
		// The same canvas position workspace creation uses for its own
		// reference. Left at the origin, the folder renders in the corner of
		// the Map view instead of with the workspace's other linked folders.
		X: defaultReferenceX,
		Y: defaultReferenceY,
	}); err != nil {
		return "", false
	}
	for _, ref := range ws.DirectoryReferences {
		if filepath.Clean(ref.Path) == target {
			return ref.ID, true
		}
	}
	return "", false
}

// ensureJanitorBinding creates or updates the single filesystem binding scoped
// to the approved root, always with the read-only allowlist. Rewriting the
// allowlist on every setup is intentional: a binding that drifted (by an edit,
// an import, or an older build) is repaired rather than trusted.
// It returns the binding's stable ID so the caller can record the capability's
// ownership of it (FR-27).
func ensureJanitorBinding(ws *workspace.Workspace, root string) string {
	root = filepath.Clean(root)
	allowed := append([]string(nil), JanitorReadTools...)
	for i := range ws.MCPBindings {
		if strings.EqualFold(strings.TrimSpace(ws.MCPBindings[i].Alias), LegacyBindingAlias) || defaultAnchorBinding(ws, ws.MCPBindings[i], root) {
			// Retain the stable ID so explicit agent/Toolbox references keep
			// pointing at the now narrower grant. This happens in the same
			// store.Update that records the capability's resource ownership.
			ws.MCPBindings[i].Alias = LegacyBindingAlias
			ws.MCPBindings[i].ServerName = filesystemServerName
			ws.MCPBindings[i].Enabled = true
			ws.MCPBindings[i].Config = map[string]any{"roots": []string{root}}
			ws.MCPBindings[i].AllowedTools = allowed
			ws.MCPBindings[i].DefaultSideEffect = workspace.SideEffectRead
			ws.MCPBindings[i].UpdatedAt = time.Now()
			return ws.MCPBindings[i].ID
		}
	}
	bindingID := uuid.New().String()
	_ = ws.UpsertProvisionedMCPBinding(workspace.MCPBinding{
		ID:                bindingID,
		ServerName:        filesystemServerName,
		Alias:             LegacyBindingAlias,
		Enabled:           true,
		Config:            map[string]any{"roots": []string{root}},
		AllowedTools:      allowed,
		DefaultSideEffect: workspace.SideEffectRead,
	})
	return bindingID
}

// evaluateReadiness runs every component check and derives the workspace state.
// It never reports Ready while a required component is failing or unchecked.
func (s *Service) evaluateReadiness(settings JanitorSettings) Readiness {
	now := s.clock()
	if !settings.IsSetUp() {
		return SetupRequiredReadiness(settings.WorkspaceID, now)
	}

	checks := []ComponentCheck{
		// A recorded overlap with another workspace supersedes the plain
		// directory-access check: the folder is reachable, but this workspace
		// must not act on it (task 3.14).
		conflictOrAccessCheck(s.checkRootConflict(settings), s.checkDirectoryAccess(settings)),
		s.checkDestination(settings),
		s.checkBinding(settings),
		s.checkPersistence(settings),
		s.checkWatcher(settings),
		s.checkScheduler(settings),
	}

	return Readiness{
		WorkspaceID: settings.WorkspaceID,
		State:       DeriveReadinessStateWhenPaused(settings.IsSetUp(), settings.Paused, checks),
		Checks:      checks,
		Paused:      settings.Paused,
		CheckedAt:   now,
	}
}

func (s *Service) checkDirectoryAccess(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentDirectoryAccess, Status: ComponentOK}
	info, err := os.Stat(settings.RootPath)
	switch {
	case err == nil && !info.IsDir():
		check.Status = ComponentFailed
		check.Code = CodeNotADirectory
		check.Message = "The folder Ori was tidying is no longer a folder."
		check.Repair = RepairRelinkFolder
	case os.IsNotExist(err):
		check.Status = ComponentFailed
		check.Code = CodeRootMissing
		check.Message = "The folder Ori was tidying is no longer there. Choose it again or pick a different folder."
		check.Repair = RepairRelinkFolder
	case os.IsPermission(err):
		check.Status = ComponentFailed
		check.Code = CodePermissionDenied
		check.Message = permissionGuidance("your configured folder")
		check.Repair = RepairGrantPermission
	case err != nil:
		check.Status = ComponentFailed
		check.Code = CodeInvalidPath
		check.Message = "Ori could not open the folder it was tidying."
		check.Repair = RepairRelinkFolder
	}
	if check.Status != ComponentOK {
		return check
	}
	// Listing is the capability the scanner actually needs, so prove it rather
	// than inferring it from the stat.
	dir, err := os.Open(settings.RootPath) // #nosec G304 -- the stored, previously confirmed root
	if err != nil {
		check.Status = ComponentFailed
		check.Code = CodePermissionDenied
		check.Message = permissionGuidance("your configured folder")
		check.Repair = RepairGrantPermission
		return check
	}
	_ = dir.Close()
	return check
}

func (s *Service) checkDestination(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentDestination, Status: ComponentOK}
	path := settings.FilingRootPath()
	info, err := os.Lstat(path)
	if settings.DeferredDestination && os.IsNotExist(err) {
		return check // A station is ready before anyone files by kind.
	}
	switch {
	case err == nil && info.IsDir():
		return check
	case err == nil:
		check.Status = ComponentFailed
		check.Code = CodeDestinationBlocked
		check.Message = fmt.Sprintf("A file named %q is in the way of the folder Ori files into.", filepath.Base(path))
		check.Repair = RepairRetry
	case os.IsNotExist(err):
		// Missing is recoverable: the destination is created on setup and again
		// before the first approved move.
		check.Status = ComponentFailed
		check.Code = CodeDestinationBlocked
		check.Message = "The folder Ori files into is missing. It will be recreated on the next approved move."
		check.Repair = RepairRetry
	case os.IsPermission(err):
		check.Status = ComponentFailed
		check.Code = CodePermissionDenied
		check.Message = permissionGuidance("your configured folder")
		check.Repair = RepairGrantPermission
	default:
		check.Status = ComponentFailed
		check.Code = CodeDestinationBlocked
		check.Message = "Ori could not check the folder it files into."
		check.Repair = RepairRetry
	}
	return check
}

// checkBinding verifies the workspace still grants exactly the read-only tools
// over the configured root — and, just as importantly, that nothing has widened
// that grant.
func (s *Service) checkBinding(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentMCPBinding, Status: ComponentOK}
	fail := func(code, message string) ComponentCheck {
		return ComponentCheck{Component: ComponentMCPBinding, Status: ComponentFailed, Code: code, Message: message, Repair: RepairRelinkFolder}
	}
	if s.workspaces == nil {
		return fail(CodeBindingFailed, "Ori could not confirm this workspace's folder access.")
	}
	ws, err := s.readWorkspace(settings.WorkspaceID)
	if err != nil || ws == nil {
		return fail(CodeWorkspaceMissing, "Ori could not load this workspace.")
	}
	if settings.DirectoryReferenceID != "" {
		found := false
		for _, ref := range ws.DirectoryReferences {
			if ref.ID == settings.DirectoryReferenceID {
				found = true
				break
			}
		}
		if !found {
			return fail(CodeBindingFailed, "This workspace is no longer linked to the folder Ori was tidying.")
		}
	}
	for _, binding := range ws.MCPBindings {
		if !strings.EqualFold(strings.TrimSpace(binding.Alias), LegacyBindingAlias) {
			continue
		}
		if !binding.Enabled {
			return fail(CodeBindingFailed, "Folder access for this workspace is turned off.")
		}
		if !bindingToolsAreReadOnly(binding) {
			return fail(CodeBindingFailed, "This workspace's folder access no longer matches what Filing requires. Relink the folder to repair it.")
		}
		return check
	}
	return fail(CodeBindingFailed, "This workspace has no folder access for Filing yet.")
}

// bindingToolsAreReadOnly reports whether a binding exposes exactly the Janitor
// read tools: no mutation tool, no content read, and no legacy all-tools
// binding (a nil allowlist means "every tool", which is never acceptable here).
func bindingToolsAreReadOnly(binding workspace.MCPBinding) bool {
	if binding.AllowedTools == nil {
		return false
	}
	for _, tool := range binding.AllowedTools {
		normalized := strings.ToLower(strings.TrimSpace(tool))
		if slices.Contains(forbiddenAgentTools, normalized) {
			return false
		}
		if !slices.Contains(JanitorReadTools, normalized) {
			return false
		}
	}
	return true
}

// AutomationStatus reports what is actually registered for a workspace. It is
// an interface so readiness can ask the automation layer without the service
// depending on its lifecycle.
type AutomationStatus interface {
	// WatcherRegistered reports whether an enabled folder watcher exists.
	WatcherRegistered(workspaceID string) (bool, error)
	// SchedulerRegistered reports whether the daily catch-up is being serviced.
	SchedulerRegistered(workspaceID string) bool
}

// SetAutomationStatus wires the readiness checks for watcher and scheduler.
func (s *Service) SetAutomationStatus(status AutomationStatus) {
	if s != nil {
		s.automation = status
	}
}

// checkWatcher reports whether folder watching is actually running. A paused
// workspace is not failing — it is doing what the user asked — so it reports
// pending with a message that says so rather than an error.
func (s *Service) checkWatcher(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentWatcher}
	if settings.ManualScansOnly() {
		check.Status, check.Code = ComponentPending, CodePending
		check.Message = "Manual scans only. Folder watching is not enabled."
		return check
	}
	if settings.Paused {
		check.Status = ComponentPending
		check.Code = CodePending
		check.Message = "Paused by you. Resume to start watching again."
		return check
	}
	if s.automation == nil {
		check.Status = ComponentPending
		check.Code = CodePending
		check.Message = "Folder watching is not running yet."
		return check
	}
	registered, err := s.automation.WatcherRegistered(settings.WorkspaceID)
	switch {
	case err != nil:
		check.Status = ComponentFailed
		check.Code = CodeBindingFailed
		check.Message = "Ori could not confirm folder watching is set up."
		check.Repair = RepairRetry
	case !registered:
		check.Status = ComponentFailed
		check.Code = CodeBindingFailed
		check.Message = "Folder watching is not set up for this workspace."
		check.Repair = RepairRetry
	default:
		check.Status = ComponentOK
	}
	return check
}

// checkScheduler reports whether the daily catch-up is being serviced.
func (s *Service) checkScheduler(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentScheduler}
	if settings.ManualScansOnly() {
		check.Status, check.Code = ComponentPending, CodePending
		check.Message = "Manual scans only. No daily scan is scheduled."
		return check
	}
	if settings.Paused {
		check.Status = ComponentPending
		check.Code = CodePending
		check.Message = "Paused by you. Resume to run the daily catch-up again."
		return check
	}
	if s.automation == nil {
		check.Status = ComponentPending
		check.Code = CodePending
		check.Message = "The daily catch-up scan is not scheduled yet."
		return check
	}
	if !s.automation.SchedulerRegistered(settings.WorkspaceID) {
		check.Status = ComponentFailed
		check.Code = CodeBindingFailed
		check.Message = "The daily catch-up scan is not running."
		check.Repair = RepairRetry
		return check
	}
	check.Status = ComponentOK
	return check
}

func (s *Service) checkPersistence(settings JanitorSettings) ComponentCheck {
	check := ComponentCheck{Component: ComponentPersistence, Status: ComponentOK}
	dir, err := s.store.StateDir(settings.WorkspaceID)
	if err != nil {
		return ComponentCheck{Component: ComponentPersistence, Status: ComponentFailed, Code: CodePersistenceFailed, Message: "Ori could not find where to store this workspace's Filing state.", Repair: RepairRetry}
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return ComponentCheck{Component: ComponentPersistence, Status: ComponentFailed, Code: CodePersistenceFailed, Message: "Ori cannot save this workspace's Filing state.", Repair: RepairRetry}
	}
	probe := filepath.Join(dir, ".write-probe")
	if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil { // #nosec G304 -- resolved state dir plus a fixed name
		return ComponentCheck{Component: ComponentPersistence, Status: ComponentFailed, Code: CodePersistenceFailed, Message: "Ori cannot save this workspace's Filing state.", Repair: RepairRetry}
	}
	_ = os.Remove(probe)
	return check
}
