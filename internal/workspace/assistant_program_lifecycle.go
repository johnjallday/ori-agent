package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	assistantTopologyReviewTTL  = 10 * time.Minute
	assistantTopologyReceiptMax = 32
	AssistantTopologyDisconnect = "disconnect_project"
	AssistantTopologyReconnect  = "reconnect_project"
	AssistantTopologyRemoveHome = "remove_home"
)

// AssistantHomeRootAccessGate serializes Home removal/revocation against
// metadata-only root reads. Both workspace lifecycle and the catalog use this
// gate, so a removal acknowledgement waits for in-flight descriptor reads.
var assistantHomeRootAccessGates sync.Map

func AssistantHomeRootAccessGate(owner, home, provider, program string) *sync.RWMutex {
	key, _ := json.Marshal([4]string{owner, home, provider, program})
	gate, _ := assistantHomeRootAccessGates.LoadOrStore(string(key), &sync.RWMutex{})
	return gate.(*sync.RWMutex)
}

var (
	ErrAssistantTopologyInvalid       = errors.New("assistant topology request is invalid")
	ErrAssistantTopologyConflict      = errors.New("assistant topology changed")
	ErrAssistantTopologyReviewExpired = errors.New("assistant topology review expired")
	ErrAssistantTopologyIdempotency   = errors.New("assistant topology idempotency conflict")
	assistantTopologyMu               sync.Mutex
)

type AssistantTopologyReviewReceipt struct {
	Token              string     `json:"token"`
	Action             string     `json:"action"`
	ProjectWorkspaceID string     `json:"project_workspace_id"`
	LinkID             string     `json:"link_id"`
	StateRevision      int64      `json:"state_revision"`
	LinkRevision       int64      `json:"link_revision"`
	InputDigest        string     `json:"input_digest"`
	ExpiresAt          time.Time  `json:"expires_at"`
	ConsumedAt         *time.Time `json:"consumed_at,omitempty"`
}

type AssistantTopologyOperationReceipt struct {
	IdempotencyKey     string    `json:"idempotency_key"`
	Action             string    `json:"action"`
	ProjectWorkspaceID string    `json:"project_workspace_id"`
	LinkID             string    `json:"link_id"`
	InputDigest        string    `json:"input_digest"`
	RecordedAt         time.Time `json:"recorded_at"`
}

type AssistantTopologyState struct {
	ReviewReceipts    []AssistantTopologyReviewReceipt    `json:"review_receipts,omitempty"`
	OperationReceipts []AssistantTopologyOperationReceipt `json:"operation_receipts,omitempty"`
}

type AssistantDisconnectReview struct {
	Token              string    `json:"token"`
	ExpiresAt          time.Time `json:"expires_at"`
	StationWorkspaceID string    `json:"station_workspace_id"`
	ProjectWorkspaceID string    `json:"project_workspace_id"`
	LinkID             string    `json:"link_id"`
	StateRevision      int64     `json:"state_revision"`
	LinkRevision       int64     `json:"link_revision"`
	Impact             []string  `json:"impact"`
}

type AssistantDisconnectReceipt struct {
	StationWorkspaceID string    `json:"station_workspace_id"`
	ProjectWorkspaceID string    `json:"project_workspace_id"`
	LinkID             string    `json:"link_id"`
	RecordedAt         time.Time `json:"recorded_at"`
	Replayed           bool      `json:"replayed,omitempty"`
}

type AssistantReconnectReview struct {
	Token              string    `json:"token"`
	ExpiresAt          time.Time `json:"expires_at"`
	StationWorkspaceID string    `json:"station_workspace_id"`
	ProjectWorkspaceID string    `json:"project_workspace_id"`
	LinkID             string    `json:"link_id"`
	StateRevision      int64     `json:"state_revision"`
	Impact             []string  `json:"impact"`
}

type AssistantReconnectReceipt struct {
	StationWorkspaceID string    `json:"station_workspace_id"`
	ProjectWorkspaceID string    `json:"project_workspace_id"`
	LinkID             string    `json:"link_id"`
	RecordedAt         time.Time `json:"recorded_at"`
	Replayed           bool      `json:"replayed,omitempty"`
}

type AssistantHomeRemovalReview struct {
	Token              string    `json:"token"`
	ExpiresAt          time.Time `json:"expires_at"`
	StationWorkspaceID string    `json:"station_workspace_id"`
	StateRevision      int64     `json:"state_revision"`
	LinkedProjectCount int       `json:"linked_project_count"`
	NestedCount        int       `json:"nested_count,omitempty"`
	HomeRoleCount      int       `json:"home_role_count"`
	HasSampleLibrary   bool      `json:"has_sample_library"`
	Impact             []string  `json:"impact"`
	// Trashes tells the reviewer whether the commit will move the Home to the
	// Trash (undoable) or delete it, so the dialog can promise the right thing.
	Trashes bool `json:"trashes"`
}

type AssistantHomeRemovalReceipt struct {
	StationWorkspaceID string    `json:"station_workspace_id"`
	RetainedProjects   int       `json:"retained_projects"`
	RecordedAt         time.Time `json:"recorded_at"`
	// Trashed reports that the Home went to the Trash rather than being
	// deleted, so POST /api/workspaces/{id}/restore can bring it back.
	Trashed bool `json:"trashed"`
}

