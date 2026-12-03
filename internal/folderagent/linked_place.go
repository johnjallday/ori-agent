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

// linkedSteps is a linked folder's catalog: never the group or Home step, and
// for a folder of many projects the place of its own first and ticked, every
// other step its alternative.
func linkedSteps(rec *Record, facts foldermap.Facts, steps []folderlook.Step) []folderlook.Step {
	dropped := map[string]bool{}
	out := make([]folderlook.Step, 0, len(steps)+1)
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
	n := len(facts.Members)
	noun := "projects"
	if facts.Portfolio != nil {
		n, noun = facts.Portfolio.Count, foldermap.ShapeNoun(facts.Portfolio.Shape, facts.Portfolio.Count)
	} else if n > 0 {
		noun = folderlook.MemberNoun(facts) + "s"
	}
	place := folderlook.Step{
		Handle: HandlePlace, Kind: StepPlace, Name: "a place of its own", Default: true,
		Title: fmt.Sprintf("Give %s a place of its own", folder),
		Why: fmt.Sprintf("%d %s sit in their own folders here. The hire card makes %s a workspace of its own; %s keeps its link.",
			n, noun, folder, workspace),
	}
	for i := range out {
		out[i].Default = false
		if out[i].Kind == folderlook.StepIntegration && place.Excludes == "" {
			place.Excludes = out[i].Handle
			place.Tradeoff = fmt.Sprintf("%s gets its own workspace and lead; %s keeps its link to it.", folder, workspace)
		}
		out[i].Excludes = HandlePlace
		out[i].Tradeoff = fmt.Sprintf("%s stays a linked folder of %s; its %s get no workspace of their own.", folder, workspace, noun)
	}
	return append([]folderlook.Step{place}, out...)
}

// linkedAgentPlanKept says the agent's plan stands for a linked folder: always,
// unless the catalog offers a place of its own and the agent chose another way.
func linkedAgentPlanKept(steps []folderlook.Step, agentOrder []string) bool {
	if len(agentOrder) == 0 || !slices.ContainsFunc(steps, func(s folderlook.Step) bool { return s.Kind == StepPlace }) {
		return true
	}
	return slices.Contains(agentOrder, HandlePlace)
}

// linkedOrder keeps a place of its own alone in a plan: it excludes every
// other step in the report (PRD 25).
func linkedOrder(order []string) []string {
	if slices.Contains(order, HandlePlace) {
		return []string{HandlePlace}
	}
	return order
}

// placeLine is what the place step does, on one line.
func placeLine(rec Record) personalassistant.FolderPlanLine {
	name := "Opens the hire card for " + rec.FolderName
	return personalassistant.FolderPlanLine{Kind: FolderPlanOwnPlace, Name: name, Outcome: name,
		Detail: "Nothing is created until Hire & build. " + rec.WorkspaceName + " keeps its link."}
}

// linkedHandoff is what the main button does for the steps a linked plan
// chose: the hire card for a place of its own, Filing's review for Filing
// alone, else Set it up ("").
func linkedHandoff(steps []folderlook.Step) string {
	chosen, filing := 0, 0
	for _, step := range steps {
		if !step.Chosen {
			continue
		}
		chosen++
		switch step.Kind {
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
	return s.choosePath(ctx, owner, root, choice{linkedFrom: key}), nil
}

// handedOff turns a linked folder's report into its receipt once Hire & build
// made the folder a workspace's own (PRD 28). The link itself is untouched.
func (s *Service) handedOff(key RecordKey, created Created) {
	if key.Link == "" || s.deps.Store == nil {
		return
	}
	now := s.deps.Now().UTC()
	place := &WorkspaceRef{ID: created.ID, Name: created.Name}
	if s.deps.Workspaces != nil {
		place.Route = s.deps.Workspaces.Route(created.ID)
	}
	_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.State != StateReported && r.State != StateKept {
			return ErrWrongState
		}
		line := personalassistant.FolderPlanLine{Kind: FolderPlanOwnPlace, Step: HandlePlace,
			Name: r.FolderName + " has a place of its own", State: personalassistant.FolderLineDone}
		line.Mark(personalassistant.FolderLineDone, "", now)
		r.State = StateSetUp
		r.Setup = &Setup{Stage: StagePlace, Selected: []string{HandlePlace}, Lines: []personalassistant.FolderPlanLine{line},
			Status: personalassistant.FolderSetupDone, StartedAt: now, FinishedAt: now,
			Receipt: (&SetupReceipt{Place: place}).Clean()}
		return nil
	})
}

// placeReceipt says a linked report is the receipt of a hand-off.
func placeReceipt(rec *Record) bool {
	return rec.Setup != nil && rec.Setup.Receipt != nil && rec.Setup.Receipt.Place != nil
}
