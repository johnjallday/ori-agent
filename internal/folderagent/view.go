package folderagent

import (
	"context"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// MaxNextFolders is how many unopened folder names a report lists.
const MaxNextFolders = 5

// Report actions.
const (
	ActionSetUp       = "set_up"
	ActionKeep        = "keep"
	ActionLookFurther = "look_further"
)

// View is what the card, Needs you, the tile and the workspace page show.
// Every string names folders by name and never by path.
type View struct {
	AsksWhere      bool   `json:"asks_where,omitempty"`
	InsideProjects string `json:"inside_projects,omitempty"`
	HomeFirst      bool   `json:"home_first,omitempty"`
	WorkspaceID    string `json:"workspace_id"`
	// Link names the linked folder this report is for; empty for the
	// workspace's own folder. A card is identified by both.
	Link string `json:"link,omitempty"`
	// Waiting says a linked folder's look waits for another look in the same
	// workspace to finish (signed Waiting to look).
	Waiting       bool   `json:"waiting,omitempty"`
	OriginHomeID  string `json:"origin_home_id,omitempty"`
	WorkspaceName string `json:"workspace_name"`
	Route         string `json:"route,omitempty"`
	FolderName    string `json:"folder_name"`
	AgentName     string `json:"agent_name"`
	TicketID      string `json:"ticket_id,omitempty"`
	Brief         string `json:"brief"`
	State         State  `json:"state"`

	// Receipt is the card's line right after Start.
	Receipt      string   `json:"receipt,omitempty"`
	Progress     Progress `json:"progress"`
	ProgressLine string   `json:"progress_line,omitempty"`

	ProjectHolders     *ProjectHoldersView    `json:"project_holders,omitempty"`
	StationHire        bool                   `json:"station_hire,omitempty"` // this look uses the separate Build press, not the old Downloads install route
	StationOffer       bool                   `json:"station_offer,omitempty"`
	FilingPile         *LooseFilePile         `json:"filing_pile,omitempty"`
	FilingReviewHint   string                 `json:"filing_review_hint,omitempty"`
	OrganizationReview bool                   `json:"organization_review,omitempty"`
	RootPolicy         folderlook.RootPolicy  `json:"root_policy,omitempty"`
	PolicyNote         string                 `json:"policy_note,omitempty"`
	ExploreFolder      bool                   `json:"explore_folder,omitempty"`
	FactsLine          string                 `json:"facts_line,omitempty"`
	StageLine          string                 `json:"stage_line,omitempty"`
	Stage              foldermap.Stage        `json:"stage,omitempty"`
	Candidates         []folderlook.Candidate `json:"candidates,omitempty"`
	NextFolders        []string               `json:"next_folders,omitempty"`
	// LargeFolders are folders too large for any look to open, named apart
	// from NextFolders so the report never says a press will open them.
	LargeFolders  []string `json:"large_folders,omitempty"`
	ModelSentence string   `json:"model_sentence,omitempty"`
	// Look is the look the report offers and its button's name; nil when it
	// offers none (look-further-with-a-job). ActionLookFurther is among
	// Actions exactly when it is set.
	Look *LookOffer `json:"look_offer,omitempty"`
	// LookedAt is when Ori last walked the folder for this report (the map's
	// own stamp, carried with a report carried over); zero when unknown, and on
	// a look in progress, a failed look and a place receipt.
	LookedAt      time.Time `json:"looked_at,omitzero"`
	ToolsSentence string    `json:"tools_sentence,omitempty"`
	Actions       []string  `json:"actions,omitempty"`
	Plan          *PlanView `json:"plan,omitempty"`
	Setup         *Setup    `json:"setup,omitempty"`
	// FilingRecommendationDone describes a completed recommendation, not an install.
	FilingRecommendationDone bool `json:"filing_recommendation_done,omitempty"`
	// FilingPermissionRequired is live display state, never persisted or hashed.
	FilingPermissionRequired bool          `json:"filing_permission_required,omitempty"`
	Failure                  string        `json:"failure,omitempty"`
	Nested                   *WorkspaceRef `json:"nested,omitempty"`
	UpdatedAt                time.Time     `json:"updated_at"`

	// Premise is "This looks like a <kind> folder" and its answer
	// (confirm-and-visible-installs FR1–FR6); nil when the folder is not asked.
	// While its state is "asked" the report waits on it: the plan is prepared
	// but the card shows only the question, and Set it up is refused.
	Premise *PremiseView `json:"premise,omitempty"`

	// The agent's words (PRD FR24), shown as text, never executed.
	DocumentsFirstLook bool   `json:"documents_first_look,omitempty"`
	WhatItIs           string `json:"what_it_is,omitempty"`
	SuggestedGoal      string `json:"suggested_goal,omitempty"`
	FirstTicket        string `json:"first_ticket,omitempty"`
	FirstTicketWhy     string `json:"first_ticket_why,omitempty"`
	Question           string `json:"question,omitempty"`
	// AskFolders are the question's pickable folder names.
	AskFolders []folderlook.AskFolder `json:"ask_folders,omitempty"`
	// LeftOut maps a section to the sentence shown in its place when the
	// agent left it out or the host dropped it.
	LeftOut map[string]string `json:"left_out,omitempty"`
	// NextTicket is the agent's first ticket, created when Set it up
	// finished; Start this starts it.
	NextTicket *NextTicketView `json:"next_ticket,omitempty"`
	// GoalOffer is the agent's suggested goal, offered once the run is done
	// and while the workspace has no goal and the owner has not answered
	// (Use this goal, Edit, Not now). Nil otherwise.
	GoalOffer *GoalOfferView `json:"goal_offer,omitempty"`
	// SongsOffer is the Commander's offer to learn the songs, made once after a
	// Set it up run that put the folder in a Home, and before the goal offer
	// (Learn them, Not now). Nil when none is waiting.
	SongsOffer *SongsOfferView `json:"songs_offer,omitempty"`
	// Learning is the reading of the songs once the owner said "Learn them":
	// the line it shows while it runs, and how it ended. Nil before that.
	Learning *LearningView `json:"learning,omitempty"`
	// Landing is where a watched run goes once it finished with every step
	// done and its plan included the Home step: the Home's Map, asking it to
	// open the projects sheet. Nil for every other run, which keeps Route.
	Landing *Landing `json:"landing,omitempty"`
	// Chat is where the latest report was posted in the Commander's
	// conversation (workspace chat sync); nil when none was.
	Chat *ChatRef `json:"chat,omitempty"`
	// Notice is one sentence about the press that answered with this view:
	// what kept its old name after becoming a folder's place
	// (linked-folder-becomes-place PRD 14). Never stored.
	Notice string `json:"notice,omitempty"`
	// TicketOpen names the ticket that keeps the group and Home steps from
	// starting, while one runs or waits for a choice (PRD 18); "" otherwise.
	TicketOpen string `json:"ticket_open,omitempty"`
	// LookedIn heads a hand-off's report carried over from the first
	// workspace's look: "This is what Ori found when <agent> looked in
	// <workspace>." (PRD 28); "" otherwise.
	LookedIn string `json:"looked_in,omitempty"`
}

// GoalOfferView is the sentence the offer shows; MaxRunes bounds an edit.
type GoalOfferView struct {
	Goal     string `json:"goal"`
	MaxRunes int    `json:"max_runes"`
	// Basis says where the sentence came from: GoalBasisLearned (written by the
	// agent after it learned the songs) or GoalBasisLook (the first look's).
	Basis string `json:"basis,omitempty"`
}

// Landing names the Home a finished run lands in, for the card's "Opening
// <Name>…" line, and the route that opens its Map with the projects sheet.
type Landing struct {
	Route string `json:"route"`
	Name  string `json:"name"`
}

// SetupProjectsParam is the query parameter that asks a Home's Map to open
// its projects sheet once (the outer map's deep link uses the same one);
// SetupBesideParam names the folder workspace whose tile the sheet opens
// beside, when the map shows it.
const (
	SetupProjectsParam = "setup_projects"
	SetupBesideParam   = "setup_beside"
)

// landingOf is the Home landing for a done run whose plan ran the Home step.
func landingOf(rec *Record, plan Plan) *Landing {
	if rec.State != StateSetUp || rec.Setup == nil || rec.Setup.Status != personalassistant.FolderSetupDone ||
		rec.Setup.Receipt == nil || rec.Setup.Receipt.Home == nil {
		return nil
	}
	home := rec.Setup.Receipt.Home
	if !strings.HasPrefix(home.Route, "/workspaces/") || strings.ContainsAny(home.Route, "?#") {
		return nil
	}
	ranHome := false
	for _, s := range plan.Steps {
		if s.Chosen && s.Kind == folderlook.StepHome {
			ranHome = true
		}
	}
	if !ranHome {
		return nil
	}
	name := strings.TrimSpace(home.Name)
	if name == "" {
		name = "your Base"
	}
	query := url.Values{"mode": {"map"}, SetupProjectsParam: {"1"}}
	if rootID := rec.Setup.Receipt.LibraryRootID; rootID != "" {
		query.Set("setup_root", rootID)
	}
	if rec.WorkspaceID != "" {
		query.Set(SetupBesideParam, rec.WorkspaceID)
	}
	return &Landing{Route: home.Route + "?" + query.Encode(), Name: name}
}

// NextTicketView is the receipt's line for the agent's first ticket.
type NextTicketView struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Started bool   `json:"started"`
}