// RemovedAssistantProgramStateKey is the SharedData key that keeps a removed
// Home's program state while the Home sits in the Trash. CommitHomeRemoval
// has to clear the live state before the store will trash the workspace (a
// live Home is protected from deletion), and RestoreRemovedHome reads the
// stash back so an undone removal returns a Home, not a plain group.
const RemovedAssistantProgramStateKey = "_removed_assistant_program_state"

type assistantRetainedLink struct {
	projectID string
	parentID  string
	link      *AssistantProjectLink
}

func (service *AssistantProgramStore) ReviewDisconnect(stationID, projectID string, expectedStateRevision int64) (*AssistantDisconnectReview, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	station, project, state, link, err := service.disconnectResources(stationID, projectID)
	if err != nil {
		return nil, err
	}
	if expectedStateRevision < 0 || state.StateRevision != expectedStateRevision {
		return nil, ErrAssistantTopologyConflict
	}
	now := service.now().UTC()
	digest := assistantDisconnectDigest(station.ID, project.ID, link.ID, state.StateRevision, link.StateRevision)
	receipt := AssistantTopologyReviewReceipt{
		Token: uuid.NewString(), Action: AssistantTopologyDisconnect,
		ProjectWorkspaceID: project.ID, LinkID: link.ID, StateRevision: state.StateRevision,
		LinkRevision: link.StateRevision, InputDigest: digest, ExpiresAt: now.Add(assistantTopologyReviewTTL),
	}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		currentState := current.GetAssistantProgramState()
		if currentState == nil || currentState.StateRevision != expectedStateRevision {
			return ErrAssistantTopologyConflict
		}
		currentState.Topology.ReviewReceipts = appendBoundedTopologyReviews(currentState.Topology.ReviewReceipts, receipt, now)
		current.SetAssistantProgramState(currentState)
		return nil
	}); err != nil {
		return nil, ErrAssistantTopologyConflict
	}
	impact := []string{
		"The project will stop appearing in this Base's portfolio.",
		"Base handoffs to this project will stop.",
		"The project workspace, project team, tasks, files, and copied assets will be preserved.",
	}
	if service.hasRequiredGroupRequirement(project) {
		impact = append(impact, "Its Required template group contract will remain recorded and unfulfilled until reviewed reconnect or transition.")
	}
	return &AssistantDisconnectReview{
		Token: receipt.Token, ExpiresAt: receipt.ExpiresAt, StationWorkspaceID: station.ID,
		ProjectWorkspaceID: project.ID, LinkID: link.ID, StateRevision: state.StateRevision,
		LinkRevision: link.StateRevision, Impact: impact,
	}, nil
}

func (service *AssistantProgramStore) CommitDisconnect(stationID, token, idempotencyKey string) (*AssistantDisconnectReceipt, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	token, idempotencyKey = strings.TrimSpace(token), strings.TrimSpace(idempotencyKey)
	if token == "" || idempotencyKey == "" || len(token) > 160 || len(idempotencyKey) > 160 {
		return nil, ErrAssistantTopologyInvalid
	}
	station, err := service.store.Get(strings.TrimSpace(stationID))
	if err != nil || station == nil {
		return nil, ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil {
		return nil, ErrAssistantStationNotFound
	}
	for _, operation := range state.Topology.OperationReceipts {
		if operation.IdempotencyKey != idempotencyKey {
			continue
		}
		if operation.Action != AssistantTopologyDisconnect {
			return nil, ErrAssistantTopologyIdempotency
		}
		return &AssistantDisconnectReceipt{StationWorkspaceID: station.ID, ProjectWorkspaceID: operation.ProjectWorkspaceID, LinkID: operation.LinkID, RecordedAt: operation.RecordedAt, Replayed: true}, nil
	}
	var review *AssistantTopologyReviewReceipt
	for index := range state.Topology.ReviewReceipts {
		if state.Topology.ReviewReceipts[index].Token == token {
			copy := state.Topology.ReviewReceipts[index]
			review = &copy
			break
		}
	}
	now := service.now().UTC()
	if review == nil || review.Action != AssistantTopologyDisconnect || review.ConsumedAt != nil || !now.Before(review.ExpiresAt) {
		return nil, ErrAssistantTopologyReviewExpired
	}
	_, project, currentState, link, err := service.disconnectResources(station.ID, review.ProjectWorkspaceID)
	if err != nil || currentState.StateRevision != review.StateRevision || link.StateRevision != review.LinkRevision || link.ID != review.LinkID {
		return nil, ErrAssistantTopologyConflict
	}
	digest := assistantDisconnectDigest(station.ID, project.ID, link.ID, currentState.StateRevision, link.StateRevision)
	if digest != review.InputDigest {
		return nil, ErrAssistantTopologyConflict
	}
	originalParent := project.ParentID
	if err := service.store.Update(project.ID, func(current *Workspace) error {
		currentLink := current.GetAssistantProjectLink()
		if currentLink == nil || currentLink.ID != link.ID || currentLink.StateRevision != link.StateRevision {
			return ErrAssistantTopologyConflict
		}
		current.SetAssistantProjectLink(nil)
		// Preserve ParentID until the folder owner performs the physical move;
		// changing it through an ordinary Save can create a second root folder.
		return nil
	}); err != nil {
		return nil, err
	}
	if err := service.moveDisconnectedProject(project.ID); err != nil {
		_ = service.store.Update(project.ID, func(current *Workspace) error {
			current.SetAssistantProjectLink(link)
			current.ParentID = originalParent
			return nil
		})
		return nil, err
	}
	operation := AssistantTopologyOperationReceipt{IdempotencyKey: idempotencyKey, Action: AssistantTopologyDisconnect, ProjectWorkspaceID: project.ID, LinkID: link.ID, InputDigest: digest, RecordedAt: now}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		currentState := current.GetAssistantProgramState()
		if currentState == nil || currentState.StateRevision != review.StateRevision {
			return ErrAssistantTopologyConflict
		}
		filtered := currentState.LinkedProjectIDs[:0]
		for _, id := range currentState.LinkedProjectIDs {
			if id != project.ID {
				filtered = append(filtered, id)
			}
		}
		currentState.LinkedProjectIDs = NormalizeAssistantProjectIDs(filtered)
		portfolio := currentState.Portfolio.Projects[:0]
		for _, item := range currentState.Portfolio.Projects {
			if item.LinkID != link.ID {
				portfolio = append(portfolio, item)
			}
		}
		currentState.Portfolio.Projects = portfolio
		for index := range currentState.Topology.ReviewReceipts {
			if currentState.Topology.ReviewReceipts[index].Token == token {
				consumed := now
				currentState.Topology.ReviewReceipts[index].ConsumedAt = &consumed
			}
		}
		currentState.Topology.OperationReceipts = appendBoundedTopologyOperations(currentState.Topology.OperationReceipts, operation)
		currentState.StateRevision++
		current.SetAssistantProgramState(currentState)
		return nil
	}); err != nil {
		_ = service.store.Update(project.ID, func(current *Workspace) error {
			current.SetAssistantProjectLink(link)
			current.ParentID = originalParent
			return nil
		})
		return nil, ErrAssistantTopologyConflict
	}
	return &AssistantDisconnectReceipt{StationWorkspaceID: station.ID, ProjectWorkspaceID: project.ID, LinkID: link.ID, RecordedAt: now}, nil
}

