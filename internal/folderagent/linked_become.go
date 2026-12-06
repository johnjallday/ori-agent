package folderagent

// A workspace whose only folder is a linked folder of many projects becomes
// that folder's place (linked-folder-becomes-place PRD 2–20): one press makes
// the link the workspace's anchored folder, keeps the workspace, its history,
// its lead and the access the link gave, and turns the linked look's report
// into the workspace's own, fed report. The folder is not walked again and no
// model is called.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

const (
	// HandleBecome and StepBecome name the step that makes the workspace the
	// linked folder's place; FolderPlanBecome is its plan line.
	HandleBecome     = "become"
	StepBecome       = "become"
	FolderPlanBecome = "become_place"
	// HandoffBecome is the main button of a plan that makes the workspace the
	// folder's place: the become press, never a setup run.
	HandoffBecome = "become"
)

// ErrBecomeChanged: the workspace can no longer become the folder's place (a
// second folder was linked since the report was shown, PRD 5). Nothing was
// changed; the report is shown again with the hand-off.
var ErrBecomeChanged = errors.New("folderagent: the workspace can no longer become this folder's place")

// LookSource names the look a hand-off's report was carried over from.
type LookSource struct {
	WorkspaceName string `json:"workspace_name"`
	AgentName     string `json:"agent_name"`
}

// PlaceCheck is what the host says a linked folder may become now. It changes
// nothing.
type PlaceCheck struct {
	// Become: the workspace is ordinary, has no anchored folder, links no
	// other folder, and may be anchored on this one where it stands.
	Become bool
	// Writable: agents can change files in the folder through its link.
	Writable bool
	// ManagerFrom is the lead's name when it is this workspace's own Manager
	// still named after the workspace; ManagerTo is the next free "<renameTo>
	// Manager". Both "" otherwise, or when renameTo is "".
	ManagerFrom, ManagerTo string
}

// BecomeRequest is what the press asks the host to commit: the link becomes
// the workspace's anchored folder, if it is still the folder that was looked
// at (Root, Witness) and Lead still leads the workspace.
type BecomeRequest struct {
	Owner, WorkspaceID, Link, Root, Witness, Lead string
}

// RenameRequest is the rename tick, after the commit: the workspace to Name,
// and its own default-named Manager from ManagerFrom to ManagerTo ("" leaves
// the Manager alone).
type RenameRequest struct {
	Owner, WorkspaceID, Name, ManagerFrom, ManagerTo string
}

// RenameResult is what the rename did: the names the workspace and its lead
// have now, and one sentence for what kept its old name ("" when nothing did).
type RenameResult struct {
	WorkspaceName, ManagerName string
	Failed                     string
}

// LinkedPlaces is the host's side of a linked folder's place.
type LinkedPlaces interface {
	// PlaceCheck reads what the folder at link may become now. renameTo is the
	// workspace's name after the rename tick, "" when none is offered.
	PlaceCheck(owner, workspaceID, link, renameTo string) PlaceCheck
	// Become makes the link the workspace's anchored folder, through
	// creation's validation and under its lock, after checking every condition
	// of PlaceCheck.Become again. It returns a *Refusal when it may not.
	Become(ctx context.Context, req BecomeRequest) error
	// Rename renames the workspace the way Settings does, and its own
	// default-named Manager the way an agent is renamed, with everything in the
	// workspace that names it following. A failure keeps that old name and is
	// said in Failed; nothing is rolled back (PRD 13, 14).
	Rename(ctx context.Context, req RenameRequest) RenameResult
	// GrantAnchorWrite lets the agents of a workspace a hand-off just created
	// change files in its anchored folder (PRD 44).
	GrantAnchorWrite(ctx context.Context, owner, workspaceID string) error
	// NarrowLink makes a workspace's link read only once its folder has a
	// workspace of its own (PRD 23); readOnly says agents can no longer change
	// files there through it.
	NarrowLink(ctx context.Context, owner, workspaceID, link string) (readOnly bool)
}