// ActionStartNext starts the agent's first ticket from the receipt.
const ActionStartNext = "start_next"

// PlanView is the one-consent plan card's content.
type PlanView struct {
	RuleChoices []RuleChoice                       `json:"rule_choices,omitempty"`
	Branches    []HomeBranch                       `json:"branches,omitempty"`
	Stage       foldermap.Stage                    `json:"stage"`
	Lines       []personalassistant.FolderPlanLine `json:"lines"`
	Digest      string                             `json:"digest"`
	Runnable    bool                               `json:"runnable"`
	// Unavailable explains why a plan cannot run yet.
	Unavailable string `json:"unavailable,omitempty"`
	// Selected are the handles of the steps this plan includes.
	Selected []string `json:"selected,omitempty"`
	// Source says who chose the steps: "agent" or "default" (Ori's own plan).
	Source string `json:"source"`
	// Words is the agent's plan in its own words, each handle read as its
	// step's name; WordsRaw keeps the handles, for the card's chips.
	Words    string `json:"words,omitempty"`
	WordsRaw string `json:"words_raw,omitempty"`
	// Steps is every step Ori offered, each marked chosen when in the plan.
	Steps []folderlook.Step `json:"steps"`
	// Excluded explains a named step set aside because another named step
	// cannot run with it; DefaultReason says why Ori's own plan is shown.
	Excluded      string `json:"excluded,omitempty"`
	DefaultReason string `json:"default_reason,omitempty"`
	// ReorderNote is the muted line under the agent's words when Ori runs a
	// tools step ahead of where the agent named it.
	ReorderNote string `json:"reorder_note,omitempty"`
	// Installs are the plugins the ticked steps download and install, in run
	// order: the card's install block and whether its button names installation.
	Installs []InstallEntry `json:"installs"`
	// Hires are the agents the ticked steps hire, each by the name it will be
	// hired under, with what it does and the model it will run on: the card's
	// hires block. HiresNote stands in its place when the host cannot tell who
	// the Home will hire (HiresUnnamed); never both.
	Hires      []HireEntry `json:"hires"`
	HiresNote  string      `json:"hires_note,omitempty"`
	HireModels []HireModel `json:"hire_models,omitempty"`
	// Assurance is the card's promise without a recount of the visible blocks.
	// Historical run lines retain their full report/receipt wording.
	Assurance string `json:"assurance,omitempty"`
	// Alternatives are the other ways to set this folder up: each step that
	// cannot run together with a chosen one, kept out of the main list and
	// offered under "Other ways to set this up".
	Alternatives []Alternative `json:"alternatives"`
	// Handoff is what a linked folder's main button does instead of Set it up
	// ("become": the folder becomes the workspace's work folder; "place":
	// Create its own workspace…; "filing": Review station build).
	Handoff string `json:"handoff,omitempty"`
	// PlaceReason is the host's one line under the agent's sentence for a
	// linked folder of many projects, shown whether or not the agent's plan is
	// kept (linked-folder-becomes-place PRD 31).
	PlaceReason string `json:"place_reason,omitempty"`
	// Picture draws the place: the folder and its projects, and where they go.
	Picture *PlacePicture `json:"picture,omitempty"`
	// Shelf draws what a chosen Home step makes: the Home, the folder on its
	// shelf and how many projects it lists. Nil when no Home step is chosen.
	Shelf *ShelfPicture `json:"shelf,omitempty"`
	// Become is what the become step changes, while it is offered: the
	// workspace the button names and the rename tick under the step.
	Become *BecomeOffer `json:"become,omitempty"`
	// After is the plan Set it up runs once the linked folder is the
	// workspace's work folder, on a plan whose handoff is "become": the card
	// shows both as one plan and one press does both. Its digest is the one the
	// press confirms. Nil when the host could not work it out; the card then
	// offers the become press alone.
	After *PlanView `json:"after,omitempty"`
}

func planViewOf(plan Plan) *PlanView {
	steps := plan.Steps
	if steps == nil {
		steps = []folderlook.Step{}
	}
	installs := plan.Installs
	if installs == nil {
		installs = []InstallEntry{}
	}
	hires := plan.Hires
	if hires == nil {
		hires = []HireEntry{}
	}
	alternatives := plan.Alternatives
	if alternatives == nil {
		alternatives = []Alternative{}
	}
	return &PlanView{RuleChoices: plan.RuleChoices, Branches: plan.Branches, Stage: plan.Stage, Lines: plan.Lines, Digest: plan.Digest, Runnable: plan.Runnable,
		Unavailable: plan.Unavailable, Selected: plan.Selected, Source: plan.Source, Words: plan.Words,
		WordsRaw: plan.WordsRaw, Steps: steps, Excluded: plan.Excluded, DefaultReason: plan.DefaultReason,
		ReorderNote: plan.ReorderNote, Installs: installs, Hires: hires, HiresNote: plan.HiresNote, Assurance: plan.Assurance,
		Alternatives: alternatives, HireModels: plan.HireModels, Handoff: plan.Handoff, PlaceReason: plan.PlaceReason, Picture: plan.Picture, Become: plan.Become, Shelf: plan.Shelf}
}