func (service *AssistantProgramStore) ReviewReconnect(projectID string) (*AssistantReconnectReview, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	project, snapshot, station, state, err := service.reconnectResources(projectID, false)
	if err != nil {
		return nil, err
	}
	now := service.now().UTC()
	digest := assistantReconnectDigest(station.ID, project.ID, snapshot.ProjectLinkID, state.StateRevision, snapshot.OperationDigest)
	receipt := AssistantTopologyReviewReceipt{
		Token: uuid.NewString(), Action: AssistantTopologyReconnect, ProjectWorkspaceID: project.ID,
		LinkID: snapshot.ProjectLinkID, StateRevision: state.StateRevision, InputDigest: digest,
		ExpiresAt: now.Add(assistantTopologyReviewTTL),
	}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		currentState := current.GetAssistantProgramState()
		if currentState == nil || currentState.StateRevision != state.StateRevision || currentState.Key.Normalize() != snapshot.ProgramKey.Normalize() {
			return ErrAssistantTopologyConflict
		}
		currentState.Topology.ReviewReceipts = appendBoundedTopologyReviews(currentState.Topology.ReviewReceipts, receipt, now)
		current.SetAssistantProgramState(currentState)
		return nil
	}); err != nil {
		return nil, ErrAssistantTopologyConflict
	}
	return &AssistantReconnectReview{
		Token: receipt.Token, ExpiresAt: receipt.ExpiresAt, StationWorkspaceID: station.ID,
		ProjectWorkspaceID: project.ID, LinkID: snapshot.ProjectLinkID, StateRevision: state.StateRevision,
		Impact: []string{
			"The project will return to its exact recorded Assistant Program Base.",
			"Reciprocal portfolio and handoff membership will be restored.",
			"No project files, tasks, team definitions, or grants will be replaced.",
		},
	}, nil
}

