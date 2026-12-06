package folderagent

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

func chosenViewHandles(plan *PlanView) []string {
	var out []string
	for _, step := range plan.Steps {
		if step.Chosen {
			out = append(out, step.Handle)
		}
	}
	return out
}

func stepOfKind(plan *PlanView, kind string) (folderlook.Step, bool) {
	for _, step := range plan.Steps {
		if step.Kind == kind {
			return step, true
		}
	}
	return folderlook.Step{}, false
}

func TestLinkedPlace_ManyProjectsOfferTwoExclusiveSteps(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	key := l.link(t, "albums", demo(t))
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	place, ok := stepOfKind(view.Plan, StepPlace)
	tools, hasTools := stepOfKind(view.Plan, folderlook.StepIntegration)
	if !ok || !hasTools || view.Plan.Steps[0].Handle != HandlePlace {
		t.Fatalf("steps = %+v", view.Plan.Steps)
	}
	if place.Title != "Give Ori Music Demo a workspace of its own" || place.Name != "a workspace of its own" || !place.Default || place.Excludes != tools.Handle ||
		tools.Default || tools.Excludes != HandlePlace || tools.Title != "Install REAPER tools and connect them to Ori Music Demo" {
		t.Fatalf("place %+v tools %+v", place, tools)
	}
	if got := chosenViewHandles(view.Plan); !slices.Equal(got, []string{HandlePlace}) || view.Plan.Handoff != HandoffPlace || !view.Plan.Runnable {
		t.Fatalf("default plan chose %v handoff %q", got, view.Plan.Handoff)
	}
	if len(view.Plan.Lines) == 0 || view.Plan.Lines[0].Kind != FolderPlanOwnPlace ||
		view.Plan.Lines[0].Name != "Creates a workspace named Ori Music Demo. You choose its manager next." {
		t.Fatalf("lines = %+v", view.Plan.Lines)
	}
	// The hand-off alone: no become step, and the reason line says why.
	if _, ok := stepOfKind(view.Plan, StepBecome); ok || view.Plan.Become != nil ||
		view.Plan.PlaceReason != "As a linked folder, its 8 songs get no workspaces of their own. In a workspace of its own, they can." {
		t.Fatalf("become %+v reason %q", view.Plan.Become, view.Plan.PlaceReason)
	}
	if len(tools.ExcludesAlso) != 0 || len(place.ExcludesAlso) != 0 {
		t.Fatalf("excludes also: place %v tools %v", place.ExcludesAlso, tools.ExcludesAlso)
	}
	// A place of its own excludes every other step, whatever else is ticked.
	both, err := l.svc.PlanWithHiresAt(t.Context(), "me", key, []string{tools.Handle, HandlePlace}, nil)
	if err != nil || !slices.Equal(both.Selected, []string{HandlePlace}) {
		t.Fatalf("both ticked: %v %v", both.Selected, err)
	}
	// The tools alone are a setup run in this workspace.
	only, err := l.svc.PlanWithHiresAt(t.Context(), "me", key, []string{tools.Handle}, nil)
	if err != nil || !slices.Equal(only.Selected, []string{tools.Handle}) || only.Handoff != "" || !only.Runnable {
		t.Fatalf("tools only: %+v %v", only, err)
	}
	// Set it up never runs a hand-off: only the hire card makes a place.
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{PlanDigest: view.Plan.Digest}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		t.Fatalf("set up of a place = %v", err)
	}
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{Selected: []string{tools.Handle}, PlanDigest: only.Digest}); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	if len(l.setups.runs) != 1 || len(l.setups.runs[0].Candidates) != 1 || l.setups.runs[0].Candidates[0].Kind != folderlook.KindIntegration {
		t.Fatalf("runs = %+v", l.setups.runs)
	}
	l.noWorkspaceWideEffects(t)
}

