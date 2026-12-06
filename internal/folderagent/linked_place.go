package folderagent

// What a linked folder's report recommends, by what the folder holds
// (link-folder-look PRD 22–29). One project: its app's tools here. Loose files,
// or the person's own Downloads, Desktop or Documents: Filing, whose button
// opens Filing's own review. Many projects: a place of its own through the
// existing hire card (ticked by default) or the app's tools here, never both.

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

const (
	// HandlePlace and StepPlace name the step that gives a linked folder of
	// many projects a place of its own.
	HandlePlace = "place"
	StepPlace   = "place"
	// FolderPlanOwnPlace is the plan line of that step, and of its receipt
	// (not FolderPlanPlace, the Home stage's placement line).
	FolderPlanOwnPlace = "own_place"
	// StagePlace is the stage a linked folder's receipt names once it has a
	// place of its own.
	StagePlace foldermap.Stage = "place"

	// HandoffPlace and HandoffFiling are what a linked plan's main button does
	// instead of Set it up.
	HandoffPlace  = "place"
	HandoffFiling = "filing"
)

// manyProjects says the fed path would offer a group or a Home here, and the
// folder is not one of loose files (whose projects each get their own hire
// card from the report's Projects inside).
func manyProjects(facts foldermap.Facts) bool {
	stage := foldermap.StageFor(facts)
	return !facts.Dump && (stage == foldermap.StageGroup || stage == foldermap.StageHome)
}

// linkedCandidates are a linked folder's candidates: never a Home provider.
// A folder of loose files is offered Filing only; its projects are listed
// inside the report. A folder of many projects also gets the app's tools for
// the projects it holds most of (the fed path offers them only beside a Home).
func linkedCandidates(candidates []folderlook.Candidate, facts foldermap.Facts, ready folderlook.Readiness, policy folderlook.RootPolicy) []folderlook.Candidate {
	out := withoutHomeProviders(candidates)
	if policy == folderlook.RootOrdinary && facts.Dump {
		return slices.DeleteFunc(out, func(c folderlook.Candidate) bool { return c.Kind != folderlook.KindFileCurator })
	}
	if policy != folderlook.RootOrdinary || !manyProjects(facts) {
		return out
	}
	tools, ok := folderlook.ProjectsTools(facts, ready)
	if !ok || slices.ContainsFunc(out, func(c folderlook.Candidate) bool { return c.ID == tools.ID }) {
		return out
	}
	return append(out, tools)
}

// linkedSteps is a linked folder's catalog: never the group or Home step. For
// a folder of many projects, the workspace becoming its place when it is the
// workspace's only folder, else a place of its own, comes first and ticked; the
// other of the two waits under Other ways, and those two and every other step
// exclude one another (linked-folder-becomes-place PRD 2–4).
func linkedSteps(rec *Record, facts foldermap.Facts, steps []folderlook.Step) []folderlook.Step {
	dropped := map[string]bool{}
	out := make([]folderlook.Step, 0, len(steps)+2)
	for _, step := range steps {
		if step.Kind == folderlook.StepGroup || step.Kind == folderlook.StepHome {
			dropped[step.Handle] = true
			continue
		}
		out = append(out, step)
	}
	for i := range out {
		if dropped[out[i].Excludes] {
			out[i].Excludes, out[i].Tradeoff = "", ""
		}
	}
	if !rec.PlaceOffered || rec.RootPolicy != folderlook.RootOrdinary || !manyProjects(facts) {
		return out
	}
	folder, workspace := rec.FolderName, rec.WorkspaceName
	_, noun := placeCount(facts)
	place := folderlook.Step{
		Handle: HandlePlace, Kind: StepPlace, Name: "a workspace of its own", Default: !rec.BecomeOffered,
		Title: fmt.Sprintf("Give %s a workspace of its own", folder),
		Why:   handOffLine(*rec),
	}
	lead := []folderlook.Step{place}
	if rec.BecomeOffered {
		become := folderlook.Step{
			Handle: HandleBecome, Kind: StepBecome, Name: "this workspace's work folder", Default: true,
			Title:    fmt.Sprintf("Make %s this workspace's work folder", folder),
			Why:      becomeLine(*rec),
			Excludes: HandlePlace,
			Tradeoff: fmt.Sprintf("%s becomes %s's work folder; %s stays in charge.", folder, workspace, rec.AgentName),
		}
		lead[0].Excludes = HandleBecome
		lead[0].Tradeoff = fmt.Sprintf("%s gets its own workspace and lead; %s keeps a read-only link to it.", folder, workspace)
		lead = []folderlook.Step{become, lead[0]}
	}
	handles := make([]string, 0, len(lead)+len(out))
	for _, step := range lead {
		handles = append(handles, step.Handle)
	}
	for i := range out {
		out[i].Default = false
		if out[i].Kind == folderlook.StepIntegration && lead[len(lead)-1].Excludes == "" {
			lead[len(lead)-1].Excludes = out[i].Handle
			lead[len(lead)-1].Tradeoff = fmt.Sprintf("%s gets its own workspace and lead; %s keeps a read-only link to it.", folder, workspace)
		}
		handles = append(handles, out[i].Handle)
		out[i].Excludes = lead[0].Handle
		out[i].ExcludesAlso = handlesBut(handles[:len(lead)], lead[0].Handle)
		out[i].Tradeoff = fmt.Sprintf("%s stays a linked folder of %s; its %s get no workspace of their own.", folder, workspace, noun)
	}
	// Becoming and a place of its own each exclude every other step.
	for i := range lead {
		lead[i].ExcludesAlso = handlesBut(handles, lead[i].Handle, lead[i].Excludes)
	}
	return append(lead, out...)
}

