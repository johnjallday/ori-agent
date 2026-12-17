package folderagent

// A folder linked to an ordinary workspace gets the same look as a fed folder
// (link-folder-look): Ori walks it, the workspace's lead takes one bounded turn
// with the host's listing tool only, and the report waits on the Map. One
// record per linked folder, beside the workspace's own record and never
// mixed with it. The look changes nothing workspace-wide: the lead's Toolbox,
// the workspace memory, the Commander's conversation, quests and the backlog
// are left as they were, and the group and Home steps are never offered.

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

var (
	// ErrLinkGone: the folder is no longer linked to the owner's workspace.
	ErrLinkGone = errors.New("folderagent: the folder is no longer linked here")
	// ErrLinkMissing: the link remains, but no folder is at its place.
	ErrLinkMissing = errors.New("folderagent: the linked folder is missing")
	// ErrLinkUnverified: the folder at the link's place is not the one that
	// was linked, or the workspace's lead is no longer the record's agent.
	ErrLinkUnverified = errors.New("folderagent: the linked folder or its lead changed")
)

// unlinkedSentence closes a look whose folder was unlinked.
const unlinkedSentence = "The folder was unlinked. Nothing more was scanned."

// StartedByHire marks a linked look the hire that gave the workspace its lead
// started (hire-starts-look).
const StartedByHire = "hire"

// StartLinked starts the look at a folder just linked from one of the two
// doors, or from Look around. It starts nothing, without error, when the
// workspace has no lead, is not ordinary, the folder cannot be identified, or
// the link already has a record.
func (s *Service) StartLinked(ctx context.Context, owner, workspaceID, link string) (bool, error) {
	return s.startLinked(owner, workspaceID, link, "", "")
}

// StartReviewedLink checks what was displayed against the very same folder
// identity and lead that will be recorded for the walk.
func (s *Service) StartReviewedLink(owner, workspaceID, link, review string) (bool, error) {
	return s.startLinked(owner, workspaceID, link, "", review)
}

func linkReview(owner, id, link, root, witness, lead string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{owner, id, link, root, witness, lead}, "\x00"))))
}

// UnlookedFolder is a linked folder that has had no look and could get one.
type UnlookedFolder struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Lead   string `json:"lead,omitempty"`
	Review string `json:"review,omitempty"`
}

// Unlooked are the linked folders of the owner's ordinary workspace that have
// had no look, in link order: no record of any kind (whoever made one, a
// folder that has it is left alone, PRD 13), and found on disk (PRD 3). It is
// the one answer for which folders a hire would look at and which ones the
// Map offers Look around for; it holds no lead check of its own.
func (s *Service) Unlooked(owner, workspaceID string) []UnlookedFolder {
	if s == nil || s.deps.Store == nil || s.deps.LinkedLinks == nil || s.deps.LinkedFolder == nil {
		return nil
	}
	var lead string
	if s.deps.SeparateLinkConsent != nil && s.deps.SeparateLinkConsent(owner, workspaceID) {
		if s.deps.LinkedLead == nil {
			return nil
		}
		var ok bool
		lead, _, ok = s.deps.LinkedLead(owner, workspaceID)
		if !ok || lead == "" {
			return nil
		}
	}
	var out []UnlookedFolder
	for _, link := range s.deps.LinkedLinks(owner, workspaceID) {
		if !validLink(link) {
			continue
		}
		// Only "no record" counts: an unreadable one is still a record.
		if _, err := s.deps.Store.ReadAt(RecordKey{WorkspaceID: workspaceID, Link: link}); !errors.Is(err, ErrNoRecord) {
			continue
		}
		root, witness, ok := s.deps.LinkedFolder(owner, workspaceID, link)
		if !ok || root == "" || witness == "" {
			continue
		}
		folder := UnlookedFolder{ID: link, Name: filepath.Base(root), Lead: lead}
		if lead != "" {
			folder.Review = linkReview(owner, workspaceID, link, root, witness, lead)
		}
		out = append(out, folder)
	}
	return out
}

// StartHired starts the look at every linked folder Unlooked names, in link
// order, after a hire on Ori's own page gave the workspace its lead
// (hire-starts-look PRD 6). The caller has checked the request's proof and
// that the hire gave a lead the workspace did not have. Each folder goes
// through StartLinked's checks; one that cannot start is logged and the rest
// still start. It never fails: the hire stands whatever happens here (PRD 16).
// It returns how many looks started.
func (s *Service) StartHired(ctx context.Context, owner, workspaceID string) int {
	if s == nil || s.deps.LinkedLead == nil {
		return 0
	}
	if agent, _, ok := s.deps.LinkedLead(owner, workspaceID); !ok || agent == "" {
		return 0
	}
	started := 0
	for _, folder := range s.Unlooked(owner, workspaceID) {
		ok, err := s.startLinked(owner, workspaceID, folder.ID, StartedByHire, "")
		if err != nil {
			logger.Warn("Could not start the look at a linked folder after a hire", logger.Fields{"workspace_id": workspaceID, "link": folder.ID, "error": err.Error()})
		}
		if ok {
			started++
		}
	}
	return started
}