func (service *AssistantProgramStore) CommitReconnect(projectID, token, idempotencyKey string) (*AssistantReconnectReceipt, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	token, idempotencyKey = strings.TrimSpace(token), strings.TrimSpace(idempotencyKey)
	if token == "" || idempotencyKey == "" || len(token) > 160 || len(idempotencyKey) > 160 {
		return nil, ErrAssistantTopologyInvalid
	}
	project, snapshot, station, state, err := service.reconnectResources(projectID, true)
	if err != nil {
		return nil, err
	}
	for _, operation := range state.Topology.OperationReceipts {
		if operation.IdempotencyKey != idempotencyKey {
			continue
		}
		if operation.Action != AssistantTopologyReconnect || operation.ProjectWorkspaceID != project.ID || operation.LinkID != snapshot.ProjectLinkID {
			return nil, ErrAssistantTopologyIdempotency
		}
		return &AssistantReconnectReceipt{
			StationWorkspaceID: station.ID, ProjectWorkspaceID: project.ID, LinkID: snapshot.ProjectLinkID,
			RecordedAt: operation.RecordedAt, Replayed: true,
		}, nil
	}
	if project.GetAssistantProjectLink() != nil {
		return nil, ErrAssistantTopologyIdempotency
	}
	var review *AssistantTopologyReviewReceipt
	for index := range state.Topology.ReviewReceipts {
		if state.Topology.ReviewReceipts[index].Token == token {
			copy := state.Topology.ReviewReceipts[index]
			review = &copy
			break
		}
	}
	now := service.now().UTC()
	if review == nil || review.Action != AssistantTopologyReconnect || review.ConsumedAt != nil || !now.Before(review.ExpiresAt) ||
		review.ProjectWorkspaceID != project.ID || review.LinkID != snapshot.ProjectLinkID || review.StateRevision != state.StateRevision {
		return nil, ErrAssistantTopologyReviewExpired
	}
	digest := assistantReconnectDigest(station.ID, project.ID, snapshot.ProjectLinkID, state.StateRevision, snapshot.OperationDigest)
	if digest != review.InputDigest {
		return nil, ErrAssistantTopologyConflict
	}
	linkedHome, _, err := service.EnsureProjectStation(project.ID)
	if err != nil {
		return nil, fmt.Errorf("%w: reconnect link: %v", ErrAssistantTopologyConflict, err)
	}
	if linkedHome == nil || linkedHome.ID != station.ID {
		return nil, ErrAssistantTopologyConflict
	}
	operation := AssistantTopologyOperationReceipt{
		IdempotencyKey: idempotencyKey, Action: AssistantTopologyReconnect,
		ProjectWorkspaceID: project.ID, LinkID: snapshot.ProjectLinkID, InputDigest: digest, RecordedAt: now,
	}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		currentState := current.GetAssistantProgramState()
		if currentState == nil || currentState.Key.Normalize() != snapshot.ProgramKey.Normalize() || !containsAssistantProjectID(currentState.LinkedProjectIDs, project.ID) {
			return ErrAssistantTopologyConflict
		}
		for index := range currentState.Topology.ReviewReceipts {
			if currentState.Topology.ReviewReceipts[index].Token == token {
				consumed := now
				currentState.Topology.ReviewReceipts[index].ConsumedAt = &consumed
			}
		}
		currentState.Topology.OperationReceipts = appendBoundedTopologyOperations(currentState.Topology.OperationReceipts, operation)
		currentState.StateRevision++
		current.SetAssistantProgramState(currentState)
		return nil
	}); err != nil {
		return nil, ErrAssistantTopologyConflict
	}
	return &AssistantReconnectReceipt{
		StationWorkspaceID: station.ID, ProjectWorkspaceID: project.ID, LinkID: snapshot.ProjectLinkID, RecordedAt: now,
	}, nil
}

func (service *AssistantProgramStore) hasRequiredGroupRequirement(project *Workspace) bool {
	if HasRequiredGroupRequirement(project) {
		return true
	}
	if project == nil {
		return false
	}
	if reader, ok := service.store.(interface {
		GetFolderWorkspace(string) (*Workspace, error)
	}); ok {
		canonical, err := reader.GetFolderWorkspace(project.ID)
		return err == nil && HasRequiredGroupRequirement(canonical)
	}
	return false
}