func (s *Service) viewOf(ctx context.Context, rec *Record) View {
	rec = s.effectiveRecord(rec)
	if rec.Linked() {
		return s.linkedViewOf(ctx, rec)
	}
	v := View{
		HomeFirst:   s.musicHomeFirst(rec),
		WorkspaceID: rec.WorkspaceID, OriginHomeID: rec.OriginHomeID, WorkspaceName: rec.WorkspaceName, FolderName: rec.FolderName,
		AgentName: rec.AgentName, TicketID: rec.TicketID, Brief: rec.Brief, State: rec.State,
		Progress: rec.Progress, Setup: rec.Setup, Failure: failureSentence(rec.Failure), UpdatedAt: rec.UpdatedAt,
	}
	if s.deps.Workspaces != nil {
		v.Route = s.deps.Workspaces.Route(rec.WorkspaceID)
	}
	v.Chat = s.chatRef(ctx, rec.WorkspaceID)
	switch rec.State {
	case StateLooking:
		v.Receipt = "Looking around…"
		v.ProgressLine = ProgressLine(rec.Progress)
		return v
	case StateFailed:
		v.Look = lookOffer(rec)
		v.Actions = []string{ActionLookFurther}
		return v
	}
	if rec.Map == nil {
		return v
	}
	v.LookedAt = lookedAt(rec)
	v.FactsLine = foldermap.FactsLine(rec.Facts)
	v.Stage = rec.Stage
	v.StageLine = folderlook.DefaultLine(rec.steps(rec.Facts, rec.Candidates))
	v.ProjectHolders = projectHoldersView(rec)
	v.RootPolicy = rec.RootPolicy
	if strings.HasPrefix(rec.AssignedLink, GuidedDocumentsLinkPrefix) {
		// During setup review access is deliberately inactive. That is not
		// evidence of a broken binding. A partial walk is already known.
		if rec.State != StateSettingUp {
			v.FilingReviewHint = s.looseDocumentHint(rec)
		} else if !completeStationMap(rec.Map) {
			v.FilingReviewHint = "partial"
		}
		v.OrganizationReview = v.FilingReviewHint == "eligible" || v.FilingReviewHint == "history"
	} else if rec.RootPolicy == folderlook.RootDocuments || completed(rec) {
		_, err := s.organizationAccess(rec.OwnerUserID, rec)
		v.OrganizationReview = err == nil
	}
	s.stationOffer(rec, &v)
	v.StationHire = rec.AssignedLink == "" && rec.LooseDocuments != nil && rec.LooseDocuments.StationBinding != ""
	v.PolicyNote = folderlook.PolicyLine(rec.RootPolicy)
	v.ExploreFolder = rec.RootPolicy.IsCatchAll() && rec.RootPolicy != folderlook.RootDownloads
	if rec.RootPolicy == folderlook.RootDocuments {
		v.StageLine = "Documents stays a folder with its agent."
	}
	v.Candidates = rec.Candidates
	v.NextFolders = nextFolders(rec.Facts)
	v.LargeFolders = largeFolders(rec.Facts)
	v.ModelSentence = modelSentence(rec)
	if v.LookedIn = lookedIn(rec); v.LookedIn != "" {
		// The look was another workspace's lead's: no sentence here says this
		// lead looked, or could not (linked-folder-becomes-place PRD 28).
		v.ModelSentence = ""
	}
	sectionsInto(&v, rec)
	if rec.DesktopLook != nil {
		v.WhatItIs, v.FactsLine, v.ModelSentence = rec.DesktopLook.Observation, desktopNext, ""
		v.NextFolders, v.ExploreFolder = nil, false
	}
	if rec.DocumentsLook != nil {
		summary := rec.documentsSummary()
		v.DocumentsFirstLook = true
		v.WhatItIs = summary.Observation
		v.ModelSentence = ""
		// The setup card shares the saved look. Reflect explicit one-level
		// listings here without telling the generic planner it walked them.
		var pending []string
		for _, name := range summary.Folders {
			if _, listed := summary.Listed[name]; !listed {
				pending = append(pending, name)
			}
		}
		v.NextFolders = folderNames(pending)
		v.FactsLine = fmt.Sprintf("%d %s not listed inside. The first look read no file contents.", len(pending), plural(len(pending), "folder", "folders"))
		if summary.Partial {
			v.FactsLine = "Partial listing. " + v.FactsLine
		}
	}
	if rec.RootPolicy == folderlook.RootOrdinary && (rec.Turn == nil || rec.Turn.Status != TurnFinished) {
		v.ToolsSentence = "Search for more tools needs a model"
	}
	// Once a run exists the plan shown is the one it was confirmed on, not
	// the agent's recommendation (a stopped run carries on with it).
	var selected []string
	if rec.Setup != nil && len(rec.Setup.Selected) > 0 {
		selected = rec.Setup.Selected
	}
	plan := BuildPlan(*rec, selected)
	if completed(rec) {
		v.FilingRecommendationDone = filingAdviceOnly(rec.Setup.Lines)
		// A completed card is a receipt, not a newly generated offer catalog.
		// Retain the confirmed lines and omit alternatives it never ran.
		asReceipt(rec, &plan)
		v.Stage = rec.Setup.Stage
		v.StageLine = "Set up as confirmed. Nothing in the source folder was moved."
	}
	if completed(rec) && s.deps.FilingPermission != nil {
		for _, line := range rec.Setup.Lines {
			if line.Kind == FolderPlanCapability && line.Step == "file-curator" {
				allowed, err := s.deps.FilingPermission(rec.WorkspaceID)
				v.FilingPermissionRequired = err == nil && !allowed
				break
			}
		}
	}
	v.Plan = planViewOf(plan)
	if setUpAllowed(rec) {
		// Said on the report before the press, as the press would refuse it.
		v.TicketOpen = s.ticketOpen(rec.WorkspaceID, plan)
	}
	v.Landing = landingOf(rec, plan)
	v.SongsOffer = s.songsOffer(ctx, rec)
	v.Learning = learningViewWith(rec, s.songsReaders())
	if s.goalOffered(ctx, rec) {
		goal, basis := offeredGoal(rec)
		v.GoalOffer = &GoalOfferView{Goal: goal, MaxRunes: personalassistant.BriefMaxRunes, Basis: basis}
	}
	v.Premise = premiseView(rec, plan)
	if v.Chat != nil {
		// While the question is asked the drawer shows the lead-in and the card,
		// not the stored text that says the question again. Once the owner has
		// answered it, that stored text (its question, its two answers, "answer it
		// in the card below") describes a card that no longer has buttons, so the
		// drawer shows what the look found instead. A later look's report is
		// posted after the answer and is drawn as stored.
		v.Chat.Lead = ReportLead(v)
		if v.Chat.Lead == "" && answeredQuestionMessage(rec, v.Chat) {
			v.Chat.Lead = ReportOpening(v)
		}
	}
	withdrawn := premiseWithdrawn(rec)
	if withdrawn {
		// "Something else": nothing is recommended until a look with the
		// owner's own words (FR6); the report stays on the record.
		v.Plan = nil
	}
	switch rec.State {
	case StateReported:
		v.Actions = []string{ActionSetUp, ActionKeep}
		if withdrawn {
			v.Actions = []string{ActionKeep}
		}
	case StateKept:
		v.Actions = []string{ActionSetUp}
		if withdrawn {
			v.Actions = nil
		}
	case StateSetUp:
		v.Actions = nil
		if rec.Setup != nil && rec.Setup.Status == personalassistant.FolderSetupStopped {
			v.Actions = []string{ActionSetUp}
		}
		if rec.NextTicketID != "" && rec.Sections != nil {
			v.NextTicket = &NextTicketView{ID: rec.NextTicketID, Title: rec.Sections.Next, Started: rec.NextStarted}
			if !rec.NextStarted {
				v.Actions = append([]string{ActionStartNext}, v.Actions...)
			}
		}
	}
	if rec.DocumentsLook == nil && rec.DesktopLook == nil {
		offerLook(&v, rec)
	}
	return v
}

// offerLook adds the look a finished report offers to its view: the offer and,
// with it, ActionLookFurther, last among the actions as before. A report in
// none of the cases offers no look, so the action goes too.
func offerLook(v *View, rec *Record) {
	switch rec.State {
	case StateReported, StateKept, StateSetUp:
	default:
		return
	}
	if v.Look = lookOffer(rec); v.Look != nil {
		v.Actions = append(v.Actions, ActionLookFurther)
	}
}

// lookedAt is when Ori last walked the folder for a finished report: the
// walk's own stamp on its map, which every look renews and which a report
// carried over keeps. Not the record's UpdatedAt (Keep, an answer or an edit
// moves it) nor the turn's finish (a restart sets it). Zero when unknown.
func lookedAt(rec *Record) time.Time {
	if rec.Map == nil {
		return time.Time{}
	}
	switch rec.State {
	case StateReported, StateKept, StateSetUp:
		return rec.Map.Updated
	}
	return time.Time{}
}