func (s *Service) startLinked(owner, workspaceID, link, startedBy, review string) (bool, error) {
	if s == nil || s.deps.Store == nil || s.deps.Tickets == nil || s.deps.LinkedLead == nil || s.deps.LinkedFolder == nil {
		return false, ErrUnavailable
	}
	if !validLink(link) {
		return false, nil
	}
	agent, workspaceName, ok := s.deps.LinkedLead(owner, workspaceID)
	if !ok || agent == "" {
		return false, nil
	}
	root, witness, ok := s.deps.LinkedFolder(owner, workspaceID, link)
	if !ok || root == "" || witness == "" {
		return false, nil
	}
	if review != "" || (s.deps.SeparateLinkConsent != nil && s.deps.SeparateLinkConsent(owner, workspaceID)) {
		if review != linkReview(owner, workspaceID, link, root, witness, agent) {
			return false, ErrLinkUnverified
		}
	}
	key := RecordKey{WorkspaceID: workspaceID, Link: link}
	if _, err := s.deps.Store.ReadAt(key); !errors.Is(err, ErrNoRecord) {
		return false, err
	}
	folder := filepath.Base(root)
	rec := &Record{WorkspaceID: workspaceID, Link: link, LinkWitness: witness, StartedBy: startedBy, OwnerUserID: owner,
		WorkspaceName: workspaceName, FolderName: folder, AgentName: agent, Brief: DefaultBrief, State: StateLooking}
	if err := s.deps.Store.Create(rec); err != nil {
		if _, readErr := s.deps.Store.ReadAt(key); readErr == nil {
			return false, nil
		}
		return false, err
	}
	ticket, err := s.deps.Tickets.Open(workspaceID, "Look around "+folder, agent)
	if err != nil {
		_, saveErr := s.deps.Store.UpdateAt(key, func(r *Record) error {
			r.State, r.Failure = StateFailed, "Could not open the first-look ticket. Nothing was scanned."
			return nil
		})
		return false, errors.Join(err, saveErr)
	}
	if _, err = s.deps.Store.UpdateAt(key, func(r *Record) error { r.TicketID = ticket; return nil }); err != nil {
		_ = s.deps.Tickets.Finish(workspaceID, ticket, "Could not record the ticket. Nothing was scanned.", true)
		return false, err
	}
	s.startLook(key, nil)
	return true, nil
}

// WillLookLinked says whether linking a folder to this workspace from a door
// starts a look: the workspace is ordinary and has a lead (PRD 2, 3, 7).
func (s *Service) WillLookLinked(owner, workspaceID string) bool {
	if s == nil || s.deps.Store == nil || s.deps.LinkedLead == nil || s.deps.LinkedFolder == nil {
		return false
	}
	agent, _, ok := s.deps.LinkedLead(owner, workspaceID)
	return ok && agent != ""
}

// Linked are the owner's reports for the folders linked to one workspace,
// oldest first. A folder that is no longer linked has none.
func (s *Service) Linked(ctx context.Context, owner, workspaceID string) []View {
	if s == nil || s.deps.Store == nil {
		return nil
	}
	var recs []*Record
	for _, link := range s.deps.Store.Links(workspaceID) {
		rec, err := s.RecordAt(owner, RecordKey{WorkspaceID: workspaceID, Link: link})
		if err == nil {
			recs = append(recs, rec)
		}
	}
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].CreatedAt.Before(recs[j].CreatedAt) })
	out := make([]View, 0, len(recs))
	for _, rec := range recs {
		out = append(out, s.viewOf(ctx, rec))
	}
	return out
}