// An agent that planned the tools here does not untick the place: it stays the
// default, the tools stay its alternative, and the agent's words for the other
// plan are not shown over it (PRD 25).
func TestLinkedPlace_StaysTickedWhenTheAgentPlannedTheTools(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	key := l.link(t, "albums", demo(t))
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Sections = &folderlook.Sections{Plan: "Connect {reaper-tools} first.", PlanSteps: []string{"reaper-tools"}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if got := chosenViewHandles(view.Plan); !slices.Equal(got, []string{HandlePlace}) || view.Plan.Words != "" || view.Plan.Source != PlanByOri ||
		view.Plan.DefaultReason != "" || !strings.HasPrefix(view.Plan.PlaceReason, "As a linked folder, its ") {
		t.Fatalf("plan = %v words %q source %q reason %q / %q", got, view.Plan.Words, view.Plan.Source, view.Plan.DefaultReason, view.Plan.PlaceReason)
	}
	// An agent that planned the place keeps its words.
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Sections = &folderlook.Sections{Plan: "Give it {place}.", PlanSteps: []string{HandlePlace}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	view, _ = l.svc.ViewAt(t.Context(), "me", key)
	if view.Plan.Source != PlanByAgent || view.Plan.Words == "" {
		t.Fatalf("agent's place plan = %q %q", view.Plan.Source, view.Plan.Words)
	}
}

func TestLinkedPlace_NotOfferedWhereTheHireCardIsNot(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	l.svc.deps.ActiveHQ = func(context.Context, string) string { return "" }
	key := l.link(t, "albums", demo(t))
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := stepOfKind(view.Plan, StepPlace); ok {
		t.Fatal("a place of its own was offered without the hire card")
	}
	tools, ok := stepOfKind(view.Plan, folderlook.StepIntegration)
	if !ok || tools.Excludes != "" || view.Plan.Handoff != "" {
		t.Fatalf("tools step = %+v handoff %q", tools, view.Plan.Handoff)
	}
	if _, err := l.svc.ChooseLinkedPlace(t.Context(), "me", key); !errors.Is(err, ErrWrongState) {
		t.Fatalf("hire card opened without the HQ: %v", err)
	}
}

func TestLinkedPlace_HireAndBuildMakesTheReportAReceiptAndKeepsTheLink(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	root := demo(t)
	key := l.link(t, "albums", root)
	// The agent had planned the tools: its words must not end up on the receipt.
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Sections = &folderlook.Sections{Plan: "Connect {reaper-tools} first.", PlanSteps: []string{"reaper-tools"}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	card, err := l.svc.ChooseLinkedPlace(t.Context(), "me", key)
	if err != nil || card == nil || card.FolderName != "Ori Music Demo" || card.Action != "Hire & build" {
		t.Fatalf("card = %+v, %v", card, err)
	}
	// Nothing exists before Hire & build.
	if len(l.ws.created) != 0 {
		t.Fatal("a workspace was created before Hire & build")
	}
	before, _ := l.svc.deps.Store.ReadAt(key)
	// A refused creation leaves the report as it was (PRD 29).
	l.ws.refuse = &Refusal{Code: "folder_owned", Status: http.StatusConflict, Message: "This folder already belongs to Songs."}
	if _, err := l.svc.Start(t.Context(), "me", card.Token, "", Hire{}); err == nil {
		t.Fatal("a refused hire succeeded")
	}
	if after, _ := l.svc.deps.Store.ReadAt(key); after.State != before.State || after.Setup != nil {
		t.Fatalf("a refusal changed the report: %+v", after)
	}
	l.ws.refuse = nil
	card, err = l.svc.ChooseLinkedPlace(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	created, err := l.svc.Start(t.Context(), "me", card.Token, "", Hire{})
	if err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	if len(l.ws.created) != 1 || l.ws.created[0].AnchorPath != root || created.WorkspaceID == "studio" {
		t.Fatalf("created = %+v", l.ws.created)
	}
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if view.State != StateSetUp || view.Setup == nil || view.Setup.Receipt == nil || view.Setup.Receipt.Place == nil ||
		view.Setup.Receipt.Place.ID != created.WorkspaceID || view.Setup.Receipt.Place.Route != "/workspaces/"+created.WorkspaceID ||
		view.StageLine != "Ori Music Demo has a workspace of its own." || len(view.Actions) != 0 ||
		view.Plan.Words != "" || view.Plan.WordsRaw != "" {
		t.Fatalf("receipt view = %+v receipt %+v plan words %q", view, view.Setup, view.Plan.WordsRaw)
	}
	// The link that looked is untouched: still linked, still this record.
	if _, err := l.svc.RecordAt("me", key); err != nil {
		t.Fatalf("the link lost its report: %v", err)
	}
	if _, err := l.svc.ChooseLinkedPlace(t.Context(), "me", key); !errors.Is(err, ErrWrongState) {
		t.Fatalf("a second hand-off opened: %v", err)
	}
}

// looseFiles is a folder of loose files of many kinds with one project inside.
func looseFiles(t *testing.T) string {
	t.Helper()
	var paths []string
	for i, ext := range []string{".pdf", ".png", ".zip", ".csv", ".txt", ".jpg"} {
		for j := range 4 {
			paths = append(paths, fmt.Sprintf("scan-%d-%d%s", i, j, ext))
		}
	}
	paths = append(paths, "Demo Song/Demo Song.rpp")
	return build(t, paths...)
}

func TestLinkedFiling_LooseFilesOfferFilingAndTheProjectsInside(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	root := looseFiles(t)
	key := l.link(t, "loose", root)
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Plan.Steps) != 1 || view.Plan.Steps[0].Kind != folderlook.StepFileCurator || !view.Plan.Steps[0].Chosen || view.Plan.Handoff != HandoffFiling {
		t.Fatalf("loose files plan = %+v handoff %q", view.Plan.Steps, view.Plan.Handoff)
	}
	if _, ok := stepOfKind(view.Plan, StepPlace); ok {
		t.Fatal("loose files were offered a place of their own")
	}
	if view.ProjectHolders == nil || len(view.ProjectHolders.Rows) != 1 || view.ProjectHolders.Rows[0].Name != "Demo Song" || view.ProjectHolders.ReportKey == "" {
		t.Fatalf("projects inside = %+v", view.ProjectHolders)
	}
	row := view.ProjectHolders.Rows[0]
	card, err := l.svc.ChooseProjectHolderAt(t.Context(), "me", key, view.ProjectHolders.ReportKey, row.Index)
	if err != nil || card == nil || card.FolderName != "Demo Song" {
		t.Fatalf("project card = %+v, %v", card, err)
	}
	if len(l.ws.created) != 0 || len(l.setups.runs) != 0 {
		t.Fatal("listing the projects created or ran something")
	}
	if strings.Contains(view.StageLine, "group") {
		t.Fatalf("stage line = %q", view.StageLine)
	}
	l.noWorkspaceWideEffects(t)
	// The card is for the project's own folder, under the linked folder, and
	// it leaves the loose-files report as it was.
	if _, err := l.svc.Start(t.Context(), "me", card.Token, "", Hire{}); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	if len(l.ws.created) != 1 || l.ws.created[0].AnchorPath != filepath.Join(root, "Demo Song") {
		t.Fatalf("created = %+v", l.ws.created)
	}
	if after, _ := l.svc.deps.Store.ReadAt(key); after.State != StateReported {
		t.Fatalf("a project's hire changed the folder's report: %s", after.State)
	}
}