// leftOutSections are the agent's parts the report shows, in order.
var leftOutSections = []string{folderlook.SectionWhatItIs, folderlook.SectionGoal, folderlook.SectionTicket}

// sectionsInto copies the agent's surviving words into the view, and puts
// one muted sentence in place of a part it left out or the host dropped.
func sectionsInto(v *View, rec *Record) {
	finished := rec.Turn != nil && rec.Turn.Status == TurnFinished
	agent := rec.AgentName
	if agent == "" {
		agent = "The agent"
	}
	if s := rec.Sections; s != nil {
		v.WhatItIs, v.SuggestedGoal, v.Question = s.WhatItIs, s.Goal, s.Question
		v.FirstTicket, v.FirstTicketWhy = s.Ticket, s.TicketWhy
		if s.Question != "" {
			v.AskFolders = rec.AskFolders
		}
	}
	if !finished {
		return
	}
	present := map[string]bool{
		folderlook.SectionWhatItIs: v.WhatItIs != "",
		folderlook.SectionGoal:     v.SuggestedGoal != "",
		folderlook.SectionTicket:   v.FirstTicket != "",
	}
	sentence := agent + " left this part out."
	switch rec.Turn.Reason {
	case folderlook.ReasonTimeLimit:
		sentence = agent + " ran out of time before this part."
	case folderlook.ReasonStepLimit, folderlook.ReasonTokenLimit:
		sentence = agent + " reached its limit for one look before this part."
	}
	for _, section := range leftOutSections {
		if present[section] {
			continue
		}
		if v.LeftOut == nil {
			v.LeftOut = map[string]string{}
		}
		v.LeftOut[section] = sentence
	}
}

// ProgressLine is the tile's and Needs you's line while the walk runs
// (PRD FR17): "Looking around · 240 entries · 3 folders left".
func ProgressLine(p Progress) string {
	if p.Entries == 0 {
		return "Looking around…"
	}
	line := fmt.Sprintf("Looking around · %d %s", p.Entries, plural(p.Entries, "entry", "entries"))
	if p.FoldersLeft > 0 {
		line += fmt.Sprintf(" · %d %s left", p.FoldersLeft, plural(p.FoldersLeft, "folder", "folders"))
	}
	return line
}

func modelSentence(rec *Record) string {
	if rec.Turn == nil || rec.Turn.Status == TurnFinished {
		return ""
	}
	agent := rec.AgentName
	if agent == "" {
		agent = "The agent"
	}
	// The host's cause sentence names the provider and model (PRD FR22). It
	// names the button the card shows for this report, and none when it shows
	// none (look-further-with-a-job).
	if cause := rec.Turn.Cause; cause != "" && rec.Turn.Reason != SkipInterrupted {
		sentence := agent + " could not look itself: " + cause
		if label := lookLabel(rec); rec.Turn.CauseFixable && label != "" {
			// "Fix it, then ask <Lead> to look."
			sentence += " Fix it, then " + lowerFirst(label) + "."
		}
		return sentence + " This is what Ori found."
	}
	switch rec.Turn.Reason {
	case SkipNoModel:
		return "No model is set up, so " + agent + " could not look itself. This is what Ori found."
	case SkipProviderUnavailable:
		return agent + "'s model was unavailable, so it could not look itself. This is what Ori found."
	case SkipInterrupted:
		return agent + " was interrupted before it could look itself. This is what Ori found."
	}
	return agent + " could not look itself. This is what Ori found."
}

// StageLine says what Set it up would do by default, in the host's words
// (PRD FR24): the catalog's default steps, or why there is nothing.
func StageLine(folderName string, f foldermap.Facts, candidates []folderlook.Candidate) string {
	steps := folderlook.Steps(folderName, f, candidates)
	if len(steps) == 0 && f.Recognized() {
		return "Nothing to set up for this project yet."
	}
	return folderlook.DefaultLine(steps)
}

// Who chose a plan's steps.
const (
	PlanByAgent = "agent"
	PlanByOri   = "default"
)

// Plan is a Set it up plan: the steps in effect, in order, and the host's
// lines for them.
type Plan struct {
	RuleChoices  []RuleChoice
	RuleIDs      []string
	RuleRevision string
	// RememberText is the Memory entry a linked folder's ticked Remember step
	// saves when Set it up runs (hire-starts-look); "" when it is not in the
	// plan.
	RememberText  string
	Branches      []HomeBranch
	BranchLook    string
	branchStale   bool
	Stage         foldermap.Stage
	PolicyBinding string
	Lines         []personalassistant.FolderPlanLine
	Candidates    []folderlook.Candidate
	// Selected are the handles of the steps in the plan, sorted.
	Selected []string
	Digest   string
	Runnable bool
	// Unavailable is why the plan cannot run yet.
	Unavailable string
	// Source is PlanByAgent when the agent's plan named the steps, else
	// PlanByOri (its default: the stage's required steps and ranked add-ons).
	Source string
	// Words is the agent's plan in its own words, each handle read as its
	// step's name; WordsRaw keeps the handles.
	Words    string
	WordsRaw string
	// Steps is the catalog Ori offered, each marked Chosen when in the plan.
	Steps []folderlook.Step
	// Excluded explains a named step set aside because another named step
	// cannot run with it; DefaultReason says why Ori's own plan is shown.
	Excluded      string
	DefaultReason string
	// ReorderNote is set when Ori moved a tools step ahead of where the
	// agent's plan named it.
	ReorderNote string
	// Installs are the plugins the plan downloads and installs, in run order.
	Installs []InstallEntry
	// Hires are the agents the plan hires, in run order; HiresNote says that
	// the host cannot name them yet. See PlanView.
	Hires     []HireEntry
	HiresNote string
	Assurance string
	// Picker inventory is presentation metadata, not execution authority.
	HireModels []HireModel
	// Alternatives are the steps set aside because a chosen step excludes
	// them; see PlanView. They are not part of the digest: choosing one is a
	// new selection, and a new selection is a new plan.
	Alternatives []Alternative
	// Handoff names what a linked folder's main button does instead of Set
	// it up: HandoffBecome (the become press), HandoffPlace (the hire card) or
	// HandoffFiling (Filing's review).
	Handoff string
	// PlaceReason, Picture and Become: see PlanView. None is part of the
	// digest; a become press checks the workspace again itself.
	PlaceReason string
	Picture     *PlacePicture
	Become      *BecomeOffer
	// Shelf: see PlanView. Not part of the digest: it draws what the chosen
	// Home step's own lines already say.
	Shelf *ShelfPicture
}

// Alternative is a step offered instead of the one the plan has chosen, for
// the card's "Other ways to set this up". The host writes the trade-off.
type Alternative struct {
	// Step is the step's handle: choosing it re-plans with it in place of the
	// step it excludes.
	Step string `json:"step"`
	// Title is what the step does; Tradeoff what taking it gives up.
	Title    string `json:"title"`
	Tradeoff string `json:"tradeoff"`
}

// alternativesOf lists every step that excludes a step the plan chose and is
// not itself chosen, in the catalog's order. A step with nothing chosen
// against it is not an alternative: it stays among the optional steps.
func alternativesOf(steps []folderlook.Step, chosen map[string]bool) []Alternative {
	var out []Alternative
	for _, step := range steps {
		if step.Chosen || step.Excludes == "" {
			continue
		}
		if !chosen[step.Excludes] && !slices.ContainsFunc(step.ExcludesAlso, func(h string) bool { return chosen[h] }) {
			continue
		}
		tradeoff := step.Tradeoff
		if tradeoff == "" {
			tradeoff = step.Why
		}
		out = append(out, Alternative{Step: step.Handle, Title: step.Title, Tradeoff: tradeoff})
	}
	return out
}

