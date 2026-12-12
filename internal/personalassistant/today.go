package personalassistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/filecuratorguidance"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/specialist"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	TodaySectionAvailable    = "available"
	TodaySectionHealthyEmpty = "healthy_empty"
	TodaySectionPartial      = "partial"
	TodaySectionUnavailable  = "unavailable"

	todayBriefCap    = 5
	todayDecisionCap = 5
	todayPriorityCap = 10
	todayFollowUpCap = 10
	todayResultCap   = 5
)

var todaySafeSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,79}$`)

// todayWorkspaceOpens reports whether Today can link to ws, the workspace read
// for id: it is that workspace, its slug is safe, and it was not deleted. A
// workspace in the Trash has no page to open, so Today leaves it out.
func todayWorkspaceOpens(ws *workspace.Workspace, id string) bool {
	return ws != nil && ws.ID == id && ws.GetStatus() != workspace.StatusTrashed && todaySafeSlug.MatchString(ws.FolderSlug)
}

// TodaySourceHealth reports one independent canonical read. Unavailable never
// means empty, and its bounded reason codes contain no internal error text.
type TodaySourceHealth struct {
	Status    string    `json:"status"`
	Reason    string    `json:"reason,omitempty"`
	UpdatedAt time.Time `json:"updated_at,omitempty"`
}

type TodayItem struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Detail string `json:"detail,omitempty"`
	State  string `json:"state,omitempty"`
	// Attribution names the canonical agent or owning workspace responsible for
	// the record, so the user can see where the work lives. It comes from the
	// validated source record/scope and is never inferred from generated prose.
	Attribution string               `json:"attribution,omitempty"`
	Route       string               `json:"route"`
	Ref         dailybrief.SourceRef `json:"ref"`
	DueAt       *time.Time           `json:"due_at,omitempty"`
	SourceAt    time.Time            `json:"source_at,omitempty"`
	// Actions names the item's own controls, for an item Today acts on in
	// place rather than by opening a route ("resume", "discard" for an
	// unfinished build). Absent for every other item.
	Actions []string `json:"actions,omitempty"`
	// Version is the unfinished build's version, which its Discard must name.
	Version int64 `json:"version,omitempty"`
	// Workspace names the workspace the item's work lives in, beside the
	// agent in Attribution (a hired agent's report).
	Workspace string `json:"workspace,omitempty"`
	// Suggestion is the one task a hired agent's first look suggests first,
	// and ReportRoute the page of its full report.
	Suggestion  *FirstLookSuggestion `json:"suggestion,omitempty"`
	ReportRoute string               `json:"report_route,omitempty"`
	// Home is the Home a hired agent's workspace sits inside on the Map, from
	// its setup's verified outcome; empty when the automatic layout placed it
	// on its own. The report's "On the Map" row says it.
	Home string `json:"home,omitempty"`
	// FolderAgent is a folder agent's whole report view, for the item kinds
	// folder_agent_look and folder_agent_report (package folderagent).
	FolderAgent any `json:"folder_agent,omitempty"`
}

// FolderAgentItems lists a user's folder agent items for Today: the looks
// under Working on, the reports under Needs you, the finished setups.
type FolderAgentItems func(ctx context.Context, userID string) (needs, working, done []TodayItem)

// SetFolderAgentItems wires the folder agent's Today items.
func (s *TodayService) SetFolderAgentItems(items FolderAgentItems) {
	if s != nil {
		s.folderAgentItems = items
	}
}

type TodaySection struct {
	Health TodaySourceHealth `json:"health"`
	Items  []TodayItem       `json:"items"`
}

type TodayBriefProjection struct {
	Health         TodaySourceHealth `json:"health"`
	RevisionID     string            `json:"revision_id,omitempty"`
	OpeningSummary string            `json:"opening_summary,omitempty"`
	GeneratedAt    time.Time         `json:"generated_at,omitempty"`
	Degraded       bool              `json:"degraded,omitempty"`
	DataGaps       []string          `json:"data_gaps,omitempty"`
	Items          []TodayItem       `json:"items"`
}

// TodayStudioProjection reports what the user's domain specialist has done.
//
// It is a read, and only a read. The assistant can see across workspaces via
// its bounded overview, but it cannot act across them — `agentcomm.DelegateTask`
// requires both agents in one workspace, and the specialist lives in its own.
// So this section names who did the work and links to the workspace where the
// user can address that agent directly. Nothing here implies the assistant can
// hand work to it.
type TodayStudioProjection struct {
	Health TodaySourceHealth `json:"health"`
	// Domain is the user's own words for this work, e.g. "music projects".
	Domain string `json:"domain,omitempty"`
	// SpecialistName is the named expert the domain's workspace template seeds.
	SpecialistName        string               `json:"specialist_name,omitempty"`
	WorkspaceName         string               `json:"workspace_name,omitempty"`
	Route                 string               `json:"route,omitempty"`
	HomeWorkspaceName     string               `json:"home_workspace_name,omitempty"`
	HomeRoute             string               `json:"home_route,omitempty"`
	ConnectedProjectCount int                  `json:"connected_project_count"`
	Projects              []TodayStudioProject `json:"projects"`
	Items                 []TodayItem          `json:"items"`
}

// TodayStudioProject is one exact Assistant Project Link resolved to its
// current canonical workspace. Names and routes are display only; membership
// comes from the stable link, never from either value.
type TodayStudioProject struct {
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	Route       string `json:"route,omitempty"`
	State       string `json:"state"`
}

// TodaySpecialistSetupProjection consumes the setup journey's canonical root
// and child reconciliation. It carries navigation/presentation affordances
// only and grants the Personal Assistant no project, file, catalog, or runtime
// mutation authority.
type TodaySpecialistSetupProjection struct {
	Health                TodaySourceHealth             `json:"health"`
	JourneyID             string                        `json:"journey_id"`
	Title                 string                        `json:"title"`
	Lifecycle             string                        `json:"lifecycle"`
	CurrentStepID         string                        `json:"current_step_id,omitempty"`
	ConnectedProjectCount int                           `json:"connected_project_count"`
	ChildRunCount         int                           `json:"child_run_count"`
	UnfinishedChildCount  int                           `json:"unfinished_child_count"`
	Runs                  []TodaySpecialistSetupRun     `json:"runs"`
	SampleLibrary         *TodaySampleLibraryProjection `json:"sample_library,omitempty"`
	Actions               []TodaySpecialistSetupAction  `json:"actions"`
}

type TodaySpecialistSetupRun struct {
	RunID              string `json:"run_id"`
	RunKind            string `json:"run_kind"`
	Lifecycle          string `json:"lifecycle"`
	CurrentStepID      string `json:"current_step_id,omitempty"`
	ProjectWorkspaceID string `json:"project_workspace_id,omitempty"`
	ProjectName        string `json:"project_name,omitempty"`
	ProjectRoute       string `json:"project_route,omitempty"`
	SelectedModeID     string `json:"selected_mode_id,omitempty"`
}

type TodaySampleLibraryProjection struct {
	State               string `json:"state"`
	CapabilityInstalled bool   `json:"capability_installed"`
	ActiveRootCount     int    `json:"active_root_count"`
	IndexedRootCount    int    `json:"indexed_root_count"`
	AnalysisRootCount   int    `json:"analysis_root_count"`
}

type TodaySpecialistSetupAction struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Route string `json:"route,omitempty"`
}

type TodayLinks struct {
	PersonalHQ       string `json:"personal_hq,omitempty"`
	WorkingAgreement string `json:"working_agreement,omitempty"`
	Memory           string `json:"memory,omitempty"`
	Advanced         string `json:"advanced"`
}

// TodayProjection is the bounded server-owned Home projection. It carries only
// canonical IDs and routes derived from validated server records.
type TodayProjection struct {
	State              string                 `json:"state"`
	Relationship       APIState               `json:"relationship_state"`
	StateVersion       int64                  `json:"state_version,omitempty"`
	DisplayName        string                 `json:"display_name,omitempty"`
	Appearance         *types.AgentAppearance `json:"appearance,omitempty"`
	HQWorkspaceID      string                 `json:"hq_workspace_id,omitempty"`
	HQWorkspaceSlug    string                 `json:"hq_workspace_slug,omitempty"`
	Model              SourceAvailability     `json:"model"`
	Brief              TodayBriefProjection   `json:"brief"`
	WorkingOn          TodaySection           `json:"working_on"`
	NeedsYou           TodaySection           `json:"needs_you"`
	Done               TodaySection           `json:"done"`
	UnavailableSources []string               `json:"unavailable_sources"`
	// Deprecated: kept in the API for one release, but Today no longer renders
	// these as separate sections.
	Decisions       TodaySection `json:"decisions"`
	Priorities      TodaySection `json:"priorities"`
	Remembered      TodaySection `json:"remembered"`
	InterviewStatus string       `json:"interview_status,omitempty"`
	FollowUps       TodaySection `json:"follow_ups"`
	Results         TodaySection `json:"results"`
	// Studio is present only when the user accepted a domain specialist and a
	// workspace built from its blueprint exists. Otherwise there is nothing
	// honest to report and the section is absent rather than empty.
	Studio          *TodayStudioProjection          `json:"studio,omitempty"`
	SpecialistSetup *TodaySpecialistSetupProjection `json:"specialist_setup,omitempty"`
	// Meetings is present only when a meeting reader is wired and there is
	// something honest to say (see TodayMeetingsProjection).
	Meetings    *TodayMeetingsProjection `json:"meetings,omitempty"`
	Backups     TodaySection             `json:"backups"`
	NextCheckIn *time.Time               `json:"next_check_in,omitempty"`
	Links       TodayLinks               `json:"links"`
	GeneratedAt time.Time                `json:"generated_at"`
}

type todayRelationshipReader interface {
	Get(ctx context.Context, userID string) (*Projection, error)
}

type todayBriefReader interface {
	GetCurrent(ctx context.Context, workspaceID string) (*dailybrief.Revision, error)
}

type todayFollowUpReader interface {
	List(ctx context.Context, filter followup.Filter) ([]*followup.FollowUp, error)
}

type groundedFollowUp struct {
	item      *followup.FollowUp
	ref       dailybrief.SourceRef
	route     string
	ownerName string
}

type todaySpecialistSetupReader interface {
	GetSpecialistSetup(ctx context.Context, userID string) (*TodaySpecialistSetupProjection, error)
}

// JanitorResult summarizes one File Janitor workspace's recent applied actions
// for Today's Results line.
type JanitorResult struct {
	WorkspaceID   string
	WorkspaceName string
	Slug          string
	// FolderName is the base name of the folder the janitor tidies.
	FolderName string
	// Moved and Trashed count applied, not-undone actions in the window.
	Moved   int
	Trashed int
	// NewestActionID and NewestAt identify the most recent of those actions.
	NewestActionID string
	NewestAt       time.Time
}

// JanitorResultReader returns, for a user, the recent applied File Janitor
// actions of each workspace they own. Implemented in the server over
// filejanitor, so this package gains no dependency on it.
type JanitorResultReader interface {
	JanitorResults(ctx context.Context, userID string) ([]JanitorResult, error)
}

// FolderReceiptReader supplies already-resolved folder setup outcomes. Today
// reads them only to show recent, durable receipts; it cannot replay setup.
type FolderReceiptReader interface {
	RecentReceipts(ctx context.Context, userID string, since time.Time) ([]FolderOffer, error)
}

// FolderDigestReader provides the pending card and the durable setup receipts.
type FolderDigestReader interface {
	FolderReceiptReader
	Current(ctx context.Context, userID string) (FolderDigestView, error)
}

// TodayService reads canonical stores independently; it never generates a
// brief, mutates a Ticket, or changes a follow-up.
type TodayService struct {
	reviewHQ           PersonalHQReader
	reviewConfig       BriefConfigReader
	reviewFolders      FolderReviews
	relationship       todayRelationshipReader
	briefs             todayBriefReader
	workspaces         workspace.Store
	followUpWorkspaces dailybrief.WorkspaceSource
	followUps          todayFollowUpReader
	setup              todaySpecialistSetupReader
	janitorResults     JanitorResultReader
	curatorProtection  filecuratorguidance.ProtectionReader
	setupLearning      SetupLearnedCounter
	folderReceipts     FolderReceiptReader
	folderDigest       FolderDigestReader
	secondBrain        SecondBrainTodayReader
	workspaceBuilds    WorkspaceBuildReader
	hires              HireRecordReader
	hireLookRunning    func(workspaceID string) bool
	folderAgentItems   FolderAgentItems
	meetings           TodayMeetingReader
	backups            dailybrief.BackupSource
	backupCoverage     dailybrief.BackupCoverageSource
	coverageDeclines   BackupCoverageDeclines
	remembered         interface {
		ReviewItems(context.Context, string) ([]KnowledgeReviewItem, error)
	}
	interviewPreferences interface {
		ConfirmedProfilePreferences(context.Context, string) ([]ConfirmedInterviewPreference, error)
		Read(context.Context, string) (*KnowledgeInterview, error)
	}
	now func() time.Time
}

func NewTodayService(relationship todayRelationshipReader, briefs todayBriefReader, workspaces workspace.Store, followUps todayFollowUpReader) *TodayService {
	return &TodayService{
		relationship: relationship, briefs: briefs, workspaces: workspaces,
		followUpWorkspaces: workspaces, followUps: followUps, now: time.Now,
	}
}

// SetFollowUpWorkspaceSource selects the provenance-hydrating read source used
// only for follow-up-owner scope. Production points this at the canonical
// folder store while ordinary Today task reads retain the composed workspace
// store. It grants no write capability.
func (s *TodayService) SetFollowUpWorkspaceSource(source dailybrief.WorkspaceSource) {
	if s != nil {
		s.followUpWorkspaces = source
	}
}

// SetSpecialistSetupReader adds the optional canonical root/child/add-on
// overview after setup services are wired. The reader is read-only from the
// Personal Assistant's perspective.
func (s *TodayService) SetSpecialistSetupReader(reader todaySpecialistSetupReader) {
	if s != nil {
		s.setup = reader
	}
}

// SetJanitorResultReader adds File Janitor's recent results to Today's Results
// section. Unset, Today is exactly what it was without it. Startup wiring only.
func (s *TodayService) SetJanitorResultReader(reader JanitorResultReader) {
	if s != nil {
		s.janitorResults = reader
	}
}

// SetFileCuratorProtectionReader lets an inbox hire's first-batch report lead
// with a backup suggestion from the folder's stored protection fact, the same
// read the review console and the curator's chat use. Unset, the report is
// exactly what it was without it. Startup wiring only.
func (s *TodayService) SetFileCuratorProtectionReader(reader filecuratorguidance.ProtectionReader) {
	if s != nil {
		s.curatorProtection = reader
	}
}

// SetupLearnedCounter counts what the approved files taught Ori and the user has
// not yet answered, for the first-batch report's sentence (first-week FR16).
type SetupLearnedCounter interface {
	Count(ctx context.Context, userID string) int
}

// SetSetupLearning lets an inbox hire's report say what its files taught Ori.
// Unset, the report is exactly what it was without it. Startup wiring only.
func (s *TodayService) SetSetupLearning(counter SetupLearnedCounter) {
	if s != nil {
		s.setupLearning = counter
	}
}

func (s *TodayService) setupLearned(ctx context.Context, userID string) int {
	if s == nil || s.setupLearning == nil {
		return 0
	}
	return s.setupLearning.Count(ctx, userID)
}

// SetFolderReceiptReader enables seven-day setup receipts in Today's Results.
func (s *TodayService) SetFolderReceiptReader(reader FolderReceiptReader) {
	if s != nil {
		s.folderReceipts = reader
	}
}

// SecondBrainTodayReader is what Today reads about the connected notes folder.
type SecondBrainTodayReader interface {
	Status(ctx context.Context, userID string) (SecondBrainView, error)
	Look(ctx context.Context, userID string) (SecondBrainLookView, error)
}

// SetSecondBrainReader attaches the notes folder's look for Working on, Done
// and Needs you (second-brain FR32).
func (s *TodayService) SetSecondBrainReader(reader SecondBrainTodayReader) {
	if s != nil {
		s.secondBrain = reader
	}
}

// SetFolderDigestReader attaches both folder offer and receipt reads after the
// relationship and progression services are wired (Phase 22.7).
func (s *TodayService) SetFolderDigestReader(reader FolderDigestReader) {
	if s != nil {
		s.folderDigest = reader
		s.folderReceipts = reader
	}
}

// WorkspaceBuildReader reads the open "Build with your assistant" session.
type WorkspaceBuildReader interface {
	Read(ctx context.Context, userID string) (WorkspaceBuildDocument, error)
}

// SetWorkspaceBuildReader lists an unfinished build under Needs you (FR42).
// Unset, Today is exactly what it was. Startup wiring only.
func (s *TodayService) SetWorkspaceBuildReader(reader WorkspaceBuildReader) {
	if s != nil {
		s.workspaceBuilds = reader
	}
}

// Get builds Today. Reading it has no side effect on the starter missions:
// Today lists the brief's items, but the brief itself is displayed by the Daily
// Brief station in My HQ, and that panel is what reports a brief as seen.
func (s *TodayService) Get(ctx context.Context, userID string) (*TodayProjection, error) {
	now := time.Now().UTC()
	if s != nil && s.now != nil {
		now = s.now().UTC()
	}
	out := &TodayProjection{
		State: "unavailable", GeneratedAt: now, Links: TodayLinks{Advanced: "/agents"},
		Brief:     TodayBriefProjection{Health: todayUnavailable("not_loaded"), Items: []TodayItem{}},
		Decisions: emptyTodaySection(), Priorities: emptyTodaySection(), Remembered: emptyTodaySection(),
		FollowUps: emptyTodaySection(), Results: emptyTodaySection(),
		Backups:            TodaySection{Health: todayHealthForItems(nil, now), Items: []TodayItem{}},
		WorkingOn:          TodaySection{Health: todayHealthForItems(nil, now), Items: []TodayItem{}},
		NeedsYou:           TodaySection{Health: todayHealthForItems(nil, now), Items: []TodayItem{}},
		Done:               TodaySection{Health: todayHealthForItems(nil, now), Items: []TodayItem{}},
		UnavailableSources: []string{},
	}
	if s == nil || s.relationship == nil {
		return nil, errors.New("personal assistant today: relationship service unavailable")
	}
	relationship, err := s.relationship.Get(ctx, strings.TrimSpace(userID))
	if err != nil {
		return nil, err
	}
	out.Relationship = relationship.State
	out.StateVersion = relationship.StateVersion
	out.DisplayName = relationship.DisplayName
	out.Appearance = relationship.Appearance
	out.Model = relationship.Availability.Model
	switch relationship.State {
	case APIStateNeedsHire, APIStateHiring:
		out.State = "needs_hire"
		return out, nil
	case APIStateNeedsHQ, APIStateProvisioningHQ:
		// A genuinely hired assistant with no HQ. Today must not fetch or imply
		// an empty HQ record — there is nothing to fetch yet — and it must not
		// read as broken: this is an expected setup stage.
		out.State = "needs_hq"
		out.Links = TodayLinks{PersonalHQ: "/?quest=build-hq", Advanced: "/agents"}
		// A hire from the Agents page needs no HQ, so its look and report
		// show here too.
		hireNeeds, hireWorking, hireDone := s.hireItems(ctx, userID, now, out)
		needs := append(hireNeeds, TodayItem{
			ID: "personal-hq", Kind: "hq_setup", Title: "Build My HQ", Route: "/?panel=today",
		})
		out.NeedsYou = TodaySection{Health: todayHealthForItems(needs, now), Items: needs}
		if len(hireWorking) > 0 {
			out.WorkingOn = TodaySection{Health: todayHealthForItems(hireWorking, now), Items: hireWorking}
		}
		if len(hireDone) > 0 {
			out.Done = TodaySection{Health: todayHealthForItems(hireDone, now), Items: hireDone}
		}
		return out, nil
	case APIStateRepairNeeded:
		out.State = "repair_needed"
		return out, nil
	case APIStateActive, APIStatePaused:
		recordEvent(EventTodayViewed, EventData{
			AssistantID: relationship.AssistantID, WorkspaceID: relationship.HQWorkspaceID,
			State: string(relationship.State),
		})
	default:
		return nil, fmt.Errorf("personal assistant today: unsupported relationship state %q", relationship.State)
	}

	out.HQWorkspaceID = relationship.HQWorkspaceID
	ws, route, workspaceErr := s.loadHQ(relationship.HQWorkspaceID)
	if workspaceErr != nil {
		out.Brief.Health = todayUnavailable("hq_unavailable")
		out.Decisions.Health = todayUnavailable("hq_unavailable")
		out.Priorities.Health = todayUnavailable("hq_unavailable")
		out.Remembered.Health = todayUnavailable("hq_unavailable")
		out.FollowUps.Health = todayUnavailable("hq_unavailable")
		out.Results.Health = todayUnavailable("hq_unavailable")
		out.State = "partial"
		if relationship.State == APIStatePaused {
			out.State = "paused"
		}
		out.UnavailableSources = []string{"Personal HQ"}
		return out, nil
	}
	out.HQWorkspaceSlug = ws.FolderSlug
	out.Links = TodayLinks{
		PersonalHQ: route, WorkingAgreement: "/?personal-assistant=working-agreement",
		Memory: route + "#memory", Advanced: "/agents",
	}

	tasksByID := make(map[string]workspace.Task, len(ws.Tasks))
	for _, task := range ws.Tasks {
		tasksByID[task.ID] = task
	}
	s.loadTicketsAndResults(ws, route, now, out)
	folderOffers := s.loadFolderReceipts(ctx, userID, now, out)
	janitorRows := s.loadJanitorResults(ctx, userID, now, out)
	followUpsByRef := s.loadFollowUps(ctx, userID, relationship, now, out)
	meetingsByRef := s.loadMeetings(ctx, userID, relationship, now, out)
	backupsByRef := s.loadBackups(ctx, userID, relationship, now, out)
	s.loadBrief(ctx, userID, ws.ID, route, tasksByID, followUpsByRef, meetingsByRef, backupsByRef, out)
	out.Decisions = decisionsFromFollowUps(followUpsByRef, out.FollowUps.Health, now)
	s.loadRemembered(ctx, userID, relationship.State, out)
	out.Studio = s.loadStudio(userID, relationship.SpecialistSlug, relationship.HQWorkspaceID)
	out.SpecialistSetup = s.loadSpecialistSetup(ctx, userID, relationship.SpecialistSlug)
	out.NextCheckIn = nextTodayCheckIn(relationship, now)
	s.buildTodaySections(ctx, userID, relationship, ws, route, folderOffers, janitorRows, now, out)
	out.State = todayOverallState(relationship, out)
	return out, nil
}

// loadStudio reports finished work from exact Assistant Project Links. A
// matching blueprint name or physical parent is never enough: those are
// presentation and organization, not program-membership authority.
func (s *TodayService) loadStudio(userID, slug, hqID string) *TodayStudioProjection {
	entry, ok := specialist.Get(slug)
	if !ok || s.workspaces == nil {
		return nil
	}
	// The expected program and blueprint are the reviewed integration's, never
	// a copy carried by the specialist entry.
	integration, reviewed := reviewedintegration.Get(entry.IntegrationKey)
	if !reviewed {
		return nil
	}
	workspaces, err := s.workspaces.ListActive()
	if err != nil {
		return &TodayStudioProjection{
			Health: todayUnavailable("read_failed"), Domain: entry.DisplayName,
			Projects: []TodayStudioProject{}, Items: []TodayItem{},
		}
	}
	userID = strings.TrimSpace(userID)
	expectedProgramID := strings.TrimSpace(integration.ExpectedProgramID)
	var stations []*workspace.Workspace
	for _, candidate := range workspaces {
		if candidate == nil || strings.TrimSpace(candidate.ID) == strings.TrimSpace(hqID) {
			continue
		}
		state := candidate.GetAssistantProgramState()
		if state == nil || state.Declaration == nil {
			continue
		}
		key := state.Key.Normalize()
		if key.OwnerUserID != userID || key.ProgramID != expectedProgramID || state.Declaration.ID != expectedProgramID {
			continue
		}
		stations = append(stations, candidate)
	}
	if len(stations) == 0 {
		return nil
	}
	out := &TodayStudioProjection{
		Domain: entry.DisplayName, Projects: []TodayStudioProject{}, Items: []TodayItem{},
	}
	if len(stations) != 1 {
		out.Health = todayUnavailable("ambiguous_home")
		return out
	}
	station := stations[0]
	out.HomeWorkspaceName = truncateRunes(station.Name, 100)
	if route, ok := todayWorkspaceRoute(station, true); ok {
		out.HomeRoute = route
	} else {
		out.Health = todayUnavailable("workspace_slug_invalid")
		return out
	}

	// Songs only: a Home's resource workspace is not a song blueprint and must
	// not read as a stale reference that hides the whole section.
	linked, err := workspace.NewAssistantProgramStore(s.workspaces).LinkedSongProjects(station.ID)
	if err != nil {
		out.Health = todayUnavailable("read_failed")
		return out
	}
	sort.SliceStable(linked, func(i, j int) bool {
		left, right := strings.ToLower(linked[i].Name), strings.ToLower(linked[j].Name)
		if left != right {
			return left < right
		}
		return linked[i].ID < linked[j].ID
	})
	type studioResult struct {
		task  workspace.Task
		route string
	}
	results := make([]studioResult, 0)
	state := station.GetAssistantProgramState()
	var firstValidProject *workspace.Workspace
	invalidProject := false
	for _, project := range linked {
		if owner := strings.TrimSpace(project.OwnerUserID); owner != "" && owner != userID {
			invalidProject = true
			continue
		}
		provenance := project.GetTemplateProvenance()
		link := project.GetAssistantProjectLink()
		if provenance == nil || provenance.PluginOwner == nil || provenance.AssistantProgram == nil || link == nil ||
			provenance.PluginOwner.BlueprintID != integration.ExpectedBlueprintID ||
			!strings.EqualFold(provenance.PluginOwner.PluginID, state.Key.PluginID) ||
			provenance.AssistantProgram.ID != expectedProgramID {
			invalidProject = true
			continue
		}
		route, safe := todayWorkspaceRoute(project, false)
		if !safe {
			invalidProject = true
			continue
		}
		out.Projects = append(out.Projects, TodayStudioProject{
			WorkspaceID: project.ID, Name: truncateRunes(project.Name, 100),
			Route: route, State: string(project.Status),
		})
		if firstValidProject == nil {
			firstValidProject = project
		}
		for _, task := range project.Tasks {
			if task.CanonicalState() != workspace.TicketStateReview || strings.TrimSpace(task.Result) == "" {
				continue
			}
			results = append(results, studioResult{task: task, route: route})
		}
	}
	out.ConnectedProjectCount = len(out.Projects)
	if len(out.Projects) == 1 {
		out.WorkspaceName = out.Projects[0].Name
		out.Route = out.Projects[0].Route
		out.SpecialistName = primaryProjectAgentName(state, firstValidProject)
	}
	sort.SliceStable(results, func(i, j int) bool {
		left, right := taskSourceTime(results[i].task), taskSourceTime(results[j].task)
		if !left.Equal(right) {
			return left.After(right)
		}
		if results[i].task.ID != results[j].task.ID {
			return results[i].task.ID < results[j].task.ID
		}
		return results[i].task.WorkspaceID < results[j].task.WorkspaceID
	})
	var updated time.Time
	for _, result := range results {
		if len(out.Items) >= todayResultCap {
			break
		}
		task := result.task
		sourceAt := taskSourceTime(task)
		if sourceAt.After(updated) {
			updated = sourceAt
		}
		out.Items = append(out.Items, TodayItem{
			ID: task.ID, Kind: "studio_result", Title: truncateRunes(task.Description, 200),
			State: string(task.CanonicalState()), Attribution: truncateRunes(strings.TrimSpace(task.To), 100),
			Route:    recordTodayRoute(result.route, "ticket", task.ID),
			Ref:      dailybrief.SourceRef{WorkspaceID: task.WorkspaceID, EntityType: "task", EntityID: task.ID, Timestamp: sourceAt},
			SourceAt: sourceAt,
		})
	}
	out.Health = todayHealthForItems(out.Items, updated)
	if invalidProject {
		out.Health = todayUnavailable("stale_references")
	}
	return out
}

func todayWorkspaceRoute(ws *workspace.Workspace, assistant bool) (string, bool) {
	if ws == nil {
		return "", false
	}
	slug := strings.TrimSpace(ws.FolderSlug)
	if !todaySafeSlug.MatchString(slug) {
		return "", false
	}
	route := "/workspaces/" + url.PathEscape(slug)
	if assistant {
		route += "/assistant"
	}
	return route, true
}

func primaryProjectAgentName(state *workspace.AssistantProgramState, project *workspace.Workspace) string {
	if state == nil || state.Declaration == nil || project == nil {
		return ""
	}
	link := project.GetAssistantProjectLink()
	if link == nil {
		return ""
	}
	bindings := make(map[string]string, len(link.ProjectBindings.Bindings))
	for _, binding := range link.ProjectBindings.Bindings {
		bindings[binding.RoleID] = binding.AgentName
	}
	for _, role := range state.Declaration.Roles {
		if role.Scope == workspace.AssistantRoleScopeProject && role.Primary {
			return truncateRunes(strings.TrimSpace(bindings[role.ID]), 100)
		}
	}
	return ""
}

func (s *TodayService) loadSpecialistSetup(ctx context.Context, userID, slug string) *TodaySpecialistSetupProjection {
	entry, ok := specialist.Get(slug)
	if !ok || s.setup == nil {
		return nil
	}
	integration, reviewed := reviewedintegration.Get(entry.IntegrationKey)
	if !reviewed {
		return nil
	}
	projection, err := s.setup.GetSpecialistSetup(ctx, strings.TrimSpace(userID))
	if err != nil || projection == nil {
		// Without a read, the one quest that can be named safely is the install
		// quest: it resolves whatever the plugin's install state.
		return &TodaySpecialistSetupProjection{
			Health: todayUnavailable("read_failed"), JourneyID: integration.InstallQuestID(),
			Title: integration.InstallTitle, Runs: []TodaySpecialistSetupRun{},
			Actions: []TodaySpecialistSetupAction{},
		}
	}
	return projection
}

func (s *TodayService) loadHQ(workspaceID string) (*workspace.Workspace, string, error) {
	if s.workspaces == nil {
		return nil, "", errors.New("workspace store unavailable")
	}
	ws, err := s.workspaces.Get(strings.TrimSpace(workspaceID))
	if err != nil || ws == nil || strings.TrimSpace(ws.ID) != strings.TrimSpace(workspaceID) {
		return nil, "", errors.New("workspace missing")
	}
	slug := strings.TrimSpace(ws.FolderSlug)
	if !todaySafeSlug.MatchString(slug) {
		return nil, "", errors.New("workspace slug invalid")
	}
	return ws, "/workspaces/" + url.PathEscape(slug), nil
}

func (s *TodayService) loadTicketsAndResults(ws *workspace.Workspace, route string, now time.Time, out *TodayProjection) {
	priorities := make([]workspace.Task, 0)
	results := make([]workspace.Task, 0)
	todayEnd := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 59, int(time.Second-time.Nanosecond), time.UTC)
	for _, task := range ws.Tasks {
		switch task.CanonicalState() {
		case workspace.TicketStateReady:
			// Undated Ready work is an explicit current priority. Dated work
			// enters Today only once due; future commitments remain in HQ.
			if task.DueDate == nil || !task.DueDate.After(todayEnd) {
				priorities = append(priorities, task)
			}
		case workspace.TicketStateReview:
			if strings.TrimSpace(task.Result) != "" {
				results = append(results, task)
			}
		}
	}
	sort.SliceStable(priorities, func(i, j int) bool {
		left, right := priorities[i], priorities[j]
		if (left.DueDate == nil) != (right.DueDate == nil) {
			return left.DueDate != nil
		}
		if left.DueDate != nil && right.DueDate != nil && !left.DueDate.Equal(*right.DueDate) {
			return left.DueDate.Before(*right.DueDate)
		}
		if left.Priority != right.Priority {
			return left.Priority > right.Priority
		}
		if left.StateRank != right.StateRank {
			return left.StateRank < right.StateRank
		}
		return left.ID < right.ID
	})
	sort.SliceStable(results, func(i, j int) bool {
		left, right := taskSourceTime(results[i]), taskSourceTime(results[j])
		if !left.Equal(right) {
			return left.After(right)
		}
		return results[i].ID < results[j].ID
	})
	out.Priorities = taskTodaySection(priorities, route, "ticket", todayPriorityCap)
	out.Results = taskTodaySection(results, route, "result", todayResultCap)
	_ = now
}

const todayFolderReceiptWindow = 7 * 24 * time.Hour

// loadFolderReceipts reserves space in Results for recent, server-observed
// setups. An inaccessible receipt source leaves other Today sections intact.
func (s *TodayService) loadFolderReceipts(ctx context.Context, userID string, now time.Time, out *TodayProjection) []FolderOffer {
	if s.folderReceipts == nil || out.Results.Health.Status == TodaySectionUnavailable {
		return nil
	}
	offers, err := s.folderReceipts.RecentReceipts(ctx, userID, now.Add(-todayFolderReceiptWindow))
	if err != nil {
		logger.Warn("personal assistant today: folder receipts unavailable", logger.Fields{"error": err.Error()})
		return nil
	}
	items := make([]TodayItem, 0, min(len(offers), todayResultCap))
	for _, offer := range offers {
		if len(items) >= todayResultCap {
			break
		}
		if item, ok := s.folderReceiptTodayItem(offer, now); ok {
			items = append(items, item)
		}
	}
	if len(items) == 0 {
		return offers
	}
	out.Results.Items = append(items, out.Results.Items...)
	if len(out.Results.Items) > todayResultCap {
		out.Results.Items = out.Results.Items[:todayResultCap]
	}
	out.Results.Health = todayHealthForItems(out.Results.Items, now)
	return offers
}

func (s *TodayService) folderReceiptTodayItem(offer FolderOffer, now time.Time) (TodayItem, bool) {
	if offer.Outcome == nil || offer.ResolvedAt == nil || offer.ResolvedAt.After(now) ||
		now.Sub(*offer.ResolvedAt) > todayFolderReceiptWindow || offer.Outcome.WorkspaceID == "" || s.workspaces == nil {
		return TodayItem{}, false
	}
	ws, err := s.workspaces.Get(offer.Outcome.WorkspaceID)
	if err != nil || !todayWorkspaceOpens(ws, offer.Outcome.WorkspaceID) {
		return TodayItem{}, false
	}
	route := "/workspaces/" + url.PathEscape(ws.FolderSlug)
	kind := offer.Outcome.Kind
	var title, detail string
	switch kind {
	case FolderChoiceProject:
		title = "Set up " + ws.Name
		parts := make([]string, 0, 4)
		for _, row := range offer.Outcome.Receipt {
			switch row.Kind {
			case "folder":
				parts = append(parts, "Linked "+row.Name)
			case "blueprint":
				parts = append(parts, "Blueprint: "+row.Name)
			case "agent":
				parts = append(parts, "Agent: "+row.Name)
			case "task":
				parts = append(parts, "First ticket: "+row.Name)
			}
		}
		detail = strings.Join(parts, " · ")
	case FolderChoiceTidy:
		folder := strings.TrimSpace(offer.Subject.Name)
		if folder == "" {
			return TodayItem{}, false
		}
		title = "Set up Filing for " + folder
		if offer.Outcome.Existing {
			title = "Opened Filing for " + folder
		}
		detail = "Folder ready for review"
		route += "?panel=file-janitor"
	default:
		return TodayItem{}, false
	}
	return TodayItem{
		ID: offer.ID, Kind: "folder_setup", Title: truncateRunes(title, 200),
		Detail: truncateRunes(detail, 500), Attribution: truncateRunes(ws.Name, 120),
		Route: route, SourceAt: *offer.ResolvedAt,
		Ref: dailybrief.SourceRef{WorkspaceID: ws.ID, EntityType: "folder_setup", EntityID: offer.ID, Timestamp: *offer.ResolvedAt},
	}, true
}

// todayJanitorWindow is how recent a File Janitor action must be to appear.
const todayJanitorWindow = 24 * time.Hour

// loadJanitorResults appends one "janitor_result" line per File Janitor
// workspace that applied actions in the last day, after the HQ results and
// within the same cap. It is one decorative line, not a source the brief
// depends on: a read failure logs and adds nothing, and the section's health is
// never changed by it.
func (s *TodayService) loadJanitorResults(ctx context.Context, userID string, now time.Time, out *TodayProjection) []JanitorResult {
	if s.janitorResults == nil || out.Results.Health.Status == TodaySectionUnavailable {
		return nil
	}
	results, err := s.janitorResults.JanitorResults(ctx, strings.TrimSpace(userID))
	if err != nil {
		logger.Warn("personal assistant today: File Janitor results unavailable", logger.Fields{"error": err.Error()})
		out.UnavailableSources = appendSource(out.UnavailableSources, "Filing")
		return nil
	}
	sort.SliceStable(results, func(i, j int) bool { return results[i].NewestAt.After(results[j].NewestAt) })
	for _, result := range results {
		if len(out.Results.Items) >= todayResultCap {
			break
		}
		item, ok := janitorTodayItem(result, now)
		if ok {
			out.Results.Items = append(out.Results.Items, item)
		}
	}
	return results
}

// janitorTodayItem renders one File Janitor result, or false when it has
// nothing recent to report or no safe route.
func janitorTodayItem(result JanitorResult, now time.Time) (TodayItem, bool) {
	slug := strings.TrimSpace(result.Slug)
	folder := strings.TrimSpace(result.FolderName)
	if (result.Moved <= 0 && result.Trashed <= 0) || !todaySafeSlug.MatchString(slug) || folder == "" ||
		result.NewestAt.IsZero() || now.Sub(result.NewestAt) > todayJanitorWindow {
		return TodayItem{}, false
	}
	var title string
	switch {
	case result.Moved > 0:
		title = fmt.Sprintf("Filed %s into %s/Filed", countFiles(result.Moved), folder)
	default:
		title = fmt.Sprintf("Sent %s to Trash from %s", countFiles(result.Trashed), folder)
	}
	detail := "Undo from History"
	if result.Moved > 0 && result.Trashed > 0 {
		detail = fmt.Sprintf("%d sent to Trash · %s", result.Trashed, detail)
	}
	return TodayItem{
		ID: result.NewestActionID, Kind: "janitor_result",
		Title: truncateRunes(title, 200), Detail: detail,
		Attribution: truncateRunes(strings.TrimSpace(result.WorkspaceName), 120),
		// The workspace page's File Janitor console, opened on its History tab.
		Route: "/workspaces/" + url.PathEscape(slug) + "?panel=file-janitor&tab=history",
		Ref: dailybrief.SourceRef{
			WorkspaceID: result.WorkspaceID, EntityType: "file_janitor_batch",
			EntityID: result.NewestActionID, Timestamp: result.NewestAt,
		},
		SourceAt: result.NewestAt,
	}, true
}

// countFiles says "1 file" or "N files".
func countFiles(n int) string {
	if n == 1 {
		return "1 file"
	}
	return fmt.Sprintf("%d files", n)
}

func taskTodaySection(tasks []workspace.Task, route, kind string, cap int) TodaySection {
	items := make([]TodayItem, 0, min(len(tasks), cap))
	var updated time.Time
	for _, task := range tasks {
		if len(items) >= cap {
			break
		}
		sourceAt := taskSourceTime(task)
		if sourceAt.After(updated) {
			updated = sourceAt
		}
		items = append(items, TodayItem{
			ID: task.ID, Kind: kind, Title: truncateRunes(task.Description, 200),
			State: string(task.CanonicalState()), Route: recordTodayRoute(route, "ticket", task.ID),
			Ref:   dailybrief.SourceRef{WorkspaceID: task.WorkspaceID, EntityType: "task", EntityID: task.ID, Timestamp: sourceAt},
			DueAt: task.DueDate, SourceAt: sourceAt,
		})
	}
	return TodaySection{Health: todayHealthForItems(items, updated), Items: items}
}

func taskSourceTime(task workspace.Task) time.Time {
	if task.CompletedAt != nil {
		return task.CompletedAt.UTC()
	}
	if task.StartedAt != nil {
		return task.StartedAt.UTC()
	}
	return task.CreatedAt.UTC()
}

func (s *TodayService) loadFollowUps(ctx context.Context, userID string, relationship *Projection, now time.Time, out *TodayProjection) map[string]groundedFollowUp {
	byRef := map[string]groundedFollowUp{}
	if s.followUps == nil {
		out.FollowUps = TodaySection{Health: todayUnavailable("service_unavailable"), Items: []TodayItem{}}
		return byRef
	}
	cfg := todayFollowUpConfig(relationship)
	scope := dailybrief.ResolveWorkspaceScope(s.followUpWorkspaces, cfg, userID)
	ownerScope := dailybrief.ResolveFollowUpOwnerScope(s.followUpWorkspaces, scope, cfg.WorkspaceID, userID)
	partial := len(ownerScope.Gaps) > 0
	successfulReads, failedReads := 0, 0
	accepted := make([]groundedFollowUp, 0)
	for _, owner := range ownerScope.Owners {
		rows, err := s.followUps.List(ctx, followup.Filter{
			UserID: strings.TrimSpace(userID), WorkspaceID: owner.WorkspaceID,
			Statuses: []followup.Status{followup.StatusActive, followup.StatusReopened},
		})
		if err != nil {
			partial = true
			failedReads++
			continue
		}
		successfulReads++
		baseRoute := "/workspaces/" + url.PathEscape(owner.WorkspaceSlug)
		for _, item := range rows {
			if item == nil || item.UserID != strings.TrimSpace(userID) || item.WorkspaceID != owner.WorkspaceID ||
				strings.TrimSpace(item.ID) == "" || item.ID != strings.TrimSpace(item.ID) ||
				(item.Status != followup.StatusActive && item.Status != followup.StatusReopened) {
				continue
			}
			copyItem := *item
			ref := dailybrief.SourceRef{
				WorkspaceID: owner.WorkspaceID, WorkspaceSlug: owner.WorkspaceSlug,
				EntityType: "follow_up", EntityID: copyItem.ID, Timestamp: copyItem.UpdatedAt,
			}
			if _, duplicate := byRef[ref.Key()]; duplicate {
				continue
			}
			grounded := groundedFollowUp{
				item: &copyItem, ref: ref, route: recordTodayRoute(baseRoute, "follow_up", copyItem.ID),
				ownerName: truncateRunes(owner.Name, 100),
			}
			byRef[ref.Key()] = grounded
			accepted = append(accepted, grounded)
		}
	}

	sort.SliceStable(accepted, func(i, j int) bool {
		left, right := accepted[i], accepted[j]
		leftStale, rightStale := left.item.IsStale(now), right.item.IsStale(now)
		if leftStale != rightStale {
			return leftStale
		}
		if (left.item.DueAt == nil) != (right.item.DueAt == nil) {
			return left.item.DueAt != nil
		}
		if left.item.DueAt != nil && right.item.DueAt != nil && !left.item.DueAt.Equal(*right.item.DueAt) {
			return left.item.DueAt.Before(*right.item.DueAt)
		}
		if !left.item.UpdatedAt.Equal(right.item.UpdatedAt) {
			return left.item.UpdatedAt.Before(right.item.UpdatedAt)
		}
		if left.ref.WorkspaceID != right.ref.WorkspaceID {
			return left.ref.WorkspaceID < right.ref.WorkspaceID
		}
		return left.item.ID < right.item.ID
	})
	items := make([]TodayItem, 0, min(len(accepted), todayFollowUpCap))
	var updated time.Time
	for _, grounded := range accepted {
		if len(items) >= todayFollowUpCap {
			break
		}
		if grounded.item.UpdatedAt.After(updated) {
			updated = grounded.item.UpdatedAt
		}
		items = append(items, followUpTodayItem(grounded))
	}
	health := todayHealthForItems(items, updated)
	switch {
	case successfulReads == 0 && (failedReads > 0 || len(ownerScope.Owners) == 0):
		health = todayUnavailable("read_failed")
	case partial:
		health = TodaySourceHealth{Status: TodaySectionPartial, Reason: "some_sources_unavailable", UpdatedAt: updated}
	}
	out.FollowUps = TodaySection{Health: health, Items: items}
	return byRef
}

func todayFollowUpConfig(relationship *Projection) dailybrief.Config {
	cfg := dailybrief.Config{Scope: dailybrief.ScopeSelected}
	if relationship == nil {
		return cfg
	}
	cfg.WorkspaceID = strings.TrimSpace(relationship.HQWorkspaceID)
	if relationship.DailyBrief == nil {
		return cfg
	}
	brief := relationship.DailyBrief
	if brief.Scope == dailybrief.ScopeAll || brief.Scope == dailybrief.ScopeSelected {
		cfg.Scope = brief.Scope
	}
	cfg.SelectedWorkspaceIDs = append([]string(nil), brief.SelectedWorkspaceIDs...)
	cfg.IncludeFutureWorkspaces = brief.IncludeFutureWorkspaces
	cfg.UpdatedAt = brief.UpdatedAt
	return cfg
}

func decisionsFromFollowUps(byRef map[string]groundedFollowUp, sourceHealth TodaySourceHealth, now time.Time) TodaySection {
	if sourceHealth.Status == TodaySectionUnavailable {
		return TodaySection{Health: sourceHealth, Items: []TodayItem{}}
	}
	decisions := make([]groundedFollowUp, 0)
	for _, grounded := range byRef {
		if grounded.item.Category == followup.CategoryNeedsDecision &&
			(grounded.item.Status == followup.StatusActive || grounded.item.Status == followup.StatusReopened) {
			decisions = append(decisions, grounded)
		}
	}
	sort.SliceStable(decisions, func(i, j int) bool {
		left, right := decisions[i], decisions[j]
		if left.item.IsStale(now) != right.item.IsStale(now) {
			return left.item.IsStale(now)
		}
		if !left.item.UpdatedAt.Equal(right.item.UpdatedAt) {
			return left.item.UpdatedAt.Before(right.item.UpdatedAt)
		}
		if left.ref.WorkspaceID != right.ref.WorkspaceID {
			return left.ref.WorkspaceID < right.ref.WorkspaceID
		}
		return left.item.ID < right.item.ID
	})
	items := make([]TodayItem, 0, min(len(decisions), todayDecisionCap))
	var updated time.Time
	for _, item := range decisions {
		if len(items) >= todayDecisionCap {
			break
		}
		items = append(items, followUpTodayItem(item))
		if item.item.UpdatedAt.After(updated) {
			updated = item.item.UpdatedAt
		}
	}
	health := todayHealthForItems(items, updated)
	if sourceHealth.Status == TodaySectionPartial {
		health = TodaySourceHealth{Status: TodaySectionPartial, Reason: sourceHealth.Reason, UpdatedAt: updated}
	}
	return TodaySection{Health: health, Items: items}
}

func followUpTodayItem(grounded groundedFollowUp) TodayItem {
	item := grounded.item
	return TodayItem{
		ID: item.ID, Kind: "follow_up", Title: truncateRunes(item.Title, 200), Detail: truncateRunes(item.Counterparty, 100),
		State: string(item.Status), Attribution: grounded.ownerName, Route: grounded.route, Ref: grounded.ref,
		DueAt: item.DueAt, SourceAt: item.UpdatedAt,
	}
}

func (s *TodayService) loadBrief(ctx context.Context, userID, workspaceID, route string, tasks map[string]workspace.Task, followUps map[string]groundedFollowUp, meetings map[string]TodayItem, backups map[string]TodayItem, out *TodayProjection) {
	out.Brief = TodayBriefProjection{Health: todayUnavailable("service_unavailable"), Items: []TodayItem{}}
	if s.briefs == nil {
		return
	}
	revision, err := s.briefs.GetCurrent(ctx, workspaceID)
	if errors.Is(err, dailybrief.ErrRevisionNotFound) {
		out.Brief.Health = TodaySourceHealth{Status: TodaySectionHealthyEmpty}
		return
	}
	if err != nil || revision == nil {
		out.Brief.Health = todayUnavailable("read_failed")
		return
	}
	if revision.UserID != strings.TrimSpace(userID) || revision.WorkspaceID != workspaceID {
		out.Brief.Health = todayUnavailable("ownership_mismatch")
		return
	}
	var content dailybrief.BriefContent
	if err := json.Unmarshal([]byte(revision.ContentJSON), &content); err != nil {
		out.Brief.Health = todayUnavailable("malformed_content")
		return
	}
	items := make([]TodayItem, 0, todayBriefCap)
	referenced, dropped := 0, 0
	seenBackups := map[string]bool{}
	appendRef := func(title, detail string, ref dailybrief.SourceRef) {
		if len(items) >= todayBriefCap || strings.TrimSpace(title) == "" {
			return
		}
		if ref.EntityType == dailybrief.EntityBackupObservation {
			if seenBackups[ref.Key()] {
				return
			}
			seenBackups[ref.Key()] = true
			if item, ok := backups[ref.Key()]; ok {
				referenced++
				items = append(items, item)
			}
			return
		}
		if ref.EntityType == dailybrief.EntityCalendarEvent {
			// Meetings leave today's agenda routinely: the day rolls over under
			// yesterday's brief, a meeting is canceled, or today's calendar read
			// failed. A meeting ref that no longer grounds is skipped, not
			// counted as a stale reference that would hide the whole brief.
			if item, ok := groundedTodayItem(title, detail, ref, route, tasks, followUps, meetings); ok {
				referenced++
				items = append(items, item)
			}
			return
		}
		referenced++
		item, ok := groundedTodayItem(title, detail, ref, route, tasks, followUps, meetings)
		if ok {
			items = append(items, item)
		} else {
			dropped++
		}
	}
	for _, item := range content.NeedsAttention {
		appendRef(item.Title, item.Reason, item.Ref)
	}
	for _, item := range content.TodaysPlan {
		appendRef(item.Title, item.Reason, item.Ref)
	}
	for _, item := range content.SinceLastBrief {
		appendRef(item.Title, item.Summary, item.Ref)
	}
	for _, source := range content.BackupEvidence {
		appendRef("Stored Backup & Recovery evidence", "", source.Ref)
	}
	health := TodaySourceHealth{Status: TodaySectionAvailable, UpdatedAt: revision.GeneratedAt}
	opening := truncateRunes(content.OpeningSummary, 500)
	if content.BackupHostRendered {
		opening = "This brief records stored backup observations from its generation time. Open the owning workspace for current evidence; snapshots and user reports are not proof of protection."
	}
	gaps := boundedTodayGaps(content.DataGaps)
	if dropped > 0 {
		health = TodaySourceHealth{Status: TodaySectionUnavailable, Reason: "stale_references", UpdatedAt: revision.GeneratedAt}
		opening = ""
		if len(gaps) < 5 {
			gaps = append(gaps, "stale brief references were omitted")
		}
	}
	if referenced == 0 && strings.TrimSpace(opening) == "" {
		health.Status = TodaySectionHealthyEmpty
	}
	out.Brief = TodayBriefProjection{
		Health: health, RevisionID: revision.ID, OpeningSummary: opening,
		GeneratedAt: revision.GeneratedAt, Degraded: content.Degraded,
		DataGaps: gaps, Items: items,
	}
}

func groundedTodayItem(title, detail string, ref dailybrief.SourceRef, route string, tasks map[string]workspace.Task, followUps map[string]groundedFollowUp, meetings map[string]TodayItem) (TodayItem, bool) {
	switch ref.EntityType {
	case dailybrief.EntityCalendarEvent:
		// detail is the brief's reason code; the title is the meeting's own.
		return groundedMeetingBriefItem(detail, ref, meetings)
	case "task":
		task, ok := tasks[ref.EntityID]
		if !ok || ref.WorkspaceID != task.WorkspaceID {
			return TodayItem{}, false
		}
		return TodayItem{ID: task.ID, Kind: "brief", Title: truncateRunes(title, 200), Detail: truncateRunes(detail, 300), Route: recordTodayRoute(route, "ticket", task.ID), Ref: ref, SourceAt: ref.Timestamp}, true
	case "follow_up":
		grounded, ok := followUps[ref.Key()]
		if !ok || grounded.item == nil || ref.WorkspaceID != grounded.item.WorkspaceID || ref.EntityID != grounded.item.ID {
			return TodayItem{}, false
		}
		return TodayItem{
			ID: grounded.item.ID, Kind: "brief", Title: truncateRunes(title, 200), Detail: truncateRunes(detail, 300),
			Attribution: grounded.ownerName, Route: grounded.route, Ref: grounded.ref, SourceAt: grounded.ref.Timestamp,
		}, true
	default:
		return TodayItem{}, false
	}
}

func boundedTodayGaps(gaps []string) []string {
	out := make([]string, 0, min(len(gaps), 5))
	for _, gap := range gaps {
		if len(out) >= 5 {
			break
		}
		if gap = strings.TrimSpace(gap); gap != "" {
			out = append(out, truncateRunes(gap, 100))
		}
	}
	return out
}

func nextTodayCheckIn(relationship *Projection, now time.Time) *time.Time {
	if relationship == nil || relationship.DailyBrief == nil || relationship.State == APIStatePaused {
		return nil
	}
	cfg := dailybrief.Config{
		Timezone: relationship.DailyBrief.Timezone, ScheduleDays: relationship.DailyBrief.ScheduleDays,
		ScheduleTime: relationship.DailyBrief.ScheduleTime, ScheduleEnabled: relationship.DailyBrief.ScheduleEnabled,
	}
	next, ok, err := dailybrief.NextOccurrence(cfg, now)
	if err != nil || !ok {
		return nil
	}
	return &next
}

func todayOverallState(relationship *Projection, out *TodayProjection) string {
	if relationship.State == APIStatePaused {
		return "paused"
	}
	health := []TodaySourceHealth{out.Brief.Health, out.Decisions.Health, out.Priorities.Health, out.FollowUps.Health, out.Results.Health}
	unavailable, itemCount := false, len(out.Brief.Items)+len(out.Decisions.Items)+len(out.Priorities.Items)+len(out.FollowUps.Items)+len(out.Results.Items)
	if out.Remembered.Health.Reason != "review_store_unavailable" {
		health = append(health, out.Remembered.Health)
		itemCount += len(out.Remembered.Items)
	}
	// Studio counts only when it is actually being reported. An absent studio
	// is not a degraded source, so it must not turn Today "partial".
	if out.Studio != nil {
		health = append(health, out.Studio.Health)
		itemCount += len(out.Studio.Items)
	}
	if out.SpecialistSetup != nil {
		health = append(health, out.SpecialistSetup.Health)
	}
	// Meetings, like Studio, counts only when reported. Not connected and
	// needs-setup are healthy-empty nudges, so only a failed or partial
	// calendar read can make Today "partial".
	if out.Meetings != nil {
		health = append(health, out.Meetings.Health)
		itemCount += len(out.Meetings.Items)
	}
	for _, source := range health {
		if source.Status == TodaySectionUnavailable || source.Status == TodaySectionPartial {
			unavailable = true
		}
	}
	if unavailable {
		return "partial"
	}
	if !relationship.Availability.Model.Available {
		return "model_unavailable"
	}
	if itemCount == 0 && strings.TrimSpace(out.Brief.OpeningSummary) == "" {
		return "healthy_empty"
	}
	return "active"
}

func todayHealthForItems(items []TodayItem, updated time.Time) TodaySourceHealth {
	status := TodaySectionAvailable
	if len(items) == 0 {
		status = TodaySectionHealthyEmpty
	}
	return TodaySourceHealth{Status: status, UpdatedAt: updated}
}

func todayUnavailable(reason string) TodaySourceHealth {
	return TodaySourceHealth{Status: TodaySectionUnavailable, Reason: reason}
}

func emptyTodaySection() TodaySection {
	return TodaySection{Health: todayUnavailable("not_loaded"), Items: []TodayItem{}}
}

func recordTodayRoute(base, kind, id string) string {
	values := url.Values{}
	values.Set(kind, strings.TrimSpace(id))
	return base + "?" + values.Encode()
}