func (service *AssistantProgramStore) reconnectResources(projectID string, allowCompleted bool) (*Workspace, *GroupRequirementSnapshot, *Workspace, *AssistantProgramState, error) {
	if service == nil || service.store == nil {
		return nil, nil, nil, nil, ErrAssistantTopologyInvalid
	}
	project, err := service.store.Get(strings.TrimSpace(projectID))
	if err != nil || project == nil {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	provenance := project.GetTemplateProvenance()
	if provenance == nil {
		if reader, ok := service.store.(interface {
			GetFolderWorkspace(string) (*Workspace, error)
		}); ok {
			if canonical, canonicalErr := reader.GetFolderWorkspace(project.ID); canonicalErr == nil && canonical != nil {
				provenance = canonical.GetTemplateProvenance()
			}
		}
	}
	if provenance == nil || provenance.GroupRequirement == nil || !provenance.GroupRequirement.StructurallyValid() ||
		provenance.GroupRequirement.SelectedComposition != GroupRequirementCompositionGrouped || provenance.GroupRequirement.ProgramKey == nil {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	snapshot := CloneGroupRequirementSnapshot(provenance.GroupRequirement)
	station, err := service.store.Get(snapshot.HomeWorkspaceID)
	if err != nil || station == nil || station.Kind != "group" || station.Status == StatusTrashed || station.Status == StatusMissing {
		return nil, nil, nil, nil, ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.Key.Normalize() != snapshot.ProgramKey.Normalize() {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	link := project.GetAssistantProjectLink()
	member := containsAssistantProjectID(state.LinkedProjectIDs, project.ID)
	if link != nil {
		if !allowCompleted || !member || !WorkspaceInsideStation(service.store.Get, project, station.ID) || link.ID != snapshot.ProjectLinkID ||
			link.StationWorkspaceID != station.ID || link.Key.Normalize() != snapshot.ProgramKey.Normalize() {
			return nil, nil, nil, nil, ErrAssistantTopologyConflict
		}
	} else if member {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	return project, snapshot, station, state, nil
}

func assistantReconnectDigest(stationID, projectID, linkID string, stateRevision int64, operationDigest string) string {
	raw := strings.Join([]string{AssistantTopologyReconnect, stationID, projectID, linkID, operationDigest, time.Unix(stateRevision, 0).UTC().Format(time.RFC3339Nano)}, "\x00")
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}

func (service *AssistantProgramStore) ReviewHomeRemoval(stationID string, expectedStateRevision int64) (*AssistantHomeRemovalReview, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	if service == nil || service.store == nil || expectedStateRevision < 0 {
		return nil, ErrAssistantTopologyInvalid
	}
	station, err := service.store.Get(strings.TrimSpace(stationID))
	if err != nil || station == nil {
		return nil, ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil || state.StateRevision != expectedStateRevision ||
		!AssistantProgramLibraryMirrorsAgree(service.store, station) {
		return nil, ErrAssistantTopologyConflict
	}
	now := service.now().UTC()
	members, names, err := service.homeRemovalMembers(station, state.LinkedProjectIDs)
	if err != nil {
		return nil, err
	}
	if len(members) > 0 && !service.homeRemovalTrashes() {
		return nil, fmt.Errorf("%w: move nested workspaces out before permanently removing this Base", ErrAssistantTopologyConflict)
	}
	digest := assistantHomeRemovalInputDigest(station.ID, state, members)
	receipt := AssistantTopologyReviewReceipt{Token: uuid.NewString(), Action: AssistantTopologyRemoveHome, StateRevision: state.StateRevision, InputDigest: digest, ExpiresAt: now.Add(assistantTopologyReviewTTL)}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		currentState := current.GetAssistantProgramState()
		if currentState == nil || currentState.StateRevision != expectedStateRevision {
			return ErrAssistantTopologyConflict
		}
		currentState.Topology.ReviewReceipts = appendBoundedTopologyReviews(currentState.Topology.ReviewReceipts, receipt, now)
		current.SetAssistantProgramState(currentState)
		return nil
	}); err != nil {
		return nil, ErrAssistantTopologyConflict
	}
	trashes := service.homeRemovalTrashes()
	removal := "The Base, its Base-scoped roles, portfolio rollup, and optional add-on state will be removed."
	if trashes {
		removal = "The Base moves to the Trash. Undo brings it back with its Base-scoped roles but without its former project links, portfolio rollup, or optional add-on state."
	}
	if len(state.ProjectLibrary) != 0 {
		removal = "The managed project library and its Base metadata will be removed from Ori; no external project files will move."
		if trashes {
			removal = "The Base moves to the Trash. Undo restores its historical project library and user notes, not its previously linked projects. Old discovery roots remain inactive until a fresh folder selection, review, and grant."
		}
	}
	impact := []string{
		removal,
		"Every linked project, project-scoped team, task, file, and confirmed copied asset will be preserved as a standalone workspace.",
		"External project and sample folders will not be moved, changed, or deleted.",
	}
	if len(names) > 0 {
		impact = append(impact, "These nested workspaces move to Trash with the Base and return with Undo: "+strings.Join(names, ", ")+".")
	}
	for _, projectID := range state.LinkedProjectIDs {
		if project, projectErr := service.store.Get(projectID); projectErr == nil && service.hasRequiredGroupRequirement(project) {
			impact = append(impact, "Required template group contracts remain recorded and become unfulfilled until reviewed reconnect or transition.")
			break
		}
	}
	return &AssistantHomeRemovalReview{
		Token: receipt.Token, ExpiresAt: receipt.ExpiresAt, StationWorkspaceID: station.ID,
		StateRevision: state.StateRevision, LinkedProjectCount: len(state.LinkedProjectIDs),
		NestedCount: len(members), HomeRoleCount: len(state.HomeBindings.Bindings), HasSampleLibrary: station.HasInstalledCapability(CapabilitySampleLibrary),
		Impact: impact, Trashes: trashes,
	}, nil
}

func (service *AssistantProgramStore) CommitHomeRemoval(stationID, token string) (*AssistantHomeRemovalReceipt, error) {
	return service.CommitHomeRemovalWithParking(stationID, token, nil)
}

// CommitHomeRemovalWithParking lets the host park only managers whose workspaces
// will actually move to Trash, after checking the same token and membership.
func (service *AssistantProgramStore) CommitHomeRemovalWithParking(stationID, token string, park func([]string) error) (*AssistantHomeRemovalReceipt, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	token = strings.TrimSpace(token)
	if service == nil || service.store == nil || token == "" || len(token) > 160 {
		return nil, ErrAssistantTopologyInvalid
	}
	station, err := service.store.Get(strings.TrimSpace(stationID))
	if err != nil || station == nil {
		return nil, ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil {
		return nil, ErrAssistantStationNotFound
	}
	key := state.Key.Normalize()
	gate := AssistantHomeRootAccessGate(key.OwnerUserID, station.ID, key.PluginID, key.ProgramID)
	gate.Lock()
	defer gate.Unlock()
	// A scan/root commit can change the Home between the first read and
	// acquiring the source gate. Never stash that stale Home snapshot.
	station, err = service.store.Get(station.ID)
	if err != nil || station == nil || !AssistantProgramLibraryMirrorsAgree(service.store, station) {
		return nil, ErrAssistantTopologyConflict
	}
	state = station.GetAssistantProgramState()
	if state == nil || state.Key.Normalize() != key {
		return nil, ErrAssistantTopologyConflict
	}
	var review *AssistantTopologyReviewReceipt
	for index := range state.Topology.ReviewReceipts {
		if state.Topology.ReviewReceipts[index].Token == token {
			copy := state.Topology.ReviewReceipts[index]
			review = &copy
			break
		}
	}
	now := service.now().UTC()
	if review == nil || review.Action != AssistantTopologyRemoveHome || review.ConsumedAt != nil || !now.Before(review.ExpiresAt) {
		return nil, ErrAssistantTopologyReviewExpired
	}
	members, _, err := service.homeRemovalMembers(station, state.LinkedProjectIDs)
	if err != nil {
		return nil, err
	}
	if state.StateRevision != review.StateRevision || assistantHomeRemovalInputDigest(station.ID, state, members) != review.InputDigest {
		return nil, ErrAssistantTopologyConflict
	}
	retained := make([]assistantRetainedLink, 0, len(state.LinkedProjectIDs))
	for _, projectID := range state.LinkedProjectIDs {
		project, getErr := service.store.Get(projectID)
		if getErr != nil || project == nil {
			return nil, ErrAssistantTopologyConflict
		}
		link := project.GetAssistantProjectLink()
		if link == nil || link.StationWorkspaceID != station.ID || link.Key.Normalize() != state.Key.Normalize() {
			return nil, ErrAssistantTopologyConflict
		}
		retained = append(retained, assistantRetainedLink{projectID: project.ID, parentID: project.ParentID, link: link})
	}
	if park != nil && service.homeRemovalTrashes() {
		if err := park(append([]string{station.ID}, members...)); err != nil {
			return nil, err
		}
	}
	for index, item := range retained {
		if updateErr := service.store.Update(item.projectID, func(current *Workspace) error {
			current.SetAssistantProjectLink(nil)
			return nil
		}); updateErr != nil {
			service.restoreRemovedHomeProjects(station.ID, retained[:index])
			return nil, updateErr
		}
		if moveErr := service.moveDisconnectedProject(item.projectID); moveErr != nil {
			service.restoreRemovedHomeProjects(station.ID, retained[:index+1])
			return nil, moveErr
		}
	}
	// The live state has to go before the store will remove the workspace (a
	// live Home is protected from Delete and Trash alike). Keep a copy under
	// SharedData so a restore from the Trash can put the Home back as a Home;
	// the copy owns no projects, because the retained projects just became
	// standalone and stay that way until a reviewed reconnect.
	stash := CloneAssistantProgramState(state)
	// A trashed Home can be restored, but its old directory grants must
	// never reactivate just because the Home program state is unstashed.
	if err := freezeRemovedLibraryRoots(stash); err != nil {
		service.restoreRemovedHomeProjects(station.ID, retained)
		return nil, err
	}
	stash.LinkedProjectIDs = nil
	stash.Topology.ReviewReceipts = nil
	station.AssistantProgramState = nil
	station.SetSharedData(RemovedAssistantProgramStateKey, removedAssistantProgramStateValue(stash))
	if err := service.store.Save(station); err != nil {
		service.restoreRemovedHomeProjects(station.ID, retained)
		return nil, err
	}
	trashed, err := service.removeHomeStation(station.ID, members)
	if err != nil {
		station.SetAssistantProgramState(state)
		delete(station.SharedData, RemovedAssistantProgramStateKey)
		_ = service.store.Save(station)
		service.restoreRemovedHomeProjects(station.ID, retained)
		return nil, err
	}
	return &AssistantHomeRemovalReceipt{StationWorkspaceID: station.ID, RetainedProjects: len(retained), RecordedAt: now, Trashed: trashed}, nil
}

func freezeRemovedLibraryRoots(state *AssistantProgramState) error {
	if state == nil || len(state.ProjectLibrary) == 0 {
		return nil
	}
	if len(state.ProjectLibrary) > 8<<20 {
		return ErrAssistantTopologyConflict
	}
	var document struct {
		Roots []struct {
			ID        string     `json:"id"`
			RevokedAt *time.Time `json:"revoked_at"`
		} `json:"roots"`
	}
	if err := json.Unmarshal(state.ProjectLibrary, &document); err != nil ||
		!strings.HasPrefix(strings.TrimSpace(string(state.ProjectLibrary)), "{") || len(document.Roots) > 64 ||
		len(state.ProjectLibraryInactiveRoots) > len(document.Roots) {
		return ErrAssistantTopologyConflict
	}
	inactive := map[string]bool{}
	for _, id := range state.ProjectLibraryInactiveRoots {
		if id == "" || inactive[id] {
			return ErrAssistantTopologyConflict
		}
		inactive[id] = true
	}
	seen := map[string]bool{}
	for _, root := range document.Roots {
		if root.ID == "" || seen[root.ID] {
			return ErrAssistantTopologyConflict
		}
		seen[root.ID] = true
		if root.RevokedAt == nil {
			inactive[root.ID] = true
		}
	}
	for id := range inactive {
		if !seen[id] {
			return ErrAssistantTopologyConflict
		}
	}
	state.ProjectLibraryInactiveRoots = state.ProjectLibraryInactiveRoots[:0]
	for id := range inactive {
		state.ProjectLibraryInactiveRoots = append(state.ProjectLibraryInactiveRoots, id)
	}
	sort.Strings(state.ProjectLibraryInactiveRoots)
	return nil
}

// homeRemovalTrashes reports whether CommitHomeRemoval will move the Home to
// the Trash (restorable) rather than delete it, so the review can say which.
func (service *AssistantProgramStore) homeRemovalTrashes() bool {
	if service == nil {
		return false
	}
	trasher, ok := service.store.(WorkspaceTrasher)
	return ok && trasher.TrashSupported()
}

// removeHomeStation takes a Home whose program state was already cleared out
// of the store: to the Trash when the store can, otherwise by deleting it. It
// reports whether the Home was trashed, i.e. whether a restore can undo this.
func (service *AssistantProgramStore) removeHomeStation(stationID string, members []string) (bool, error) {
	if tree, ok := service.store.(reviewedHomeTrasher); ok && service.homeRemovalTrashes() {
		err := tree.TrashReviewedHome(stationID, members)
		return err == nil, err
	}
	if len(members) != 0 {
		return false, ErrAssistantTopologyConflict
	}
	if trasher, ok := service.store.(WorkspaceTrasher); ok {
		err := trasher.Trash(stationID)
		if err == nil {
			return true, nil
		}
		if !errors.Is(err, ErrTrashUnsupported) {
			return false, err
		}
	}
	return false, service.store.Delete(stationID)
}

// RestoreRemovedHome puts a Home's program state back after the Home returned
// from the Trash. CommitHomeRemoval stashed the state with no linked projects,
// so the Home comes back empty; the projects it used to own stay standalone
// and can be reconnected through the reviewed reconnect flow.
//
// It reports whether the Home was restored as a Home. A workspace without a
// stash is left alone. When another Home already answers to the same program
// key, the stash is dropped and the workspace stays a plain group: two Homes
// for one key would make every station lookup ambiguous.
func (service *AssistantProgramStore) RestoreRemovedHome(stationID string) (bool, error) {
	assistantTopologyMu.Lock()
	defer assistantTopologyMu.Unlock()
	if service == nil || service.store == nil {
		return false, ErrAssistantTopologyInvalid
	}
	station, err := service.store.Get(strings.TrimSpace(stationID))
	if err != nil || station == nil {
		return false, ErrAssistantStationNotFound
	}
	if !removedHomeStashMirrorsAgree(service.store, station) {
		return false, ErrAssistantTopologyConflict
	}
	stash := removedAssistantProgramState(station)
	if stash == nil || station.Status == StatusTrashed || station.Status == StatusMissing {
		return false, nil
	}
	restored := station.GetAssistantProgramState() == nil
	if restored {
		existing, findErr := service.FindStation(stash.Key)
		switch {
		case findErr == nil && existing != nil && existing.ID != station.ID:
			restored = false
		case errors.Is(findErr, ErrAssistantStationAmbiguous):
			restored = false
		case findErr != nil && !errors.Is(findErr, ErrAssistantStationNotFound):
			return false, findErr
		}
	}
	if err := service.store.Update(station.ID, func(current *Workspace) error {
		if restored {
			stash.LinkedProjectIDs = nil
			stash.Topology.ReviewReceipts = nil
			stash.StateRevision++
			current.SetAssistantProgramState(stash)
		}
		delete(current.SharedData, RemovedAssistantProgramStateKey)
		return nil
	}); err != nil {
		return false, err
	}
	return restored, nil
}

func removedHomeStashMirrorsAgree(store Store, home *Workspace) bool {
	mirror, ok := store.(MirrorWorkspaceProvider)
	if !ok {
		return true
	}
	folder, mirrored, err := mirror.GetMirrorWorkspace(home.ID)
	if !mirrored {
		return true
	}
	if err != nil || folder == nil || folder.Status != home.Status || folder.OwnerUserID != home.OwnerUserID {
		return false
	}
	first, firstOK := home.GetSharedData(RemovedAssistantProgramStateKey)
	second, secondOK := folder.GetSharedData(RemovedAssistantProgramStateKey)
	if firstOK != secondOK {
		return false
	}
	primaryJSON, err := json.Marshal(first)
	if err != nil {
		return false
	}
	folderJSON, err := json.Marshal(second)
	return err == nil && string(primaryJSON) == string(folderJSON)
}

// removedAssistantProgramStateValue shapes a stashed state the way it comes
// back from SQLite or workspace.json (a plain JSON object), so the in-memory
// stash and a reloaded one read identically.
func removedAssistantProgramStateValue(state *AssistantProgramState) any {
	raw, err := json.Marshal(state)
	if err != nil {
		return nil
	}
	var value map[string]any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	return value
}

// removedAssistantProgramState decodes the stash CommitHomeRemoval left on a
// trashed Home, or nil when there is none or it does not name a program key.
func removedAssistantProgramState(ws *Workspace) *AssistantProgramState {
	if ws == nil {
		return nil
	}
	value, ok := ws.GetSharedData(RemovedAssistantProgramStateKey)
	if !ok || value == nil {
		return nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var state AssistantProgramState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil
	}
	if !state.Key.Valid() {
		return nil
	}
	return &state
}

func (service *AssistantProgramStore) restoreRemovedHomeProjects(_ string, retained []assistantRetainedLink) {
	for _, item := range retained {
		_ = service.store.Update(item.projectID, func(current *Workspace) error {
			current.SetAssistantProjectLink(item.link)
			return nil
		})
		type workspaceMover interface {
			MoveWorkspaceFolder(string, string) ([]MovedWorkspace, error)
		}
		if mover, ok := service.store.(workspaceMover); ok {
			_, _ = mover.MoveWorkspaceFolder(item.projectID, item.parentID)
		} else {
			_ = service.store.Update(item.projectID, func(current *Workspace) error {
				current.ParentID = item.parentID
				return nil
			})
		}
	}
}

func assistantHomeRemovalInputDigest(stationID string, state *AssistantProgramState, members []string) string {
	base := assistantHomeRemovalDigest(stationID, state.StateRevision, state.LinkedProjectIDs)
	if len(members) > 0 {
		value := sha256.Sum256([]byte(base + "\x00nested\x00" + strings.Join(members, "\x00")))
		base = hex.EncodeToString(value[:])
	}
	if len(state.ProjectLibrary) == 0 {
		return base // Preserve the existing receipt shape for legacy Homes.
	}
	value := sha256.Sum256(append([]byte(base+"\x00"), state.ProjectLibrary...))
	return hex.EncodeToString(value[:])
}

func assistantHomeRemovalDigest(stationID string, revision int64, projectIDs []string) string {
	raw := strings.Join(append([]string{AssistantTopologyRemoveHome, stationID, time.Unix(revision, 0).UTC().Format(time.RFC3339Nano)}, NormalizeAssistantProjectIDs(projectIDs)...), "\x00")
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}

func (service *AssistantProgramStore) disconnectResources(stationID, projectID string) (*Workspace, *Workspace, *AssistantProgramState, *AssistantProjectLink, error) {
	if service == nil || service.store == nil {
		return nil, nil, nil, nil, ErrAssistantTopologyInvalid
	}
	station, err := service.store.Get(strings.TrimSpace(stationID))
	if err != nil || station == nil {
		return nil, nil, nil, nil, ErrAssistantStationNotFound
	}
	state := station.GetAssistantProgramState()
	if state == nil {
		return nil, nil, nil, nil, ErrAssistantStationNotFound
	}
	project, err := service.store.Get(strings.TrimSpace(projectID))
	if err != nil || project == nil {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	link := project.GetAssistantProjectLink()
	if link == nil || link.StationWorkspaceID != station.ID || link.Key.Normalize() != state.Key.Normalize() || link.ID != AssistantProjectLinkID(station.ID, project.ID) {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	found := false
	for _, id := range state.LinkedProjectIDs {
		found = found || id == project.ID
	}
	if !found {
		return nil, nil, nil, nil, ErrAssistantTopologyConflict
	}
	return station, project, state, link, nil
}

func (service *AssistantProgramStore) moveDisconnectedProject(projectID string) error {
	type workspaceMover interface {
		MoveWorkspaceFolder(string, string) ([]MovedWorkspace, error)
	}
	if mover, ok := service.store.(workspaceMover); ok {
		_, err := mover.MoveWorkspaceFolder(projectID, "")
		return err
	}
	return service.store.Update(projectID, func(current *Workspace) error {
		current.ParentID = ""
		return nil
	})
}

func assistantDisconnectDigest(stationID, projectID, linkID string, stateRevision, linkRevision int64) string {
	raw := strings.Join([]string{AssistantTopologyDisconnect, stationID, projectID, linkID, time.Unix(stateRevision, linkRevision).UTC().Format(time.RFC3339Nano)}, "\x00")
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}

func appendBoundedTopologyReviews(values []AssistantTopologyReviewReceipt, value AssistantTopologyReviewReceipt, now time.Time) []AssistantTopologyReviewReceipt {
	out := make([]AssistantTopologyReviewReceipt, 0, assistantTopologyReceiptMax)
	for _, existing := range values {
		if existing.ConsumedAt == nil && now.Before(existing.ExpiresAt) && existing.Token != value.Token {
			out = append(out, existing)
		}
	}
	out = append(out, value)
	if len(out) > assistantTopologyReceiptMax {
		out = out[len(out)-assistantTopologyReceiptMax:]
	}
	return out
}

func appendBoundedTopologyOperations(values []AssistantTopologyOperationReceipt, value AssistantTopologyOperationReceipt) []AssistantTopologyOperationReceipt {
	out := append(append([]AssistantTopologyOperationReceipt(nil), values...), value)
	if len(out) > assistantTopologyReceiptMax {
		out = out[len(out)-assistantTopologyReceiptMax:]
	}
	return out
}