// What the hires block says when it has nothing to name.
const (
	// NoModelYet is a hire's model when no system model can run: the run then
	// stops and asks for one, so the card says so before it does.
	NoModelYet = "No model yet"
	// HiresUnnamed stands in for the hires block when the host cannot learn
	// the Home's roles (the release cannot be read): the run names each agent
	// as it hires it. It is the fallback, never the normal case.
	HiresUnnamed = "Hires the Base's agents; each is named as it is hired"
)

// HireEntry is one agent a plan hires, for the card's hires block. The host
// builds it from the same names the run will use; the card only draws it.
type HireEntry struct {
	// Step is the handle of the step that hires it.
	Step string `json:"step"`
	// Name is the name it will be hired under; Job one line on what it does,
	// empty when the provider gave none; Model the model it will run on, or
	// NoModelYet.
	Name  string `json:"name"`
	Job   string `json:"job,omitempty"`
	Model string `json:"model"`
	// Key/RoleID identify the host-owned role independently of an edited name.
	Key       string `json:"key,omitempty"`
	RoleID    string `json:"role_id,omitempty"`
	Assistant bool   `json:"assistant,omitempty"`
	Provider  string `json:"provider,omitempty"`
	ModelID   string `json:"model_id,omitempty"`
	// Character is the suggested or confirmed working character; empty means
	// generated. Presentation only: never part of the plan digest.
	Character string `json:"character,omitempty"`
	// Note says what happens to the owner's own agent when one already holds
	// the role's name: the run never adopts it, it hires a new one.
	Note string `json:"note,omitempty"`
}

// homeHires are the agents the Home step hires, from the facts the look
// recorded: one entry per missing role, named as the run names it. When the
// roles are not known and the step creates the Home, it says so instead.
func homeHires(rec Record, home folderlook.Candidate, step string) ([]HireEntry, string) {
	facts := home.Home
	if facts != nil && facts.RolesKnown {
		model := strings.TrimSpace(rec.HomeHireModel)
		if model == "" {
			model = NoModelYet
		}
		var out []HireEntry
		for i, name := range facts.MissingRoles {
			entry := HireEntry{Step: step, Name: name, Model: model}
			if i < len(facts.Hires) {
				entry.RoleID = facts.Hires[i].RoleID
				entry.Key = hireKey(step, entry.RoleID, false)
				entry.Job = facts.Hires[i].Job
				if taken := facts.Hires[i].Taken; taken != "" {
					entry.Note = "Your existing " + taken + " stays as it is."
				}
			}
			out = append(out, entry)
		}
		// The shared assistant is one more row of the same list (FR1, FR6).
		if a := facts.Assistant; assistantHires(facts) == 1 {
			entry := HireEntry{Step: step, Name: a.Name, Job: a.Job, Model: model, Note: AssistantJoins,
				RoleID: a.RoleID, Key: hireKey(step, a.RoleID, true), Assistant: true}
			if a.Taken != "" {
				entry.Note += " Your existing " + a.Taken + " stays as it is."
			}
			out = append(out, entry)
		}
		return out, ""
	}
	if hiresAgents(home) {
		return nil, HiresUnnamed
	}
	return nil, ""
}

// InstallEntry is one plugin a plan downloads and installs, for the card's
// install block (PRD FR13–FR15). The host builds it; the card never parses
// line text for it.
type InstallEntry struct {
	// Step is the handle of the step that installs it; Line is the kind of
	// that step's plan line the run marks while it installs, so the block
	// can follow the run (the step has one line of that kind).
	Step string `json:"step"`
	Line string `json:"line"`
	// Name is the plugin's display name; Version the release it would put
	// in place, empty when the host does not know it before the download.
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	// Publisher, SourceLabel and SourceURL name a reviewed release.
	Publisher   string `json:"publisher,omitempty"`
	SourceLabel string `json:"source_label,omitempty"`
	SourceURL   string `json:"source_url,omitempty"`
	// Search marks an add-on found by search; Marketplace is where.
	Search      bool   `json:"search,omitempty"`
	Marketplace string `json:"marketplace,omitempty"`
	// Why is what it gives the owner; AppSentence where the application
	// and its tools stand, for an integration.
	Why         string `json:"why,omitempty"`
	AppSentence string `json:"app_sentence,omitempty"`
}

// installEntryOf is the install block's row for a candidate that installs a
// plugin, under the step that runs it.
func installEntryOf(step string, c folderlook.Candidate) InstallEntry {
	e := InstallEntry{Step: step, Name: c.Name, Why: c.Why}
	if c.Release != nil {
		e.Version, e.Publisher, e.SourceLabel, e.SourceURL = c.Release.Version, c.Release.Publisher, c.Release.SourceLabel, c.Release.SourceURL
	}
	switch c.Kind {
	case folderlook.KindIntegration:
		e.Line = personalassistant.FolderPlanIntegration
		e.AppSentence = folderlook.AppToolsSentence(c)
	case folderlook.KindHomeProvider:
		e.Line = personalassistant.FolderPlanProvider
		if c.Home != nil && c.Home.ProviderName != "" {
			e.Name = c.Home.ProviderName
		}
		if e.Version == "" && c.Home != nil {
			e.Version = c.Home.ProviderVersion
		}
		e.Why = "Provides your " + homeName(c) + "."
	default:
		e.Line = FolderPlanAddOn
		e.Search = c.Source == folderlook.SourceSearch
		e.Marketplace = c.Marketplace
	}
	return e
}

// ReorderNote is the muted line under the agent's words when Ori runs the
// tools ahead of the order the agent named them in.
const ReorderNote = "Ori runs the tools first, so the Base can list what they can open."