// handlesBut is handles without the ones named, in order; nil when none is left.
func handlesBut(handles []string, but ...string) []string {
	var out []string
	for _, h := range handles {
		if h != "" && !slices.Contains(but, h) {
			out = append(out, h)
		}
	}
	return out
}

// placeCount is how many projects the folder holds and their noun.
func placeCount(facts foldermap.Facts) (int, string) {
	n := len(facts.Members)
	noun := "projects"
	if facts.Portfolio != nil {
		n, noun = facts.Portfolio.Count, foldermap.ShapeNoun(facts.Portfolio.Shape, facts.Portfolio.Count)
	} else if n > 0 {
		noun = folderlook.MemberNoun(facts) + "s"
	}
	return n, noun
}

// placeReason is the one host-written line under the lead agent's sentence
// for a folder of many projects, whether or not the agent's plan is kept
// (PRD 31).
func placeReason(rec Record) string {
	n, noun := placeCount(rec.Facts)
	how := "In a workspace of its own, they can."
	if rec.BecomeOffered {
		how = "As this workspace's work folder, they can."
	}
	return fmt.Sprintf("As a linked folder, its %d %s get no workspaces of their own. %s", n, noun, how)
}

// handOffLine is what a place of its own does, on one line (PRD 32).
func handOffLine(rec Record) string {
	name := rec.PlaceName
	if name == "" {
		name = rec.FolderName
	}
	return fmt.Sprintf("Creates a workspace named %s. You choose its manager next.", name)
}

// agentSteps is the catalog the lead is shown for its turn. Where the
// workspace may become the folder's place, the lead is told of that step only,
// not of a workspace of its own, so its words never recommend a new workspace
// when the step on offer keeps this one (PRD 33). The person still finds the
// hand-off under Other ways.
func agentSteps(rec *Record, steps []folderlook.Step) []folderlook.Step {
	if !rec.Linked() || !rec.BecomeOffered {
		return steps
	}
	out := make([]folderlook.Step, 0, len(steps))
	for _, step := range steps {
		if step.Kind == StepPlace {
			continue
		}
		if step.Excludes == HandlePlace {
			step.Excludes = ""
		}
		step.ExcludesAlso = handlesBut(step.ExcludesAlso, HandlePlace)
		if step.Excludes == "" && len(step.ExcludesAlso) > 0 {
			step.Excludes, step.ExcludesAlso = step.ExcludesAlso[0], step.ExcludesAlso[1:]
		}
		out = append(out, step)
	}
	return out
}

// linkedAgentPlanKept says the agent's plan stands for a linked folder:
// always, unless the catalog offers becoming or a place of its own and the
// agent's plan does not lead with the one on offer first (PRD 33). An agent
// that names that step only to say it left it out, or puts the tools first,
// gets Ori's default plan instead; its words are not shown over it.
func linkedAgentPlanKept(steps []folderlook.Step, agentOrder []string) bool {
	if len(agentOrder) == 0 {
		return true
	}
	for _, step := range steps {
		if step.Kind == StepBecome || step.Kind == StepPlace {
			return agentOrder[0] == step.Handle
		}
	}
	return true
}

// linkedOrder keeps becoming, else a place of its own, alone in a plan: each
// excludes every other step in the report (PRD 4).
func linkedOrder(order []string) []string {
	for _, alone := range []string{HandleBecome, HandlePlace} {
		if slices.Contains(order, alone) {
			return []string{alone}
		}
	}
	return order
}

// placeLine is what the place step does, on one line.
func placeLine(rec Record) personalassistant.FolderPlanLine {
	name := handOffLine(rec)
	return personalassistant.FolderPlanLine{Kind: FolderPlanOwnPlace, Name: name, Outcome: name}
}