// placeCheck asks the host what the linked folder may become, with the name the
// rename tick would give the workspace. The record's workspace name is brought
// up to date first: the button and the tick name the workspace as it is now.
func (s *Service) placeCheck(ctx context.Context, rec *Record) (PlaceCheck, string) {
	if s.deps.Places == nil || !rec.Linked() {
		return PlaceCheck{}, ""
	}
	if s.deps.LinkedLead != nil {
		if _, name, ok := s.deps.LinkedLead(rec.OwnerUserID, rec.WorkspaceID); ok && name != "" {
			rec.WorkspaceName = name
		}
	}
	renameTo := s.renameTarget(ctx, rec.WorkspaceName, rec.FolderName)
	return s.deps.Places.PlaceCheck(rec.OwnerUserID, rec.WorkspaceID, rec.Link, renameTo), renameTo
}

// renameTarget is the name the rename tick offers: the folder's name, or the
// next free one by the hire card's rule; "" when the workspace already has it.
func (s *Service) renameTarget(ctx context.Context, current, folder string) string {
	if s.deps.Workspaces == nil || strings.TrimSpace(folder) == "" {
		return ""
	}
	name := folder
	for i := 2; i < 100; i++ {
		if strings.EqualFold(strings.TrimSpace(name), strings.TrimSpace(current)) {
			return ""
		}
		if !s.deps.Workspaces.NameTaken(ctx, name) {
			return name
		}
		name = fmt.Sprintf("%s %d", folder, i)
	}
	return ""
}

// projectPlace fills a linked record's place projections, on a copy.
func (s *Service) projectPlace(ctx context.Context, rec *Record) {
	rec.PlaceOffered = s.placeOffered(rec, rec.Facts)
	rec.BecomeOffered, rec.LinkWritable, rec.RenameTo, rec.ManagerFrom, rec.ManagerTo = false, false, "", "", ""
	if !rec.Linked() {
		return
	}
	check, renameTo := s.placeCheck(ctx, rec)
	rec.LinkWritable = check.Writable
	if !rec.PlaceOffered {
		return
	}
	if s.deps.Workspaces != nil {
		rec.PlaceName = s.freeName(ctx, rec.FolderName)
	}
	if check.Become {
		rec.BecomeOffered = true
		rec.RenameTo = renameTo
		if renameTo != "" {
			rec.ManagerFrom, rec.ManagerTo = check.ManagerFrom, check.ManagerTo
		}
	}
}

// becomeLine is what the become step does, on one line, ending with the access
// the folder keeps (PRD 32, 39).
func becomeLine(rec Record) string {
	access := "Agents can still only read it."
	if rec.LinkWritable {
		access = "Agents can still change files in it."
	}
	return fmt.Sprintf("%s stays in charge. Nothing in %s is moved, copied or read. %s", rec.AgentName, rec.FolderName, access)
}

// BecomeOffer is what the become step changes, for the card: the workspace
// the button names, the rename tick under the step, and the lead and access
// its chips show.
type BecomeOffer struct {
	Workspace   string `json:"workspace"`
	RenameTo    string `json:"rename_to,omitempty"`
	ManagerFrom string `json:"manager_from,omitempty"`
	ManagerTo   string `json:"manager_to,omitempty"`
	Lead        string `json:"lead"`
	Writable    bool   `json:"writable,omitempty"`
}

// PlacePicture is what the card draws for a linked folder of many projects
// in place of the reason line's words: the folder and its projects, and where
// they go (this workspace, or a new one named NewName). Reason stays the
// accessible sentence (PRD 31).
type PlacePicture struct {
	Folder    string `json:"folder"`
	Count     int    `json:"count"`
	Noun      string `json:"noun"`
	Workspace string `json:"workspace"`
	Becomes   bool   `json:"becomes,omitempty"`
	NewName   string `json:"new_name,omitempty"`
}

// placePicture is the card's picture for a linked plan whose catalog offers a
// place.
func placePicture(rec Record) *PlacePicture {
	n, noun := placeCount(rec.Facts)
	name := rec.PlaceName
	if name == "" {
		name = rec.FolderName
	}
	return &PlacePicture{Folder: rec.FolderName, Count: n, Noun: noun, Workspace: rec.WorkspaceName,
		Becomes: rec.BecomeOffered, NewName: name}
}