// BuildPlan lists every consequence of Set it up. The steps come from the
// agent's plan (the handles it named, in its order), else from Ori's default
// (the stage's required steps and the add-ons the agent ranked). selected,
// when not nil, is the owner's own choice among the offered steps, by handle
// (a candidate id is accepted too), and replaces both.
func BuildPlan(rec Record, selected []string) Plan {
	plan := Plan{Stage: rec.Stage, Source: PlanByOri, PolicyBinding: rec.PolicyBinding}
	if rec.Linked() {
		plan.Stage = linkedStage(rec.Stage)
	}
	steps := rec.steps(rec.Facts, rec.Candidates)
	if len(rec.RuleChoices) > 0 {
		steps = append(steps, rec.ruleStep())
		plan.RuleChoices = rec.RuleChoices
	}
	// A linked folder's report offers to remember what the folder is, when
	// the look left a sentence that passes the checks (hire-starts-look).
	remember := rec.rememberText()
	if remember != "" {
		steps = append(steps, rec.rememberStep(remember))
	}
	byHandle := make(map[string]int, len(steps))
	handleOf := make(map[string]string, len(steps))
	for i, s := range steps {
		byHandle[s.Handle] = i
		handleOf[s.Handle] = s.Handle
		if s.CandidateID != "" {
			handleOf[s.CandidateID] = s.Handle
		}
	}
	var agentOrder []string
	placeByDefault := false
	if rec.Sections != nil && rec.RootPolicy == folderlook.RootOrdinary {
		for _, h := range rec.Sections.PlanSteps {
			if _, ok := byHandle[h]; ok {
				agentOrder = append(agentOrder, h)
			}
		}
		plan.WordsRaw = rec.Sections.Plan
		plan.Words = folderlook.PlanWords(rec.Sections.Plan, steps)
		if rec.Linked() && !linkedAgentPlanKept(steps, agentOrder) {
			// A linked folder of many projects gets a place of its own ticked
			// by default (PRD 25); an agent's plan for the other way stays an
			// alternative, and its words, which describe that plan, are not
			// shown over the place.
			agentOrder, plan.WordsRaw, plan.Words = nil, "", ""
			placeByDefault = true
		}
	}
	var defaultOrder []string
	for _, s := range steps {
		if s.Default {
			defaultOrder = append(defaultOrder, s.Handle)
		}
	}
	base := defaultOrder
	if len(agentOrder) > 0 {
		base, plan.Source = agentOrder, PlanByAgent
		if len(rec.RuleChoices) > 0 {
			base = append(base, StepRules)
		}
		// The agent's plan names only steps from the catalog it was shown;
		// remembering is Ori's own and ticked either way.
		if remember != "" {
			base = append(base, StepRemember)
		}
	} else {
		plan.DefaultReason = defaultReason(rec)
		if len(steps) == 1 && steps[0].Kind == StepRules {
			// The optional rule drafts arrive after the model sees the step
			// catalog. Its plan can truthfully have said there were no steps.
			plan.Words, plan.WordsRaw = "", ""
			plan.DefaultReason = "Choose the suggested rules you want agents to follow in this workspace."
		}
		if placeByDefault {
			// The place reason below says why; the agent's plan for another way
			// waits under Other ways.
			plan.DefaultReason = ""
		}
		if rec.CarriedOver {
			// The first look's report, carried over: nobody waits for a model
			// unless they ask (linked-folder-becomes-place PRD 17, 29). The
			// sentence names the button the card shows, or none.
			plan.DefaultReason = "This is Ori's default plan."
			if offer := lookOffer(&rec); offer != nil && offer.Case == LookAskLead {
				plan.DefaultReason += " " + offer.Label + ", and it makes its own."
			}
		}
	}
	order := base
	if selected == nil && premiseDeclined(&rec) {
		// The owner said the folder is something else: their answer outranks
		// the agent's and Ori's recommendation. The Home step and every step
		// that installs a plugin stay offered, unticked, until they tick one
		// (confirm-and-visible-installs FR7).
		candidates := make(map[string]folderlook.Candidate, len(rec.Candidates))
		for _, c := range rec.Candidates {
			candidates[c.ID] = c
		}
		var kept []string
		for _, h := range order {
			step := steps[byHandle[h]]
			if step.Kind == folderlook.StepHome || installsPlugin(candidates[step.CandidateID]) {
				continue
			}
			kept = append(kept, h)
		}
		order = kept
	}
	if selected != nil {
		ticked := make(map[string]bool, len(selected))
		for _, id := range selected {
			if h, ok := handleOf[strings.TrimSpace(id)]; ok {
				ticked[h] = true
			}
		}
		order = nil
		for _, h := range base {
			if ticked[h] {
				order = append(order, h)
				delete(ticked, h)
			}
		}
		for _, s := range steps {
			if ticked[s.Handle] {
				order = append(order, s.Handle)
			}
		}
	}
	order, plan.Excluded = applyExcludes(order, steps, byHandle)
	if rec.Linked() {
		// A place of its own excludes every other step (link-folder-look).
		order = linkedOrder(order)
	}
	asNamed := order
	order = toolsBeforeHome(order, steps, byHandle)
	// The agent's words are never rewritten; when the host moved a tools step
	// ahead of where the agent named it, the card says why (PRD FR26).
	if plan.Source == PlanByAgent && strings.Join(asNamed, ",") != strings.Join(order, ",") {
		plan.ReorderNote = ReorderNote
	}
	chosen := make(map[string]bool, len(order))
	for _, h := range order {
		chosen[h] = true
	}
	plan.Steps = make([]folderlook.Step, len(steps))
	for i, s := range steps {
		s.Chosen = chosen[s.Handle]
		plan.Steps[i] = s
	}
	plan.Alternatives = alternativesOf(plan.Steps, chosen)
	candidates := make(map[string]folderlook.Candidate, len(rec.Candidates))
	for _, c := range rec.Candidates {
		candidates[c.ID] = c
	}
	chosenCandidates := make(map[string]bool, len(order))
	for _, h := range order {
		if id := steps[byHandle[h]].CandidateID; id != "" {
			chosenCandidates[id] = true
		}
	}
	stage := foldermap.Stage("")
	type bound struct {
		handle string
		start  int
	}
	var bounds []bound
	for _, h := range order {
		step := steps[byHandle[h]]
		plan.Selected = append(plan.Selected, h)
		bounds = append(bounds, bound{handle: h, start: len(plan.Lines)})
		if step.Kind == StepRules {
			plan.bindRules(rec, selected)
			continue
		}
		if step.Kind == StepRemember {
			// The plan line says what is saved, and the sentence under it.
			plan.RememberText = remember
			line := "Save what " + rec.FolderName + " is in Memory"
			plan.Lines = append(plan.Lines, personalassistant.FolderPlanLine{Kind: StepRemember, Name: line, Outcome: line, Detail: remember})
			continue
		}
		if step.Kind == folderlook.StepGroup {
			stage = foldermap.StageGroup
			plan.Lines = append(plan.Lines, groupLines(rec)...)
			continue
		}
		if step.Kind == StepPlace && rec.Linked() {
			plan.Lines = append(plan.Lines, placeLine(rec))
			continue
		}
		if step.Kind == StepBecome && rec.Linked() {
			plan.Lines = append(plan.Lines, becomePlanLine(rec))
			continue
		}
		c, ok := candidates[step.CandidateID]
		if !ok {
			continue
		}
		if step.Kind == folderlook.StepHome && stage != foldermap.StageGroup {
			stage = foldermap.StageHome
		} else if stage == "" {
			stage = foldermap.StageTools
		}
		plan.Candidates = append(plan.Candidates, c)
		if installsPlugin(c) {
			plan.Installs = append(plan.Installs, installEntryOf(h, c))
		}
		switch c.Kind {
		case folderlook.KindIntegration:
			if folderlook.IntegrationInstalls(c) {
				// A detail: the install block lists the plugin once.
				plan.Lines = append(plan.Lines, personalassistant.FolderPlanLine{
					Kind: personalassistant.FolderPlanIntegration, Name: "Installs " + c.Name, Detail: folderlook.AppToolsSentence(c),
				})
			}
			connects := "Connects " + c.Name + " to " + rec.WorkspaceName
			plan.Lines = append(plan.Lines, personalassistant.FolderPlanLine{
				Kind: personalassistant.FolderPlanWorkspace, Name: connects, Outcome: connects,
				Detail: rec.AgentName + " can use them in this workspace.",
			})
		case folderlook.KindHomeProvider:
			listing := rec
			plan.Shelf = shelfPicture(rec, c)
			if c.HomeProviderKey == "music_project_management" && rec.RootPolicy == folderlook.RootOrdinary {
				listing.Facts = bindHomeBranches(rec, &plan, selected)
			}
			lines := homeLines(listing, c)
			// The Home's songs get their team from the app plugin: without it the
			// Home cannot name, hire or open with its shared assistant. When the
			// plan does not run the tools step, the Home step installs it, after
			// its own provider, under the same press (FR12).
			if tools, ok := homeTools(c, candidates, chosenCandidates); ok {
				plan.Installs = append(plan.Installs, installEntryOf(h, tools))
				plan.Installs[len(plan.Installs)-1].Line = FolderPlanHomeTools
				at := 0
				if len(lines) > 0 && lines[0].Kind == personalassistant.FolderPlanProvider {
					at = 1
				}
				install := personalassistant.FolderPlanLine{Kind: FolderPlanHomeTools, Name: "Installs " + tools.Name,
					Detail: "Your " + homeName(c) + "'s songs get their assistant from it. " + folderlook.AppToolsSentence(tools)}
				lines = append(lines[:at], append([]personalassistant.FolderPlanLine{install}, lines[at:]...)...)
			}
			plan.Lines = append(plan.Lines, lines...)
			hires, note := homeHires(rec, c, h)
			plan.Hires = append(plan.Hires, hires...)
			if note != "" {
				plan.HiresNote = note
			}
		case folderlook.KindFileCurator:
			advice := rec.AgentName + " recommends a Filing station"
			plan.Lines = append(plan.Lines, personalassistant.FolderPlanLine{Kind: FolderPlanFilingAdvice, Name: advice, Outcome: advice, Detail: "Hiring does not add Filing, grant access or scan the folder. Review Build a Filing station on the workspace Map."})
		case folderlook.KindSkill, folderlook.KindMCP, folderlook.KindPlugin:
			line := addOnLine(c, rec.WorkspaceName)
			// A plugin the install block lists is not repeated in the outcome.
			if !installsPlugin(c) {
				line.Outcome = line.Name
			}
			plan.Lines = append(plan.Lines, line)
		}
	}
	// Each line carries the step it came from, so the card can show the steps
	// with their actions under them.
	for i, b := range bounds {
		end := len(plan.Lines)
		if i+1 < len(bounds) {
			end = bounds[i+1].start
		}
		for j := b.start; j < end; j++ {
			plan.Lines[j].Step = b.handle
		}
	}
	if stage != "" {
		plan.Stage = stage
	} else if len(plan.RuleIDs) > 0 || plan.RememberText != "" {
		// A rules-only (or Memory-only) selection never authorizes the stage
		// inferred from files.
		plan.Stage = foldermap.StageFolder
	}
	plan.Runnable = len(plan.Lines) > 0
	if !plan.Runnable {
		switch {
		case len(steps) == 0:
			plan.Unavailable = "Ori found nothing it knows how to set up here."
		case selected != nil:
			plan.Unavailable = "Nothing is selected to set up."
		}
	}
	if rec.RootPolicy != folderlook.RootOrdinary {
		plan.DefaultReason = "Ori refreshed the setup choices for this folder. Review and confirm the current plan."
		if rec.AsksWhere {
			plan.DefaultReason = ""
		}
		if rec.RootPolicy == folderlook.RootDocuments {
			plan.DefaultReason = "Documents stays a folder with its agent. Filing is optional."
		}
		if rec.RootPolicy == folderlook.RootUnresolved {
			plan.Unavailable = folderlook.PolicyLine(rec.RootPolicy)
		}
		for _, id := range selected {
			if _, ok := handleOf[strings.TrimSpace(id)]; !ok && !knownRuleOmission(id, rec.RuleChoices) {
				plan.Runnable = false
				plan.Unavailable = "The plan changed. Reopen the report and confirm the current choices."
			}
		}
	}
	if plan.branchStale {
		plan.Runnable = false
		// A selection made on an older look's folders: the remedy is the report
		// as it is now, not another look (look-further-with-a-job).
		plan.Unavailable = "The reviewed folders changed. Reopen the report and review them again before setup."
	}
	plan.Assurance = folderAssurance(rec, plan.Candidates) + "."
	plan.Lines = append(plan.Lines, personalassistant.FolderPlanLine{Kind: personalassistant.FolderPlanFolder,
		Name: assuranceLine(rec, plan.Candidates, len(plan.Installs), len(plan.Hires))})
	for i := range plan.Hires {
		if i < len(rec.HomeHireCharacters) {
			plan.Hires[i].Character = rec.HomeHireCharacters[i]
		}
	}
	plan.HireModels = append([]HireModel(nil), rec.HireModels...)
	for i := range plan.Hires {
		for _, model := range rec.HireModels {
			if model.Default {
				plan.Hires[i].Provider, plan.Hires[i].ModelID = model.Provider, model.Model
				break
			}
		}
	}
	applyHireEdits(&plan, rec.HireEdits)
	applyHireFaces(&plan, rec.HireFaces)
	sort.Strings(plan.Selected)
	if rec.Linked() {
		plan.Handoff = linkedHandoff(plan.Steps)
		if slices.ContainsFunc(steps, func(s folderlook.Step) bool { return s.Kind == StepBecome || s.Kind == StepPlace }) {
			plan.PlaceReason = placeReason(rec)
			plan.Picture = placePicture(rec)
		}
		if rec.BecomeOffered {
			plan.Become = &BecomeOffer{Workspace: rec.WorkspaceName, RenameTo: rec.RenameTo, ManagerFrom: rec.ManagerFrom, ManagerTo: rec.ManagerTo,
				Lead: rec.AgentName, Writable: rec.LinkWritable}
		}
		if plan.Handoff == HandoffBecome || plan.Handoff == HandoffPlace {
			// A place excludes every other step, remembering the folder and
			// keeping the look's rules too, so neither is listed beside it:
			// becoming writes the entry itself and its own report offers the
			// rules again, and a workspace of its own carries the look over.
			// Choosing another way brings both back.
			plan.Steps = slices.DeleteFunc(plan.Steps, func(s folderlook.Step) bool { return s.Kind == StepRemember || s.Kind == StepRules })
		}
	}
	plan.Digest = planDigest(plan)
	return plan
}