// becomePlanLine is what the become step does, on one line.
func becomePlanLine(rec Record) personalassistant.FolderPlanLine {
	name := becomeLine(rec)
	return personalassistant.FolderPlanLine{Kind: FolderPlanBecome, Name: name, Outcome: name}
}

// linkedHandoff is what the main button does for the steps a linked plan
// chose: the become press, the hire card for a place of its own, Filing's
// review for Filing alone, else Set it up ("").
func linkedHandoff(steps []folderlook.Step) string {
	chosen, filing := 0, 0
	for _, step := range steps {
		if !step.Chosen {
			continue
		}
		chosen++
		switch step.Kind {
		case StepBecome:
			return HandoffBecome
		case StepPlace:
			return HandoffPlace
		case folderlook.StepFileCurator:
			filing++
		}
	}
	if chosen > 0 && filing == chosen {
		return HandoffFiling
	}
	return ""
}

// placeOffered says a place of its own may be offered for this linked folder
// now: it holds many projects, and the hire card is available to the owner.
func (s *Service) placeOffered(rec *Record, facts foldermap.Facts) bool {
	if !rec.Linked() || s.deps.Folders == nil || !manyProjects(facts) {
		return false
	}
	return s.deps.ActiveHQ == nil || s.deps.ActiveHQ(context.Background(), rec.OwnerUserID) != ""
}

// ChooseLinkedPlace opens the existing hire card for a linked folder of many
// projects (PRD 26). Nothing is created here: the card's Hire & build does
// that through Start, which then turns this report into a receipt. The browser
// names only the report; the folder is the host's.
func (s *Service) ChooseLinkedPlace(ctx context.Context, owner string, key RecordKey) (*Chosen, error) {
	rec, err := s.RecordAt(owner, key)
	if err != nil {
		return nil, err
	}
	if !rec.Linked() || (rec.State != StateReported && rec.State != StateKept) || !rec.PlaceOffered {
		return nil, ErrWrongState
	}
	root, err := s.linkedRoot(rec)
	if err != nil {
		return nil, &Refusal{Code: "folder_unavailable", Status: http.StatusConflict,
			Message: "This folder could not be verified. Look further to check it again. Nothing was created."}
	}
	held := choice{linkedFrom: key, writeOffered: rec.LinkWritable}
	card := s.choosePath(ctx, owner, root, held)
	// The current lead stays with the workspace that keeps its work: it is
	// listed among the owner's agents, never preselected (PRD 21).
	if card.Hire != nil && strings.EqualFold(card.Hire.Existing, rec.AgentName) {
		card.Hire.Existing = ""
	}
	if rec.LinkWritable {
		card.Write = &WriteOffer{Folder: rec.FolderName,
			Line: "Let its agents change files in " + rec.FolderName,
			Off:  "After this, no agent can change files in " + rec.FolderName + "."}
	}
	return card, nil
}

// handedOff turns a linked folder's report into its receipt once Hire & build
// made the folder a workspace's own (link-folder-look PRD 28), and makes the
// link read only: no workspace keeps write access to a folder another
// workspace is anchored on (linked-folder-becomes-place PRD 23–25). A link
// that cannot be narrowed stays, and the receipt says it is still writable.
func (s *Service) handedOff(ctx context.Context, key RecordKey, created Created) {
	if key.Link == "" || s.deps.Store == nil {
		return
	}
	now := s.deps.Now().UTC()
	place := &WorkspaceRef{ID: created.ID, Name: created.Name}
	if s.deps.Workspaces != nil {
		place.Route = s.deps.Workspaces.Route(created.ID)
	}
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil || (rec.State != StateReported && rec.State != StateKept) {
		return
	}
	link := PlaceLinkWritable
	if s.deps.Places != nil && s.deps.Places.NarrowLink(ctx, rec.OwnerUserID, key.WorkspaceID, key.Link) {
		link = PlaceLinkReadOnly
	}
	_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.State != StateReported && r.State != StateKept {
			return ErrWrongState
		}
		line := personalassistant.FolderPlanLine{Kind: FolderPlanOwnPlace, Step: HandlePlace,
			Name: r.FolderName + " has a workspace of its own", State: personalassistant.FolderLineDone}
		line.Mark(personalassistant.FolderLineDone, "", now)
		r.State = StateSetUp
		r.Setup = &Setup{Stage: StagePlace, Selected: []string{HandlePlace}, Lines: []personalassistant.FolderPlanLine{line},
			Status: personalassistant.FolderSetupDone, StartedAt: now, FinishedAt: now,
			Receipt: (&SetupReceipt{Place: place, PlaceLink: link}).Clean()}
		return nil
	})
}

// placeReceipt says a linked report is the receipt of a hand-off.
func placeReceipt(rec *Record) bool {
	return rec.Setup != nil && rec.Setup.Receipt != nil && rec.Setup.Receipt.Place != nil
}