// Unlinked ends a linked folder's look and removes its report (PRD 14). The
// open ticket is closed first, then the record is deleted, so a look still
// running finds no record to write its report into.
func (s *Service) Unlinked(workspaceID, link string) {
	if s == nil || s.deps.Store == nil || !validLink(link) {
		return
	}
	key := RecordKey{WorkspaceID: workspaceID, Link: link}
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil {
		return
	}
	s.mu.Lock()
	cancel := s.cancels[key]
	if s.waiting[key] {
		// A waiting look leaves the line now, not when its goroutine next
		// wakes, so nothing reads it as waiting once Unlinked returns. A
		// running look leaves when it ends, so the next never overlaps it.
		s.leaveLineLocked(key)
	}
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if rec.State == StateLooking && rec.TicketID != "" && s.deps.Tickets != nil {
		// The person unlinked the folder: the look ended as they chose, not as
		// a failure that would ask for their attention.
		_ = s.deps.Tickets.Finish(workspaceID, rec.TicketID, unlinkedSentence, false)
	}
	if err := s.deps.Store.Delete(key); err != nil {
		logger.Warn("Folder agent could not remove an unlinked folder's report", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
}

// MatchesLinkedLook checks the saved lead and physical folder without opening
// the report UI, loading a setup plan or starting a new look. A historical
// report can still be displayed after a folder is replaced, but cannot match.
func (s *Service) MatchesLinkedLook(owner string, key RecordKey, lead, root string) bool {
	if s == nil || s.deps.Store == nil || owner == "" || key.Link == "" || lead == "" || root == "" {
		return false
	}
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil || rec.OwnerUserID != owner || rec.AgentName != lead || rec.TicketID == "" {
		return false
	}
	current, err := s.linkedRoot(rec)
	return err == nil && current == root
}

// linkedRoot is the linked folder's path, checked again: still linked to the
// owner's workspace, still the very folder that was linked, and the lead still
// the agent the look belongs to. Called before the walk, before the turn and
// on each look-tool call, and before any setup.
func (s *Service) linkedRoot(rec *Record) (string, error) {
	if s.deps.LinkedFolder == nil || s.deps.LinkedLead == nil || !rec.Linked() {
		return "", ErrLinkGone
	}
	root, witness, ok := s.deps.LinkedFolder(rec.OwnerUserID, rec.WorkspaceID, rec.Link)
	if !ok || root == "" {
		return "", ErrLinkGone
	}
	if witness == "" {
		return "", ErrLinkMissing
	}
	agent, _, ok := s.deps.LinkedLead(rec.OwnerUserID, rec.WorkspaceID)
	if !ok || agent != rec.AgentName || rec.LinkWitness == "" || witness != rec.LinkWitness {
		return "", ErrLinkUnverified
	}
	return root, nil
}

// sweepLinked closes the linked looks and runs a previous process left
// running. A look's open ticket is finished as failed, so a restart never
// hands the lead a "Look around" ticket to run with its full Toolbox.
func (s *Service) sweepLinked(workspaceID string) int {
	closed := 0
	for _, link := range s.deps.Store.Links(workspaceID) {
		key := RecordKey{WorkspaceID: workspaceID, Link: link}
		rec, err := s.deps.Store.ReadAt(key)
		if err != nil || (rec.State != StateLooking && rec.State != StateSettingUp) {
			continue
		}
		const interrupted = InterruptedSentence
		_, err = s.deps.Store.UpdateAt(key, func(r *Record) error {
			switch r.State {
			case StateLooking:
				if r.Map == nil {
					r.State, r.Failure = StateFailed, interrupted
				} else {
					r.State = StateReported
					r.Turn = &TurnReceipt{Status: TurnSkipped, Reason: SkipInterrupted, FinishedAt: s.deps.Now().UTC()}
				}
			case StateSettingUp:
				r.State = StateSetUp
				if r.Setup != nil {
					r.Setup.Status, r.Setup.StopReason = personalassistant.FolderSetupStopped, personalassistant.FolderStopInterrupted
				}
			}
			return nil
		})
		if err != nil {
			continue
		}
		closed++
		if rec.State == StateLooking && rec.TicketID != "" && s.deps.Tickets != nil {
			_ = s.deps.Tickets.Finish(workspaceID, rec.TicketID, interrupted, true)
		}
	}
	return closed
}

// withoutHomeProviders drops the candidates that would put the folder into a
// Home; a linked folder never joins or becomes one.
func withoutHomeProviders(candidates []folderlook.Candidate) []folderlook.Candidate {
	return slices.DeleteFunc(slices.Clone(candidates), func(c folderlook.Candidate) bool {
		return c.Kind == folderlook.KindHomeProvider
	})
}

// steps is the catalog of steps for this record. A linked folder's catalog
// never holds the group or the Home step: both reshape or move the workspace
// the look runs in (PRD 22).
func (rec *Record) steps(facts foldermap.Facts, candidates []folderlook.Candidate) []folderlook.Step {
	steps := folderlook.StepsForPolicy(rec.RootPolicy, rec.FolderName, facts, candidates)
	if !rec.Linked() {
		if rec.NoGroup {
			steps = withoutGroupStep(steps)
		}
		return steps
	}
	if rec.AsksWhere {
		steps = slices.DeleteFunc(steps, func(step folderlook.Step) bool { return step.Kind == folderlook.StepFileCurator })
	}
	return linkedSteps(rec, facts, steps)
}

// withoutGroupStep drops the group step from a catalog, for a workspace nested
// too deep to hold members (linked-folder-becomes-place PRD 18).
func withoutGroupStep(steps []folderlook.Step) []folderlook.Step {
	dropped := ""
	out := make([]folderlook.Step, 0, len(steps))
	for _, step := range steps {
		if step.Kind == folderlook.StepGroup {
			dropped = step.Handle
			continue
		}
		out = append(out, step)
	}
	for i := range out {
		if dropped != "" && out[i].Excludes == dropped {
			out[i].Excludes, out[i].Tradeoff = "", ""
		}
	}
	return out
}

// linkedStage keeps a linked folder's stage from naming the group or Home the
// fed path would build: tools for it run in the linking workspace.
func linkedStage(stage foldermap.Stage) foldermap.Stage {
	if stage == foldermap.StageGroup || stage == foldermap.StageHome {
		return foldermap.StageTools
	}
	return stage
}

// linkedPlanAllowed is the last guard for a linked record's plan, including
// one built from an old report or a forged selection: no group or Home stage,
// step or provider.
func linkedPlanAllowed(plan Plan) bool {
	// A place of its own is the hire card's to make, and becoming one the
	// become press's, never a setup run's.
	if plan.Stage == foldermap.StageGroup || plan.Stage == foldermap.StageHome || plan.Handoff == HandoffPlace || plan.Handoff == HandoffBecome {
		return false
	}
	for _, c := range plan.Candidates {
		if c.Kind == folderlook.KindHomeProvider {
			return false
		}
	}
	for _, step := range plan.Steps {
		if step.Chosen && (step.Kind == folderlook.StepGroup || step.Kind == folderlook.StepHome || step.Kind == StepPlace || step.Kind == StepBecome) {
			return false
		}
	}
	return true
}

// linkedViewOf is the report for a linked folder: the common header, the
// look's facts and words, the plan and its actions. It has no chat message,
// premise, songs or goal offer, station offer, landing or first ticket.
func (s *Service) linkedViewOf(ctx context.Context, rec *Record) View {
	v := View{
		HomeFirst:   s.musicHomeFirst(rec),
		AsksWhere:   rec.AsksWhere,
		WorkspaceID: rec.WorkspaceID, Link: rec.Link, WorkspaceName: rec.WorkspaceName, FolderName: rec.FolderName,
		AgentName: rec.AgentName, TicketID: rec.TicketID, Brief: rec.Brief, State: rec.State,
		Progress: rec.Progress, Setup: rec.Setup, Failure: failureSentence(rec.Failure), UpdatedAt: rec.UpdatedAt,
	}
	if s.deps.Workspaces != nil {
		v.Route = s.deps.Workspaces.Route(rec.WorkspaceID)
	}
	_, rootErr := s.linkedRoot(rec)
	switch rec.State {
	case StateLooking:
		v.Receipt = "Looking around…"
		v.ProgressLine = ProgressLine(rec.Progress)
		if s.WaitingTurn(rec.Key()) {
			v.Waiting, v.Receipt, v.ProgressLine = true, "Waiting to look", ""
		}
		return v
	case StateFailed:
		if rootErr == nil {
			v.Look = lookOffer(rec)
			v.Actions = []string{ActionLookFurther}
		}
		return v
	}
	if rec.Map == nil {
		return v
	}
	v.LookedAt = lookedAt(rec)
	v.FactsLine = foldermap.FactsLine(rec.Facts)
	v.Stage = linkedStage(rec.Stage)
	v.StageLine = folderlook.DefaultLine(rec.steps(rec.Facts, rec.Candidates))
	v.ProjectHolders = projectHoldersView(rec)
	v.RootPolicy = rec.RootPolicy
	v.PolicyNote = folderlook.PolicyLine(rec.RootPolicy)
	v.ExploreFolder = rec.RootPolicy.IsCatchAll() && rec.RootPolicy != folderlook.RootDownloads
	if rec.RootPolicy == folderlook.RootDocuments {
		v.StageLine = "Documents stays a folder with its agent."
	}
	v.Candidates = rec.Candidates
	v.NextFolders = nextFolders(rec.Facts)
	v.LargeFolders = largeFolders(rec.Facts)
	v.ModelSentence = modelSentence(rec)
	sectionsInto(&v, rec)
	if rec.RootPolicy == folderlook.RootOrdinary && (rec.Turn == nil || rec.Turn.Status != TurnFinished) {
		v.ToolsSentence = "Search for more tools needs a model"
	}
	var selected []string
	if rec.Setup != nil && len(rec.Setup.Selected) > 0 {
		selected = rec.Setup.Selected
	}
	if rec.AsksWhere {
		v.PolicyNote = "Downloads stays an inbox. Projects are listed for reference only."
		v.InsideProjects = strings.Join(foldermap.FormatCounts(rec.Facts), ", ")
		if rec.Setup != nil {
			// A later look can retain a historical run. Project its receipt, but
			// never use a retired step (or last look's rules) for a new plan.
			setup := *rec.Setup
			setup.Selected = slices.DeleteFunc(slices.Clone(setup.Selected), func(id string) bool { return id == "file-curator" })
			setup.Lines = slices.DeleteFunc(slices.Clone(setup.Lines), func(line personalassistant.FolderPlanLine) bool {
				return line.Kind == FolderPlanFilingAdvice || line.Step == "file-curator"
			})
			copy := *rec
			copy.Setup, v.Setup = &setup, &setup
			rec = &copy
			selected = setup.Selected
			if rec.State == StateReported || rec.State == StateKept {
				selected = nil
			}
		}
	}
	plan := BuildPlan(*rec, selected)
	if completed(rec) {
		v.FilingRecommendationDone = filingAdviceOnly(rec.Setup.Lines)
		asReceipt(rec, &plan)
		v.Stage = rec.Setup.Stage
		v.StageLine = "Set up as confirmed. Nothing in the source folder was moved."
		if placeReceipt(rec) {
			// The folder has a place of its own: this report is its receipt
			// (PRD 28), and nothing more is offered here. The agent's plan
			// words, about the way not taken, are not shown over it.
			plan.Handoff = ""
			plan.Words, plan.WordsRaw = "", ""
			v.Plan = planViewOf(plan)
			v.StageLine = rec.FolderName + " has a workspace of its own."
			// A receipt, not a report: it says no look's time.
			v.LookedAt = time.Time{}
			return v
		}
	}
	v.Plan = planViewOf(plan)
	if plan.Handoff == HandoffBecome && rootErr == nil && (rec.State == StateReported || rec.State == StateKept) {
		// One card, one press: the plan Set it up runs once the folder is the
		// work folder is shown before the press, with the names the rename tick
		// gives. A ticket that would keep its group or Home step from starting is
		// named here too.
		if after := s.planAfter(ctx, rec, rec.RenameTo != ""); after != nil {
			v.Plan.After = planViewOf(*after)
			v.TicketOpen = s.ticketOpen(rec.WorkspaceID, *after)
		}
	}
	switch rec.State {
	case StateReported:
		v.Actions = []string{ActionSetUp, ActionKeep}
	case StateKept:
		v.Actions = []string{ActionSetUp}
	case StateSetUp:
		v.Actions = nil
		if rec.Setup != nil && rec.Setup.Status == personalassistant.FolderSetupStopped {
			v.Actions = []string{ActionSetUp}
		}
	}
	offerLook(&v, rec)
	if rec.AsksWhere {
		v.StageLine = ""
		v.Actions = slices.DeleteFunc(v.Actions, func(a string) bool { return a == ActionKeep })
	}
	if rootErr != nil {
		// The folder is missing or not the one that was linked: the report says
		// so (its policy note) and offers nothing to set up (PRD 13), and no
		// look, which would be refused.
		v.Actions = slices.DeleteFunc(v.Actions, func(a string) bool { return a != ActionKeep })
		v.Look = nil
	}
	return v
}

// asReceipt turns a completed run's plan into its receipt: the confirmed
// lines, the steps that ran, and nothing it would still hire or offer.
func asReceipt(rec *Record, plan *Plan) {
	plan.Lines = rec.Setup.Lines
	plan.Stage = rec.Setup.Stage
	plan.Runnable = false
	var ran []folderlook.Step
	kept := map[string]bool{}
	for _, step := range plan.Steps {
		if step.Chosen {
			ran = append(ran, step)
			kept[step.Handle] = true
		}
	}
	// The agent's words keep naming the steps that did not run.
	plan.WordsRaw = folderlook.NameHandles(plan.WordsRaw, plan.Steps, kept)
	plan.Steps = ran
	// A receipt lists what the run did, not what it would hire, and a
	// finished setup has no other way left to choose.
	plan.Hires, plan.HiresNote, plan.Alternatives = nil, "", nil
}