// applyExcludes keeps the first of two steps that cannot run together (the
// card unticks the other before asking, so this is the safety net) and says
// which one was set aside.
func applyExcludes(order []string, steps []folderlook.Step, byHandle map[string]int) ([]string, string) {
	var kept []string
	taken := make(map[string]bool, len(order))
	excluded := ""
	for _, h := range order {
		step := steps[byHandle[h]]
		if step.Excludes != "" && taken[step.Excludes] {
			if excluded == "" {
				other := steps[byHandle[step.Excludes]]
				excluded = fmt.Sprintf("Ori can run one of these, not both. It keeps: %s. Set aside: %s.", other.Title, step.Title)
			}
			continue
		}
		taken[h] = true
		kept = append(kept, h)
	}
	return kept, excluded
}

// toolsBeforeHome moves the tools steps ahead of the Home step, keeping every
// other step where it was. The Home step's listing records which projects can
// be set up from the tools installed at that moment, and nothing refreshes it
// when the run ends; with the tools after it, a run that installs them still
// leaves the Home saying none can be set up.
func toolsBeforeHome(order []string, steps []folderlook.Step, byHandle map[string]int) []string {
	home := -1
	for i, h := range order {
		if steps[byHandle[h]].Kind == folderlook.StepHome {
			home = i
			break
		}
	}
	if home < 0 {
		return order
	}
	out := make([]string, 0, len(order))
	out = append(out, order[:home]...)
	var later []string
	for _, h := range order[home:] {
		if steps[byHandle[h]].Kind == folderlook.StepIntegration {
			out = append(out, h)
		} else {
			later = append(later, h)
		}
	}
	return append(out, later...)
}

// assuranceLine is the note under every phase of the plan (PRD FR13). It names
// the folder (its base name, never a path) so the promise is concrete, then
// what the plan adds (PRD FR25): the plugins it installs, the Home it creates
// and the agents it hires, naming only the parts that apply. hires is how many
// agents the plan names (the hires block); 0 when it names none.
//
// "Or read" holds for a folder placed in a new Home, and in a Home that reads no
// song details. A folder placed in a Home whose song-details consent is active is
// read by that Home's own scans as it is set up, so the line then says what they
// read instead of promising nothing is read.
// folderAssurance is the promise and any existing read-consent disclosure,
// without the recount. No closing stop: report lines append their additions.
func folderAssurance(rec Record, candidates []folderlook.Candidate) string {
	folder := strings.TrimSpace(rec.FolderName)
	anonymous := folder == "" || strings.ContainsAny(folder, "/\\\x00\r\n")
	reads := readsSentence(candidates)
	var line string
	switch {
	case anonymous && reads != "":
		line = "Nothing is moved or copied"
	case anonymous:
		line = "Nothing is moved, copied or read"
	case reads != "":
		line = "Nothing in " + folder + " is moved or copied"
	default:
		line = "Nothing in " + folder + " is moved, copied or read"
	}
	if reads != "" {
		line += ". " + reads
	}
	return line
}

func assuranceLine(rec Record, candidates []folderlook.Candidate, installs, hires int) string {
	line := folderAssurance(rec, candidates)
	if adds := addsSentence(candidates, installs, hires); adds != "" {
		line += ". " + adds
	} else if readsSentence(candidates) != "" {
		// The reads sentence is the last one: it ends like the adds sentence would.
		line += "."
	}
	return line
}