// BecomeLinkedPlace is the become press (PRD 7–17). It checks the folder, the
// lead and that the workspace may still become the folder's place, then makes
// the link its anchored folder: the commit. The linked look's report becomes
// the workspace's own report, with Ori's default plan and nothing to wait for.
// rename asks for the rename tick (group 2); a failed rename never undoes the
// commit.
func (s *Service) BecomeLinkedPlace(ctx context.Context, owner string, key RecordKey, rename bool) (View, error) {
	if s == nil || s.deps.Store == nil || s.deps.Places == nil || s.deps.Workspaces == nil {
		return View{}, ErrUnavailable
	}
	if key.Link == "" {
		return View{}, ErrWrongState
	}
	if !s.beginBecome(key.WorkspaceID) {
		return View{}, ErrWrongState
	}
	defer s.endBecome(key.WorkspaceID)
	rec, err := s.RecordAt(owner, key)
	if errors.Is(err, ErrNoRecord) {
		// A second press, or a second window, after the first one finished.
		if own, ownErr := s.Record(owner, key.WorkspaceID); ownErr == nil && own.BecameFrom == key.Link {
			return s.viewOf(ctx, own), nil
		}
	}
	if err != nil {
		return View{}, err
	}
	if rec.State != StateReported && rec.State != StateKept {
		return View{}, ErrWrongState
	}
	if !rec.PlaceOffered {
		return View{}, ErrWrongState
	}
	if !rec.BecomeOffered {
		return View{}, ErrBecomeChanged
	}
	root, err := s.linkedRoot(rec)
	if err != nil {
		return View{}, &Refusal{Code: "folder_unavailable", Status: http.StatusConflict,
			Message: "This folder could not be verified. Look further to check it again. Nothing was changed."}
	}
	stored, err := s.deps.Store.ReadAt(key)
	if err != nil {
		return View{}, err
	}
	own := s.becameRecord(ctx, stored, root)
	if err := s.writeBecame(own); err != nil {
		return View{}, err
	}
	if err := s.deps.Places.Become(ctx, BecomeRequest{Owner: owner, WorkspaceID: key.WorkspaceID, Link: key.Link,
		Root: root, Witness: stored.LinkWitness, Lead: stored.AgentName}); err != nil {
		// Nothing was committed: the workspace keeps its link and its report.
		s.dropBecame(key.WorkspaceID)
		return View{}, err
	}
	// The anchor is the commit. The linked record no longer resolves (its
	// reference is the anchor now) and goes.
	if err := s.deps.Store.Delete(key); err != nil {
		logger.Warn("Folder agent could not remove a became folder's linked report", logger.Fields{"workspace_id": key.WorkspaceID, "error": err.Error()})
	}
	notice := ""
	if rename && rec.RenameTo != "" {
		notice = s.renameBecame(ctx, owner, key.WorkspaceID, rec)
	}
	became, err := s.Record(owner, key.WorkspaceID)
	if err != nil {
		return View{}, err
	}
	// What the first look learned goes where a fed look puts it (PRD 16).
	s.remember(became)
	view := s.viewOf(ctx, became)
	view.Notice = notice
	return view, nil
}