// readsSentence says what the Home a plan places the folder in already reads from
// project files, without a closing full stop (the assurance joins its parts):
// "Music Production Home already reads song details, so setting up reads each
// project's tempo, length and track count". Empty when the plan places the folder
// in no existing Home that does.
func readsSentence(candidates []folderlook.Candidate) string {
	for _, c := range candidates {
		if c.Kind != folderlook.KindHomeProvider || c.Home == nil || !c.Home.HomeExists {
			continue
		}
		switch c.Home.SongDetails {
		case folderlook.SongDetailsNumbers:
			return homeName(c) + " already reads song details, so setting up reads each project's tempo, length and track count"
		case folderlook.SongDetailsNames:
			return homeName(c) + " already reads song details, so setting up reads each project's tempo, length, track count, track names, markers and regions"
		}
	}
	return ""
}

// addsSentence is the assurance's second half: "Ori adds 2 plugins, <Home>,
// and 1 agent." Plugins are the plan's install rows (installs), so a plugin
// the Home step installs for its songs is counted too. Agents are counted when
// the plan names them, also for a Home that already exists; when it cannot, a
// Home it creates still adds "its agents". Empty when the plan adds none of
// them.
func addsSentence(candidates []folderlook.Candidate, installs, hires int) string {
	var parts []string
	if n := installs; n > 0 {
		parts = append(parts, fmt.Sprintf("%d %s", n, plural(n, "plugin", "plugins")))
	}
	unnamed := false
	for _, c := range candidates {
		if c.Kind != folderlook.KindHomeProvider || !createsHome(c) {
			continue
		}
		parts = append(parts, homeName(c))
		unnamed = unnamed || hiresAgents(c)
	}
	switch {
	case hires > 0:
		parts = append(parts, fmt.Sprintf("%d %s", hires, plural(hires, "agent", "agents")))
	case unnamed:
		parts = append(parts, "its agents")
	}
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return "Ori adds " + parts[0] + "."
	case 2:
		return "Ori adds " + parts[0] + " and " + parts[1] + "."
	}
	return "Ori adds " + strings.Join(parts[:len(parts)-1], ", ") + ", and " + parts[len(parts)-1] + "."
}

// installsPlugin reports whether a candidate's step downloads and installs a
// plugin. A plugin already installed, enabled and at the reviewed release is
// never one (PRD FR17).
func installsPlugin(c folderlook.Candidate) bool {
	switch c.Kind {
	case folderlook.KindIntegration:
		return folderlook.IntegrationInstalls(c)
	case folderlook.KindHomeProvider:
		return c.Home != nil && !c.Home.ProviderReady
	case folderlook.KindPlugin:
		return c.Action != folderlook.ActionAlreadyHere
	}
	return false
}

// createsHome reports whether the Home step makes a new Home rather than
// joining the owner's.
func createsHome(home folderlook.Candidate) bool {
	if home.Home != nil {
		return !home.Home.HomeExists
	}
	return home.Action != folderlook.ActionAlreadyHere
}

// hiresAgents reports whether the Home step hires any agent.
func hiresAgents(home folderlook.Candidate) bool {
	if home.Home == nil {
		return createsHome(home)
	}
	return !home.Home.RolesKnown || len(home.Home.MissingRoles) > 0 || assistantHires(home.Home) == 1
}

// homeTools is the integration candidate a Home step installs itself: the one
// that gives the Home's songs their team, when it still needs installing and
// the plan does not run its own tools step (which installs it first).
func homeTools(home folderlook.Candidate, candidates map[string]folderlook.Candidate, chosen map[string]bool) (folderlook.Candidate, bool) {
	if home.ProjectIntegrationKey == "" {
		return folderlook.Candidate{}, false
	}
	tools, ok := candidates["integration:"+home.ProjectIntegrationKey]
	if !ok || !folderlook.IntegrationInstalls(tools) || chosen[tools.ID] {
		return folderlook.Candidate{}, false
	}
	return tools, true
}

// defaultReason says why Ori's own plan is shown rather than the agent's.
func defaultReason(rec Record) string {
	if rec.Sections == nil {
		return ""
	}
	for _, dropped := range rec.Sections.Dropped {
		if dropped == folderlook.SectionPlan {
			return "The agent's plan could not be shown (it named a path or ran too long), so this is Ori's default plan."
		}
	}
	if rec.Sections.Plan != "" {
		return "The agent named no step Ori can run, so this is Ori's default plan."
	}
	return "The agent did not write a plan, so this is Ori's default plan."
}

// FolderPlanAddOn is the plan line kind of an add-on found by search.
const FolderPlanAddOn = "add_on"

// FolderPlanCapability is the plan line kind of a built-in capability
// installed in place (File Janitor for a folder of loose files).
const FolderPlanCapability = "capability" // historical install receipts
const FolderPlanFilingAdvice = "filing_recommendation"

// addOnLine words one selected add-on: "Installs <plugin>", "Adds skill
// <name>", "Adds <server>", each labelled "found by search" (PRD FR33).
func addOnLine(c folderlook.Candidate, workspaceName string) personalassistant.FolderPlanLine {
	name := c.Name
	switch c.Kind {
	case folderlook.KindPlugin:
		name = "Installs " + name
	case folderlook.KindSkill:
		name = "Adds skill " + name
	default:
		name = "Adds " + name
	}
	if c.Source == folderlook.SourceSearch {
		name += " · found by search"
	}
	detail := "For " + workspaceName + "."
	if c.Marketplace != "" {
		detail = "From " + c.Marketplace + ", for " + workspaceName + "."
	}
	return personalassistant.FolderPlanLine{Kind: FolderPlanAddOn, Name: name, Detail: detail}
}

func planDigest(plan Plan) string {
	lines := append([]personalassistant.FolderPlanLine{{Kind: "stage", Name: string(plan.Stage)}, {Kind: "source", Name: plan.Source}}, plan.Lines...)
	if len(plan.RuleIDs) > 0 {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: StepRules, Name: strings.Join(plan.RuleIDs, ","), Detail: plan.RuleRevision})
	}
	if plan.RememberText != "" {
		// The line Set it up saves is what the button confirms.
		lines = append(lines, personalassistant.FolderPlanLine{Kind: StepRemember, Name: plan.RememberText})
	}
	if plan.PolicyBinding != "" {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "root_policy", Name: plan.PolicyBinding})
	}
	if !plan.Runnable {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "unavailable", Name: plan.Unavailable})
	}
	for _, id := range plan.Selected {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "selected", Name: id})
	}
	// The install block is what the button confirms (PRD FR21): a plan whose
	// installs changed since the card was drawn is refused and redrawn.
	for _, e := range plan.Installs {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "install", Name: e.Step + "\x00" + e.Name + "\x00" + e.Version,
			Detail: e.Publisher + "\x00" + e.SourceURL + "\x00" + e.Marketplace})
	}
	// So is the hires block (setup-card-clarity FR11): the names, what each
	// does and the model it runs on. A plan whose hires changed since the card
	// was drawn (an agent took a name, a model was set) is refused and redrawn.
	for _, e := range plan.Hires {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "hire", Name: e.Step + "\x00" + e.Name,
			Detail: e.Job + "\x00" + e.Model + "\x00" + e.Note})
		if e.Key != "" || e.Provider != "" || e.ModelID != "" || e.RoleID != "" {
			lines = append(lines, personalassistant.FolderPlanLine{Kind: "hire_identity", Name: e.Identity(),
				Detail: fmt.Sprintf("%s\x00%t\x00%s\x00%s", e.RoleID, e.Assistant, e.Provider, e.ModelID)})
		}
	}
	if plan.HiresNote != "" {
		lines = append(lines, personalassistant.FolderPlanLine{Kind: "hires_note", Name: plan.HiresNote})
	}
	return personalassistant.FolderPlanDigest(lines)
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}