// renameBecame gives the place the folder's name, and its own default-named
// Manager "<name> Manager", after the commit. The record follows the names the
// host reports; a rename that failed is said in one sentence (PRD 13, 14).
func (s *Service) renameBecame(ctx context.Context, owner, workspaceID string, rec *Record) string {
	result := s.deps.Places.Rename(ctx, RenameRequest{Owner: owner, WorkspaceID: workspaceID, Name: rec.RenameTo,
		ManagerFrom: rec.ManagerFrom, ManagerTo: rec.ManagerTo})
	if result.WorkspaceName != "" || result.ManagerName != "" {
		if _, err := s.deps.Store.Update(workspaceID, func(r *Record) error {
			if result.WorkspaceName != "" {
				r.WorkspaceName = result.WorkspaceName
			}
			if result.ManagerName != "" && r.AgentName == rec.ManagerFrom {
				r.AgentName = result.ManagerName
			}
			return nil
		}); err != nil {
			logger.Warn("Folder agent could not follow a became place's new names", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
	}
	return result.Failed
}

// beginBecome lets one become press run per workspace; a second, from another
// window, is told the report moved on.
func (s *Service) beginBecome(workspaceID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.becoming == nil {
		s.becoming = map[string]bool{}
	}
	if s.becoming[workspaceID] {
		return false
	}
	s.becoming[workspaceID] = true
	return true
}

func (s *Service) endBecome(workspaceID string) {
	s.mu.Lock()
	delete(s.becoming, workspaceID)
	s.mu.Unlock()
}

// becameRecord is the workspace's own record made from a linked folder's
// report: the look's map, facts, turn, words and ticket, read as the fed path
// reads them. Its plan is Ori's default for the fed catalog (PRD 15, 17).
func (s *Service) becameRecord(ctx context.Context, linked *Record, root string) *Record {
	own := *linked
	own.Link, own.StartedBy = "", ""
	own.BecameFrom = linked.Link
	// The premise is not asked: the report the person pressed from already said
	// what the folder holds, and the plan is shown at once (PRD 16, 17).
	own.CarriedOver, own.KeepsToolbox, own.AsksPremise = true, true, false
	own.State, own.Setup, own.Failure = StateReported, nil, ""
	own.Progress = Progress{Entries: own.Progress.Entries, FoldersLeft: own.Progress.FoldersLeft}
	own.HireFaces, own.HireEdits, own.Hint = nil, nil, ""
	if s.deps.LinkedLead != nil {
		if _, name, ok := s.deps.LinkedLead(own.OwnerUserID, own.WorkspaceID); ok && name != "" {
			own.WorkspaceName = name
		}
	}
	own.RootPolicy = ResolveRootIdentity(root, s.deps.KnownFolderRoot).Policy
	carryLook(&own, linked, s.readiness(ctx, own.OwnerUserID))
	own.ExistingMembers = s.existingMembers(own.WorkspaceID, root, own.Stage, own.Facts)
	return &own
}

// afterBecome is the workspace's own record as the become press would write
// it, without writing anything: what the card plans from before the press, so
// one press can make the folder the work folder and set it up. linked is the
// effective linked record. rename gives the record the names the rename tick
// would: a plan's lines name the workspace and its lead, so the plan shown has
// to be the one built after the rename. false when the workspace may not become
// the folder's or the folder cannot be verified.
func (s *Service) afterBecome(ctx context.Context, linked *Record, rename bool) (*Record, bool) {
	if s.deps.Store == nil || linked == nil || !linked.Linked() || !linked.BecomeOffered {
		return nil, false
	}
	root, err := s.linkedRoot(linked)
	if err != nil {
		return nil, false
	}
	stored, err := s.deps.Store.ReadAt(linked.Key())
	if err != nil {
		return nil, false
	}
	own := s.becameRecord(ctx, stored, root)
	if rename && linked.RenameTo != "" {
		if linked.ManagerTo != "" && own.AgentName == linked.ManagerFrom {
			own.AgentName = linked.ManagerTo
		}
		own.WorkspaceName = linked.RenameTo
	}
	// The workspace has no anchor to read the folder's identity from yet: it is
	// the linked folder's, which the press anchors it on.
	return s.effectiveWith(own, ResolveRootIdentity(root, s.deps.KnownFolderRoot)), true
}

// planAfter is Ori's default plan for the workspace once linked is its work
// folder, with the names the rename tick gives when rename is set; nil when
// the workspace may not become the folder's.
func (s *Service) planAfter(ctx context.Context, linked *Record, rename bool) *Plan {
	own, ok := s.afterBecome(ctx, linked, rename)
	if !ok {
		return nil
	}
	plan := BuildPlan(*own, nil)
	return &plan
}

// PlanAfterBecomeAt is the plan Set it up runs once the linked folder at key
// is the workspace's work folder, for the owner's own choice among its steps
// and their pending hire edits. Nothing is stored or changed: the digest it
// carries is checked again after the press, on the record the press writes.
func (s *Service) PlanAfterBecomeAt(ctx context.Context, userID string, key RecordKey, selected []string, edits map[string]HireEdit, rename bool) (PlanView, error) {
	if key.Link == "" {
		return PlanView{}, ErrWrongState
	}
	rec, err := s.RecordAt(userID, key)
	if err != nil {
		return PlanView{}, err
	}
	if rec.State != StateReported && rec.State != StateKept {
		return PlanView{}, ErrWrongState
	}
	own, ok := s.afterBecome(ctx, rec, rename)
	if !ok {
		return PlanView{}, ErrWrongState
	}
	preview := *own
	if preview.HireEdits, err = s.checkedHireEdits(ctx, preview, selected, edits); err != nil {
		return PlanView{}, err
	}
	return *planViewOf(BuildPlan(preview, selected)), nil
}

// BecomeThenSetUp is the one press of a linked folder's report that shows both
// steps as one plan: it makes the folder the workspace's work folder
// (BecomeLinkedPlace), then starts the plan the card showed for the workspace
// after it (PlanView.After), which req confirms by its digest.
//
// What the host can know beforehand is checked before anything changes: a plan
// that is no longer the one shown, a planned agent that cannot be hired as
// edited, or a ticket that keeps the group or Home step from starting refuses
// the press with the folder still linked. Once the folder is the work folder
// nothing is undone: if setting up then cannot start (a rename that failed
// changed the names the plan uses), the workspace's own report comes back with
// the plan to confirm, on the steps the owner had ticked, and one sentence in
// Notice saying why.
//
// Becoming writes what the folder is to the workspace's Memory, which moves the
// revision a plan that saves rules is stamped with. That is this press's own
// write, not a change to what the owner confirmed: the plan built after it is
// started when it is the plan shown in everything but that stamp.
func (s *Service) BecomeThenSetUp(ctx context.Context, owner string, key RecordKey, rename bool, req SetUpRequest) (View, error) {
	if s == nil || s.deps.Store == nil {
		return View{}, ErrUnavailable
	}
	if key.Link == "" {
		return View{}, ErrWrongState
	}
	// A report that cannot be read or may not become the folder's is refused by
	// the become press below, in its own words.
	shown := ""
	if rec, err := s.RecordAt(owner, key); err == nil && (rec.State == StateReported || rec.State == StateKept) {
		if own, ok := s.afterBecome(ctx, rec, rename); ok {
			preview := *own
			edits, err := s.checkedHireEdits(ctx, preview, req.Selected, req.HireEdits)
			if err != nil {
				return View{}, err
			}
			preview.HireEdits = edits
			plan := BuildPlan(preview, req.Selected)
			if s.legacyHomeChoice(rec, plan) || plan.Digest != req.PlanDigest {
				return View{}, personalassistant.ErrFolderPlanChanged
			}
			if sentence := s.ticketOpen(key.WorkspaceID, plan); sentence != "" {
				return View{}, &Refusal{Code: "ticket_open", Status: http.StatusConflict, Message: sentence}
			}
			if !plan.Runnable {
				return View{}, ErrNothingToSet
			}
			shown = planDigestBeforeMemory(plan)
		}
	}
	became, err := s.BecomeLinkedPlace(ctx, owner, key, rename)
	if err != nil {
		return View{}, err
	}
	if became.State != StateReported {
		// A second press, after the first one started the run.
		return became, nil
	}
	ownKey := RecordKey{WorkspaceID: key.WorkspaceID}
	confirm := req
	if written, ok := s.planWritten(ctx, owner, ownKey, req); ok && shown != "" && planDigestBeforeMemory(written) == shown {
		confirm.PlanDigest = written.Digest
	}
	started, err := s.SetUpAt(ctx, owner, ownKey, confirm)
	if err == nil {
		started.Notice = became.Notice
		return started, nil
	}
	held := "Setting up did not start: review the plan, then press Set it up."
	var refusal *Refusal
	switch {
	case errors.As(err, &refusal) && refusal.Message != "":
		held = refusal.Message
	case errors.Is(err, personalassistant.ErrFolderPlanChanged):
		held = "The plan changed since it was shown: review it, then press Set it up."
	}
	view := became
	if current, viewErr := s.View(ctx, owner, key.WorkspaceID); viewErr == nil {
		view = current
	}
	// The plan to confirm is the owner's own choice of steps, not Ori's default.
	if own, planErr := s.PlanWithHiresAt(ctx, owner, ownKey, req.Selected, req.HireEdits); planErr == nil && len(req.Selected) > 0 {
		view.Plan = &own
	}
	view.Notice = strings.TrimSpace(fmt.Sprintf("%s %s is this workspace's work folder now. %s", became.Notice, became.FolderName, held))
	return view, nil
}

// planWritten is the plan Set it up would build for req on the record at key,
// as it stands now; false when the record cannot be read or req's hire edits
// are refused, which Set it up then says in its own words.
func (s *Service) planWritten(ctx context.Context, owner string, key RecordKey, req SetUpRequest) (Plan, bool) {
	current, err := s.RecordAt(owner, key)
	if err != nil {
		return Plan{}, false
	}
	edits, err := s.checkedHireEdits(ctx, *current, req.Selected, req.HireEdits)
	if err != nil {
		return Plan{}, false
	}
	written := *current
	written.HireEdits = edits
	return BuildPlan(written, req.Selected), true
}

// planDigestBeforeMemory is a plan's digest without the Memory revision its
// rules are stamped with: equal for two plans that confirm the same lines,
// installs, hires, steps and rules, whatever was written to Memory between
// them.
func planDigestBeforeMemory(plan Plan) string {
	plan.RuleRevision = ""
	return planDigest(plan)
}

// carryLook turns a linked look's catalog into the fed path's: the stage the
// facts give, the candidates of an own record (a Home provider included) and
// the search hits the agent ranked, and the agent's words without its plan for
// the linked catalog, so Ori's default plan is shown (PRD 16, 17). own's root
// policy is the folder's, read by the caller; it is never stored.
func carryLook(own, linked *Record, ready folderlook.Readiness) {
	own.Stage = foldermap.StageFor(own.Facts)
	candidates := own.setupCandidates(own.Facts, ready)
	for _, c := range linked.Candidates {
		if c.Required || !c.Ranked {
			continue
		}
		if !containsCandidate(candidates, c.ID) {
			candidates = append(candidates, c)
		}
	}
	if linked.Sections != nil {
		sections := *linked.Sections
		sections.Plan, sections.PlanSteps = "", nil
		own.Sections = &sections
		candidates = applyRanking(candidates, own.Sections)
	}
	own.Candidates = keepShown(candidates)
	own.RootPolicy = ""
}

func containsCandidate(candidates []folderlook.Candidate, id string) bool {
	for _, c := range candidates {
		if c.ID == id {
			return true
		}
	}
	return false
}

// readiness is what the tools a report proposes need right now, for owner.
func (s *Service) readiness(ctx context.Context, owner string) folderlook.Readiness {
	if s.deps.Setups == nil {
		return folderlook.Readiness{}
	}
	return s.deps.Setups.Readiness(ctx, owner)
}

// writeBecame writes the became record as the workspace's own. An own record
// left by a press whose commit never happened (the workspace has no anchor)
// is replaced; any other is refused.
func (s *Service) writeBecame(own *Record) error {
	if existing, err := s.deps.Store.Read(own.WorkspaceID); err == nil {
		if existing.BecameFrom != own.BecameFrom || s.anchored(own.WorkspaceID) {
			return ErrWrongState
		}
		s.dropBecame(own.WorkspaceID)
	} else if !errors.Is(err, ErrNoRecord) {
		return err
	}
	return s.deps.Store.Create(own)
}

// dropBecame removes an own record whose become press did not commit.
func (s *Service) dropBecame(workspaceID string) {
	if err := s.deps.Store.removeOwn(workspaceID); err != nil {
		logger.Warn("Folder agent could not remove an uncommitted became report", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
}

// anchored says the workspace has an anchored folder.
func (s *Service) anchored(workspaceID string) bool {
	root, err := s.deps.Workspaces.AnchorRoot(workspaceID)
	return err == nil && root != ""
}

// staleBecame says an own record was written by a become press whose commit
// never happened: the workspace has no anchored folder.
func (s *Service) staleBecame(rec *Record) bool {
	return rec != nil && !rec.Linked() && rec.BecameFrom != "" && s.deps.Workspaces != nil && !s.anchored(rec.WorkspaceID)
}

// seedHandOff is the new workspace's own report after a hand-off, carried over
// from the look at the link it came from, when the folder is still the one
// that was looked at (PRD 27): no walk, no ticket and no turn, Ori's default
// plan, headed by who looked where (PRD 28, 29). nil when it cannot be carried
// over: the new workspace then looks as it does today.
func (s *Service) seedHandOff(ctx context.Context, held choice, created Created, root, owner, brief string, keepsToolbox bool) *Record {
	if held.linkedFrom.Link == "" {
		return nil
	}
	linked, err := s.deps.Store.ReadAt(held.linkedFrom)
	if err != nil || linked.OwnerUserID != owner || linked.Map == nil || linked.LinkWitness == "" || folderWitness(root) != linked.LinkWitness {
		return nil
	}
	firstWorkspace := linked.WorkspaceName
	if s.deps.LinkedLead != nil {
		if _, name, ok := s.deps.LinkedLead(owner, held.linkedFrom.WorkspaceID); ok && name != "" {
			firstWorkspace = name
		}
	}
	own := *linked
	own.WorkspaceID, own.OwnerUserID = created.ID, owner
	own.Link, own.LinkWitness, own.StartedBy, own.BecameFrom = "", "", "", ""
	own.WorkspaceName, own.AgentName, own.Brief = created.Name, created.AgentName, brief
	// The ticket and the rules the look made are the first workspace's.
	own.TicketID, own.RuleSource, own.NextTicketID, own.NextStarted = "", "", "", false
	own.SeededFrom = &LookSource{WorkspaceName: firstWorkspace, AgentName: linked.AgentName}
	own.CarriedOver, own.KeepsToolbox, own.AsksPremise, own.Premise = true, keepsToolbox, false, nil
	own.State, own.Setup, own.Failure = StateReported, nil, ""
	own.HireFaces, own.HireEdits, own.Hint, own.GoalAnswer = nil, nil, "", ""
	own.Progress = Progress{Entries: linked.Progress.Entries, FoldersLeft: linked.Progress.FoldersLeft}
	own.FedFromHome, own.OriginHomeID, own.InOriginHome, own.GuidedReturn = held.fedFromHome, held.originHomeID, held.inHome, held.guidedReturn
	own.RootPolicy = ResolveRootIdentity(root, s.deps.KnownFolderRoot).Policy
	carryLook(&own, linked, s.readiness(ctx, owner))
	own.ExistingMembers = s.existingMembers(created.ID, root, own.Stage, own.Facts)
	return &own
}

// lookedIn heads a hand-off's report: the look was the first workspace's
// lead's, never the new lead's (PRD 28).
func lookedIn(rec *Record) string {
	if rec == nil || rec.SeededFrom == nil {
		return ""
	}
	return fmt.Sprintf("This is what Ori found when %s looked in %s.", rec.SeededFrom.AgentName, rec.SeededFrom.WorkspaceName)
}

// reshapes says the plan turns the workspace into a group or moves it into a
// Home.
func reshapes(plan Plan) bool {
	for _, step := range plan.Steps {
		if step.Chosen && (step.Kind == folderlook.StepGroup || step.Kind == folderlook.StepHome) {
			return true
		}
	}
	return false
}

// ticketOpen is the sentence that keeps a plan's group or Home step from
// starting while a ticket in the workspace runs or waits for a choice: it names
// the ticket and says to finish or stop it first (PRD 18). "" when the plan
// does not reshape the workspace or no ticket is open.
func (s *Service) ticketOpen(workspaceID string, plan Plan) string {
	if s.deps.OpenTicket == nil || !reshapes(plan) {
		return ""
	}
	title, waiting, ok := s.deps.OpenTicket(workspaceID)
	if !ok {
		return ""
	}
	if strings.TrimSpace(title) == "" {
		title = "A ticket"
	} else {
		title = "“" + title + "”"
	}
	state := "is still running"
	if waiting {
		state = "is waiting for a choice"
	}
	return fmt.Sprintf("%s %s in this workspace. Finish or stop it first, then set this up.", title, state)
}

// becameRootCurrent says the anchor of a workspace that became a folder's place
// is still the folder that was linked and looked at. A fed record has nothing
// to recheck.
func becameRootCurrent(rec *Record, root string) bool {
	return rec.BecameFrom == "" || rec.LinkWitness == "" || folderWitness(root) == rec.LinkWitness
}
