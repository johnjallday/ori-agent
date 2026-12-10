package folderagent

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// fakePlaces stands in for the host's side of becoming: what the folder may
// become, and the commit, which anchors the workspace on the folder.
type fakePlaces struct {
	mu      sync.Mutex
	ws      *fakeWorkspaces
	check   PlaceCheck
	refuse  error
	became  []BecomeRequest
	asked   []string // renameTo of each check
	renamed []RenameRequest
	rename  *RenameResult // what Rename answers; nil renames as asked
	// The hand-off: workspaces given write access, links narrowed.
	granted     []string
	grantErr    error
	narrowed    []string
	narrowFails bool
}

func (p *fakePlaces) PlaceCheck(owner, id, link, renameTo string) PlaceCheck {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.asked = append(p.asked, renameTo)
	check := p.check
	if renameTo == "" {
		check.ManagerFrom, check.ManagerTo = "", ""
	}
	return check
}

func (p *fakePlaces) Become(_ context.Context, req BecomeRequest) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.refuse != nil {
		return p.refuse
	}
	p.became = append(p.became, req)
	p.ws.mu.Lock()
	p.ws.anchors[req.WorkspaceID] = req.Root
	p.ws.mu.Unlock()
	return nil
}

func (p *fakePlaces) Rename(_ context.Context, req RenameRequest) RenameResult {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.renamed = append(p.renamed, req)
	if p.rename != nil {
		return *p.rename
	}
	return RenameResult{WorkspaceName: req.Name, ManagerName: req.ManagerTo}
}

func (p *fakePlaces) GrantAnchorWrite(_ context.Context, owner, id string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.grantErr != nil {
		return p.grantErr
	}
	p.granted = append(p.granted, id)
	return nil
}

func (p *fakePlaces) NarrowLink(_ context.Context, owner, id, link string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.narrowed = append(p.narrowed, id+"/"+link)
	return !p.narrowFails
}

func (p *fakePlaces) set(fn func()) { p.mu.Lock(); fn(); p.mu.Unlock() }

func (p *fakePlaces) count() int { p.mu.Lock(); defer p.mu.Unlock(); return len(p.became) }

type becomeHarness struct {
	*linkedHarness
	places *fakePlaces
	root   string
	key    RecordKey
}

// newBecomeHarness links demo's eight songs as the only folder of "Studio",
// led by its own default-named Manager, through a writable link.
func newBecomeHarness(t *testing.T) *becomeHarness {
	t.Helper()
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{}
	places := &fakePlaces{ws: l.ws, check: PlaceCheck{Become: true, Writable: true, ManagerFrom: "Studio Manager", ManagerTo: "Ori Music Demo Manager"}}
	l.svc.deps.Places = places
	root := demo(t)
	key := l.link(t, "albums", root)
	return &becomeHarness{linkedHarness: l, places: places, root: root, key: key}
}

func TestBecome_OnlyFolderOffersBecomeFirstWithTheHandOffUnderOtherWays(t *testing.T) {
	b := newBecomeHarness(t)
	view, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	become, ok := stepOfKind(view.Plan, StepBecome)
	place, hasPlace := stepOfKind(view.Plan, StepPlace)
	tools, hasTools := stepOfKind(view.Plan, folderlook.StepIntegration)
	if !ok || !hasPlace || !hasTools || view.Plan.Steps[0].Handle != HandleBecome {
		t.Fatalf("steps = %+v", view.Plan.Steps)
	}
	if become.Title != "Make Ori Music Demo this workspace's work folder" || become.Name != "this workspace's work folder" ||
		become.Tradeoff != "Ori Music Demo becomes Studio's work folder; Studio Manager stays in charge." || place.Title != "Give Ori Music Demo a workspace of its own" || !become.Default || place.Default || tools.Default {
		t.Fatalf("become %+v place %+v", become, place)
	}
	// Becoming, the hand-off and the tools exclude one another.
	if become.Excludes != HandlePlace || !slices.Contains(become.ExcludesAlso, tools.Handle) ||
		place.Excludes != HandleBecome || !slices.Contains(place.ExcludesAlso, tools.Handle) ||
		tools.Excludes != HandleBecome || !slices.Equal(tools.ExcludesAlso, []string{HandlePlace}) {
		t.Fatalf("excludes: become %s %v place %s %v tools %s %v", become.Excludes, become.ExcludesAlso,
			place.Excludes, place.ExcludesAlso, tools.Excludes, tools.ExcludesAlso)
	}
	if got := chosenViewHandles(view.Plan); !slices.Equal(got, []string{HandleBecome}) || view.Plan.Handoff != HandoffBecome {
		t.Fatalf("default plan chose %v handoff %q", got, view.Plan.Handoff)
	}
	const line = "Studio Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still change files in it."
	if len(view.Plan.Lines) == 0 || view.Plan.Lines[0].Kind != FolderPlanBecome || view.Plan.Lines[0].Name != line {
		t.Fatalf("lines = %+v", view.Plan.Lines)
	}
	if view.Plan.PlaceReason != "As a linked folder, its 8 songs get no workspaces of their own. As this workspace's work folder, they can." {
		t.Fatalf("reason = %q", view.Plan.PlaceReason)
	}
	if view.Plan.Become == nil || *view.Plan.Become != (BecomeOffer{Workspace: "Studio", RenameTo: "Ori Music Demo",
		ManagerFrom: "Studio Manager", ManagerTo: "Ori Music Demo Manager", Lead: "Studio Manager", Writable: true}) {
		t.Fatalf("become offer = %+v", view.Plan.Become)
	}
	if p := view.Plan.Picture; p == nil || *p != (PlacePicture{Folder: "Ori Music Demo", Count: 8, Noun: "songs", Workspace: "Studio",
		Becomes: true, NewName: "Ori Music Demo"}) {
		t.Fatalf("picture = %+v", view.Plan.Picture)
	}
	alternatives := make([]string, 0, len(view.Plan.Alternatives))
	for _, a := range view.Plan.Alternatives {
		alternatives = append(alternatives, a.Step)
	}
	if !slices.Equal(alternatives, []string{HandlePlace, tools.Handle}) {
		t.Fatalf("other ways = %v", alternatives)
	}
	// Ticking the hand-off unticks becoming; becoming moves under Other ways.
	handOff, err := b.svc.PlanWithHiresAt(t.Context(), "me", b.key, []string{HandlePlace}, nil)
	if err != nil || !slices.Equal(handOff.Selected, []string{HandlePlace}) || handOff.Handoff != HandoffPlace ||
		len(handOff.Alternatives) != 2 || handOff.Alternatives[0].Step != HandleBecome {
		t.Fatalf("hand-off plan = %+v %v", handOff, err)
	}
	if handOff.Lines[0].Name != "Creates a workspace named Ori Music Demo. You choose its manager next." {
		t.Fatalf("hand-off line = %q", handOff.Lines[0].Name)
	}
	// A forged selection of all three keeps becoming alone.
	all, err := b.svc.PlanWithHiresAt(t.Context(), "me", b.key, []string{tools.Handle, HandlePlace, HandleBecome}, nil)
	if err != nil || !slices.Equal(all.Selected, []string{HandleBecome}) {
		t.Fatalf("all ticked: %v %v", all.Selected, err)
	}
	// No surface reads "hire card" (PRD 30).
	for _, text := range []string{become.Title, become.Why, place.Title, place.Why, place.Tradeoff, become.Tradeoff, view.Plan.PlaceReason, line} {
		if strings.Contains(strings.ToLower(text), "hire card") {
			t.Fatalf("%q names the hire card", text)
		}
	}
	// Set it up never becomes: only the become press does.
	if _, err := b.svc.SetUpAt(t.Context(), "me", b.key, SetUpRequest{PlanDigest: view.Plan.Digest}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		t.Fatalf("set up of becoming = %v", err)
	}
}

// The lead is told only the place step on offer, with everything it cannot
// run with; an agent plan that does not lead with becoming is not shown over
// it (PRD 33). Seen in the demo: "Connect {reaper-tools} first. Then use a
// place of its own… {become} can't run with the tools, so I left it out."
func TestBecome_TheLeadIsToldBecomingOnlyAndItsPlanMustLeadWithIt(t *testing.T) {
	b := newBecomeHarness(t)
	rec, err := b.svc.RecordAt("me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	steps := agentSteps(rec, rec.steps(rec.Facts, rec.Candidates))
	if _, ok := findStep(steps, StepPlace); ok {
		t.Fatalf("the lead was shown the hand-off: %+v", steps)
	}
	become, ok := findStep(steps, StepBecome)
	tools, hasTools := findStep(steps, folderlook.StepIntegration)
	if !ok || !hasTools || become.Excludes != tools.Handle || tools.Excludes != HandleBecome || len(tools.ExcludesAlso) != 0 {
		t.Fatalf("become %+v tools %+v", become, tools)
	}
	reference := folderlook.BuildReference(folderlook.ReferenceInput{FolderName: rec.FolderName, Map: rec.Map, Facts: rec.Facts, Steps: steps, Policy: rec.RootPolicy})
	if !strings.Contains(reference, "[become] · Make Ori Music Demo this workspace's work folder") ||
		!strings.Contains(reference, "cannot run together with ["+tools.Handle+"]") || strings.Contains(reference, "[place]") {
		t.Fatalf("reference:\n%s", reference)
	}
	// The demo's plan: tools first, the hand-off, becoming named only as left out.
	if _, err := b.svc.deps.Store.UpdateAt(b.key, func(r *Record) error {
		r.Sections = &folderlook.Sections{Plan: "Connect {" + tools.Handle + "} first. Then {place}. {become} was left out.",
			PlanSteps: []string{tools.Handle, HandlePlace, HandleBecome}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	view, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	if got := chosenViewHandles(view.Plan); !slices.Equal(got, []string{HandleBecome}) || view.Plan.Source != PlanByOri ||
		view.Plan.Words != "" || view.Plan.Excluded != "" || view.Plan.Handoff != HandoffBecome {
		t.Fatalf("plan = %v source %q words %q excluded %q", got, view.Plan.Source, view.Plan.Words, view.Plan.Excluded)
	}
	// An agent that leads with becoming keeps its words.
	if _, err := b.svc.deps.Store.UpdateAt(b.key, func(r *Record) error {
		r.Sections = &folderlook.Sections{Plan: "Make it {become}.", PlanSteps: []string{HandleBecome}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	view, _ = b.svc.ViewAt(t.Context(), "me", b.key)
	if view.Plan.Source != PlanByAgent || view.Plan.Words == "" || view.Plan.Handoff != HandoffBecome {
		t.Fatalf("agent's becoming plan = %q %q %q", view.Plan.Source, view.Plan.Words, view.Plan.Handoff)
	}
}

func findStep(steps []folderlook.Step, kind string) (folderlook.Step, bool) {
	for _, step := range steps {
		if step.Kind == kind {
			return step, true
		}
	}
	return folderlook.Step{}, false
}

func TestBecome_ReadOnlyLinkSaysAgentsCanOnlyReadIt(t *testing.T) {
	b := newBecomeHarness(t)
	b.places.set(func() { b.places.check.Writable = false })
	view, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(view.Plan.Lines[0].Name, "Agents can still only read it.") {
		t.Fatalf("line = %q", view.Plan.Lines[0].Name)
	}
}

func TestBecome_PressMakesTheReportTheWorkspacesOwnWithNoSecondLook(t *testing.T) {
	b := newBecomeHarness(t)
	opened := len(b.tickets.opened)
	stored, _ := b.svc.deps.Store.ReadAt(b.key)
	view, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
	if err != nil {
		t.Fatal(err)
	}
	if b.places.count() != 1 {
		t.Fatalf("became = %+v", b.places.became)
	}
	req := b.places.became[0]
	if req != (BecomeRequest{Owner: "me", WorkspaceID: "studio", Link: "albums", Root: b.root, Witness: stored.LinkWitness, Lead: "Studio Manager"}) {
		t.Fatalf("become request = %+v", req)
	}
	// The linked report is gone; the workspace's own report is the fed one.
	if _, err := b.svc.deps.Store.ReadAt(b.key); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("linked record = %v", err)
	}
	if got := b.svc.Linked(t.Context(), "me", "studio"); len(got) != 0 {
		t.Fatalf("linked views = %+v", got)
	}
	own, err := b.svc.deps.Store.Read("studio")
	if err != nil {
		t.Fatal(err)
	}
	if own.Link != "" || own.BecameFrom != "albums" || !own.CarriedOver || !own.KeepsToolbox || own.AsksPremise ||
		own.LinkWitness != stored.LinkWitness || own.TicketID != stored.TicketID || own.State != StateReported || own.Map == nil {
		t.Fatalf("own record = %+v", own)
	}
	if view.Link != "" || view.WorkspaceID != "studio" || view.State != StateReported || view.Plan == nil {
		t.Fatalf("view = %+v", view)
	}
	// The fed path's steps, Ori's default plan, at once.
	if _, ok := stepOfKind(view.Plan, StepBecome); ok {
		t.Fatal("the became report still offers becoming")
	}
	if _, ok := stepOfKind(view.Plan, StepPlace); ok {
		t.Fatal("the became report still offers a place of its own")
	}
	if !slices.ContainsFunc(view.Plan.Steps, func(s folderlook.Step) bool {
		return s.Kind == folderlook.StepGroup || s.Kind == folderlook.StepHome
	}) {
		t.Fatalf("fed steps = %+v", view.Plan.Steps)
	}
	if view.Plan.Source != PlanByOri || view.Plan.DefaultReason != "This is Ori's default plan. Ask Studio Manager to look, and it makes its own." {
		t.Fatalf("source %q reason %q", view.Plan.Source, view.Plan.DefaultReason)
	}
	// No second walk, ticket, turn or pin.
	if len(b.tickets.opened) != opened || b.svc.Running("studio") || b.pins.calls.Load() != 0 {
		t.Fatalf("tickets %v running %v pins %d", b.tickets.opened, b.svc.Running("studio"), b.pins.calls.Load())
	}
	if len(b.setups.runs) != 0 || len(b.ws.created) != 0 {
		t.Fatalf("runs %v created %v", b.setups.runs, b.ws.created)
	}
	// The Map and Needs you see the workspace's own report.
	if views := b.svc.List(t.Context(), "me"); len(views) != 1 || views[0].WorkspaceID != "studio" || views[0].Link != "" {
		t.Fatalf("list = %+v", views)
	}
	// A second press, from another window, gets the same report and commits
	// nothing more.
	again, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
	if err != nil || again.WorkspaceID != "studio" || again.Link != "" || b.places.count() != 1 {
		t.Fatalf("second press = %+v %v became %d", again, err, b.places.count())
	}
}

// 1.0 (a): the became report offers what feeding the same folder offers: the
// same stage, the same steps and Ori's default plan over them, and the premise
// question (PRD 11, 15).
func TestBecome_OffersWhatFeedingTheFolderOffers(t *testing.T) {
	b := newBecomeHarness(t)
	became, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
	if err != nil {
		t.Fatal(err)
	}
	h := newHarness(t, b.root)
	started := h.start(t, "")
	view, err := h.svc.View(t.Context(), "u1", started.WorkspaceID)
	if err != nil || view.Plan == nil {
		t.Fatalf("fed view = %+v %v", view, err)
	}
	kinds := func(plan *PlanView) []string {
		var out []string
		for _, step := range plan.Steps {
			out = append(out, step.Kind+":"+step.Handle+":"+map[bool]string{true: "chosen", false: ""}[step.Chosen])
		}
		return out
	}
	if view.Stage != became.Stage || !slices.Equal(kinds(view.Plan), kinds(became.Plan)) {
		t.Fatalf("fed %s %v\nbecame %s %v", view.Stage, kinds(view.Plan), became.Stage, kinds(became.Plan))
	}
	// The fed report asks what the folder is first; the became one does not ask
	// again what its first report said, and shows the plan at once (PRD 16, 17).
	if view.Premise == nil || became.Premise != nil {
		t.Fatalf("premise: fed %+v became %+v", view.Premise, became.Premise)
	}
}

// Two windows press at once: one commit, and both end on the became report or
// a refusal, never a second anchor or a lost record.
func TestBecome_TwoPressesAtOnceCommitOnce(t *testing.T) {
	b := newBecomeHarness(t)
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
		}()
	}
	wg.Wait()
	if b.places.count() != 1 {
		t.Fatalf("commits = %d (errs %v)", b.places.count(), errs)
	}
	for _, err := range errs {
		if err != nil && !errors.Is(err, ErrWrongState) {
			t.Fatalf("press = %v", err)
		}
	}
	if own, err := b.svc.Record("me", "studio"); err != nil || own.BecameFrom != "albums" {
		t.Fatalf("own = %+v %v", own, err)
	}
}

func TestBecome_ASecondFolderLinkedBeforeThePressRedrawsTheHandOff(t *testing.T) {
	b := newBecomeHarness(t)
	if view, _ := b.svc.ViewAt(t.Context(), "me", b.key); view.Plan.Handoff != HandoffBecome {
		t.Fatalf("handoff = %q", view.Plan.Handoff)
	}
	// A second folder linked between the report and the press.
	b.places.set(func() { b.places.check.Become = false })
	if _, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false); !errors.Is(err, ErrBecomeChanged) {
		t.Fatalf("press = %v", err)
	}
	if b.places.count() != 0 {
		t.Fatal("the press committed")
	}
	if _, err := b.svc.deps.Store.Read("studio"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("own record = %v", err)
	}
	view, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	if view.Plan.Handoff != HandoffPlace || view.Plan.Become != nil || view.Plan.Steps[0].Handle != HandlePlace {
		t.Fatalf("redrawn plan = %+v", view.Plan)
	}
}

func TestBecome_ARefusedCommitLeavesTheReportAndTheWorkspace(t *testing.T) {
	b := newBecomeHarness(t)
	b.places.set(func() {
		b.places.refuse = &Refusal{Code: "anchor_already_owned", Status: http.StatusConflict, Message: "This folder already belongs to the workspace \"Songs\"."}
	})
	_, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, true)
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "anchor_already_owned" {
		t.Fatalf("press = %v", err)
	}
	if _, err := b.svc.deps.Store.Read("studio"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("own record left behind: %v", err)
	}
	if rec, err := b.svc.deps.Store.ReadAt(b.key); err != nil || rec.State != StateReported {
		t.Fatalf("linked report = %+v %v", rec, err)
	}
	if b.ws.anchors["studio"] != "" {
		t.Fatal("the workspace was anchored")
	}
}

func TestBecome_AFolderNoLongerTheOneLinkedIsRefused(t *testing.T) {
	b := newBecomeHarness(t)
	b.host.set(func() { b.host.witness["albums"] = "another-folder" })
	_, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "folder_unavailable" || b.places.count() != 0 {
		t.Fatalf("press = %v became %d", err, b.places.count())
	}
	// The lead changed: refused the same way.
	b.host.set(func() { delete(b.host.witness, "albums"); b.host.lead = "Someone Else" })
	if _, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false); err == nil || b.places.count() != 0 {
		t.Fatalf("press with another lead = %v", err)
	}
}

// A press that wrote its own record and stopped before the commit leaves no
// report that claims the folder; the linked report stands and the next press
// replaces it.
func TestBecome_AnUncommittedOwnRecordIsNoRecordAndIsReplaced(t *testing.T) {
	b := newBecomeHarness(t)
	stored, _ := b.svc.deps.Store.ReadAt(b.key)
	stale := *stored
	stale.Link, stale.BecameFrom = "", "albums"
	if err := b.svc.deps.Store.Create(&stale); err != nil {
		t.Fatal(err)
	}
	if _, err := b.svc.Record("me", "studio"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("stale own record = %v", err)
	}
	if views := b.svc.List(t.Context(), "me"); len(views) != 0 {
		t.Fatalf("list = %+v", views)
	}
	if _, err := b.svc.ViewAt(t.Context(), "me", b.key); err != nil {
		t.Fatalf("linked report = %v", err)
	}
	if _, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false); err != nil {
		t.Fatal(err)
	}
	if own, err := b.svc.Record("me", "studio"); err != nil || !own.CarriedOver {
		t.Fatalf("own = %+v %v", own, err)
	}
}

// The rename tick: the workspace takes the folder's name and its own
// default-named Manager follows; the record names both (PRD 8, 13).
func TestBecome_RenameTickRenamesTheWorkspaceAndItsManager(t *testing.T) {
	b := newBecomeHarness(t)
	view, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.places.renamed) != 1 || b.places.renamed[0] != (RenameRequest{Owner: "me", WorkspaceID: "studio",
		Name: "Ori Music Demo", ManagerFrom: "Studio Manager", ManagerTo: "Ori Music Demo Manager"}) {
		t.Fatalf("renamed = %+v", b.places.renamed)
	}
	own, _ := b.svc.deps.Store.Read("studio")
	if own.WorkspaceName != "Ori Music Demo" || own.AgentName != "Ori Music Demo Manager" || view.Notice != "" {
		t.Fatalf("own %q %q notice %q", own.WorkspaceName, own.AgentName, view.Notice)
	}
}

func TestBecome_NoRenameWithoutTheTickOrWhenTheNamesAreEqual(t *testing.T) {
	b := newBecomeHarness(t)
	if _, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false); err != nil {
		t.Fatal(err)
	}
	if len(b.places.renamed) != 0 {
		t.Fatalf("renamed without the tick: %+v", b.places.renamed)
	}
	// A workspace already named after the folder is offered no tick.
	b2 := newBecomeHarness(t)
	b2.ws.taken["Ori Music Demo"] = true // another workspace has the name: the next free one
	view, _ := b2.svc.ViewAt(t.Context(), "me", b2.key)
	if view.Plan.Become == nil || view.Plan.Become.RenameTo != "Ori Music Demo 2" {
		t.Fatalf("next free name = %+v", view.Plan.Become)
	}
	if got := b2.svc.renameTarget(t.Context(), "Ori Music Demo 2", "Ori Music Demo"); got != "" {
		t.Fatalf("equal names offered %q", got)
	}
}

// A failed rename keeps the commit: the folder stays the place, the old name
// stays, and the card says which in one sentence (PRD 14).
func TestBecome_AFailedRenameIsSaidAndNothingIsRolledBack(t *testing.T) {
	b := newBecomeHarness(t)
	b.places.set(func() {
		b.places.rename = &RenameResult{WorkspaceName: "Ori Music Demo", Failed: "Studio Manager kept its name: Ori could not rename it. Rename it in Settings if you want to."}
	})
	view, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, true)
	if err != nil {
		t.Fatal(err)
	}
	own, _ := b.svc.deps.Store.Read("studio")
	if !strings.HasPrefix(view.Notice, "Studio Manager kept its name") || own.WorkspaceName != "Ori Music Demo" || own.AgentName != "Studio Manager" ||
		b.places.count() != 1 || own.BecameFrom != "albums" {
		t.Fatalf("notice %q own %q %q", view.Notice, own.WorkspaceName, own.AgentName)
	}
}

// The group and Home steps never start while a ticket runs or waits for a
// choice: the report names the ticket and Set it up is refused before anything
// runs (PRD 18). A workspace nested too deep is not offered the group step.
func TestBecome_GroupAndHomeStepsWaitForAnOpenTicket(t *testing.T) {
	b := newBecomeHarness(t)
	open := true
	b.svc.deps.OpenTicket = func(string) (string, bool, bool) { return "Mix the bridge", false, open }
	if _, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false); err != nil {
		t.Fatal(err)
	}
	view, _ := b.svc.View(t.Context(), "me", "studio")
	if !reshapesView(view.Plan) {
		t.Fatalf("default plan does not reshape: %+v", view.Plan.Steps)
	}
	const sentence = "“Mix the bridge” is still running in this workspace. Finish or stop it first, then set this up."
	if view.TicketOpen != sentence {
		t.Fatalf("ticket line = %q", view.TicketOpen)
	}
	_, err := b.svc.SetUp(t.Context(), "me", "studio", SetUpRequest{PlanDigest: view.Plan.Digest})
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "ticket_open" || refusal.Message != sentence {
		t.Fatalf("set up with a ticket open = %v", err)
	}
	if own, _ := b.svc.deps.Store.Read("studio"); own.State != StateReported || len(b.setups.runs) != 0 {
		t.Fatalf("state %s runs %d", own.State, len(b.setups.runs))
	}
	open = false
	view, _ = b.svc.View(t.Context(), "me", "studio")
	if view.TicketOpen != "" {
		t.Fatalf("ticket line after = %q", view.TicketOpen)
	}
	// Nested too deep: no group step.
	if _, ok := stepOfKind(view.Plan, folderlook.StepGroup); !ok {
		t.Fatalf("no group step to withhold: %+v", view.Plan.Steps)
	}
	b.svc.deps.GroupAllowed = func(string) bool { return false }
	view, _ = b.svc.View(t.Context(), "me", "studio")
	if _, ok := stepOfKind(view.Plan, folderlook.StepGroup); ok {
		t.Fatal("a workspace nested too deep was offered the group step")
	}
}

func planLineNames(plan *PlanView) string {
	names := make([]string, 0, len(plan.Lines))
	for _, line := range plan.Lines {
		names = append(names, line.Name)
	}
	return strings.Join(names, "|")
}

// The report shows both steps as one plan: beside the become step it carries
// the plan Set it up runs once the folder is the work folder, with the names
// the rename tick gives, and nothing is stored or changed to work it out. That
// plan is the one the press then writes, digest and all.
func TestBecome_TheReportCarriesThePlanThatFollows(t *testing.T) {
	b := newBecomeHarness(t)
	view, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil {
		t.Fatal(err)
	}
	after := view.Plan.After
	if view.Plan.Handoff != HandoffBecome || after == nil {
		t.Fatalf("handoff %q after %+v", view.Plan.Handoff, after)
	}
	// The fed catalog: the Home by default for a folder of songs, the group as
	// the other shape, the tools with either; no become or hand-off step.
	home, hasHome := stepOfKind(after, folderlook.StepHome)
	group, hasGroup := stepOfKind(after, folderlook.StepGroup)
	tools, hasTools := stepOfKind(after, folderlook.StepIntegration)
	if !hasHome || !hasGroup || !hasTools || !home.Chosen || !home.Default || group.Chosen || !tools.Chosen {
		t.Fatalf("steps after = %+v", after.Steps)
	}
	if _, ok := stepOfKind(after, StepBecome); ok {
		t.Fatal("the plan after becoming offers becoming")
	}
	if after.Handoff != "" || after.After != nil || !after.Runnable || after.Source != PlanByOri {
		t.Fatalf("after: handoff %q nested %v runnable %v source %q", after.Handoff, after.After != nil, after.Runnable, after.Source)
	}
	// The rename tick starts ticked: the lines name the workspace as renamed.
	lines := planLineNames(after)
	if !strings.Contains(lines, "Places Ori Music Demo inside your Music Production Base") || strings.Contains(lines, "Studio") {
		t.Fatalf("lines after = %s", lines)
	}
	if after.DefaultReason != "This is Ori's default plan. Ask Ori Music Demo Manager to look, and it makes its own." {
		t.Fatalf("reason after = %q", after.DefaultReason)
	}
	// Nothing was written to show it.
	if b.places.count() != 0 || len(b.places.renamed) != 0 || len(b.setups.runs) != 0 {
		t.Fatalf("became %d renamed %d runs %d", b.places.count(), len(b.places.renamed), len(b.setups.runs))
	}
	if _, err := b.svc.deps.Store.Read("studio"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("own record before the press = %v", err)
	}
	if _, err := b.svc.deps.Store.ReadAt(b.key); err != nil {
		t.Fatalf("linked record = %v", err)
	}

	// The owner's own choice among its steps, and the tick left off.
	grouped, err := b.svc.PlanAfterBecomeAt(t.Context(), "me", b.key, []string{folderlook.HandleGroup, tools.Handle}, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if got := chosenViewHandles(&grouped); !slices.Contains(got, folderlook.HandleGroup) || slices.Contains(got, home.Handle) {
		t.Fatalf("group chosen = %v", got)
	}
	if names := planLineNames(&grouped); !strings.Contains(names, "Turns Studio into a group") || strings.Contains(names, "Turns Ori Music Demo into") {
		t.Fatalf("unrenamed group lines = %s", names)
	}
	unticked, err := b.svc.PlanAfterBecomeAt(t.Context(), "me", b.key, nil, nil, false)
	if err != nil || unticked.Digest == after.Digest {
		t.Fatalf("the names are part of what the press confirms: %v %q", err, unticked.Digest)
	}
	// Only a linked report that may become has a plan after it.
	if _, err := b.svc.PlanAfterBecomeAt(t.Context(), "me", RecordKey{WorkspaceID: "studio"}, nil, nil, false); !errors.Is(err, ErrWrongState) {
		t.Fatalf("own key = %v", err)
	}

	// Another way chosen drops it; back on becoming it comes along again.
	handOff, err := b.svc.PlanWithHiresAt(t.Context(), "me", b.key, []string{HandlePlace}, nil)
	if err != nil || handOff.After != nil {
		t.Fatalf("hand-off plan carries a plan after: %+v %v", handOff.After, err)
	}
	back, err := b.svc.PlanWithHiresAt(t.Context(), "me", b.key, []string{HandleBecome}, nil)
	if err != nil || back.After == nil || back.After.Digest != after.Digest {
		t.Fatalf("back on becoming: %+v %v", back.After, err)
	}

	// The press writes exactly the plan that was shown.
	for _, rename := range []bool{true, false} {
		t.Run(map[bool]string{true: "renamed", false: "not renamed"}[rename], func(t *testing.T) {
			p := newBecomeHarness(t)
			shown, err := p.svc.PlanAfterBecomeAt(t.Context(), "me", p.key, nil, nil, rename)
			if err != nil {
				t.Fatal(err)
			}
			became, err := p.svc.BecomeLinkedPlace(t.Context(), "me", p.key, rename)
			if err != nil {
				t.Fatal(err)
			}
			if became.Plan.Digest != shown.Digest || planLineNames(became.Plan) != planLineNames(&shown) {
				t.Fatalf("shown %q %s\nwritten %q %s", shown.Digest, planLineNames(&shown), became.Plan.Digest, planLineNames(became.Plan))
			}
		})
	}
}

// One press: the folder becomes the work folder and the plan the card showed
// starts, on the workspace's own report.
func TestBecome_OnePressBecomesAndStartsThePlanShown(t *testing.T) {
	b := newBecomeHarness(t)
	view, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	started, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: view.Plan.After.Digest})
	if err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	if b.places.count() != 1 || len(b.places.renamed) != 1 || len(b.setups.runs) != 1 {
		t.Fatalf("became %d renamed %d runs %d", b.places.count(), len(b.places.renamed), len(b.setups.runs))
	}
	if started.Link != "" || started.WorkspaceID != "studio" || started.State != StateSettingUp || started.Notice != "" {
		t.Fatalf("started = link %q ws %q state %s notice %q", started.Link, started.WorkspaceID, started.State, started.Notice)
	}
	if run := b.setups.runs[0]; run.Digest != view.Plan.After.Digest || !reshapes(run) {
		t.Fatalf("the run is not the plan shown: %q vs %q", run.Digest, view.Plan.After.Digest)
	}
	if _, err := b.svc.deps.Store.ReadAt(b.key); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("linked record after the press = %v", err)
	}
	// A second press, from another window, starts nothing more.
	again, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: view.Plan.After.Digest})
	b.svc.Wait()
	if err != nil || again.WorkspaceID != "studio" || b.places.count() != 1 || len(b.setups.runs) != 1 {
		t.Fatalf("second press = %+v %v became %d runs %d", again.State, err, b.places.count(), len(b.setups.runs))
	}

	// The owner's own choice of shape runs too: the group, the tick left off.
	g := newBecomeHarness(t)
	gv, _ := g.svc.ViewAt(t.Context(), "me", g.key)
	tools, _ := stepOfKind(gv.Plan.After, folderlook.StepIntegration)
	selected := []string{folderlook.HandleGroup, tools.Handle}
	shown, err := g.svc.PlanAfterBecomeAt(t.Context(), "me", g.key, selected, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.svc.BecomeThenSetUp(t.Context(), "me", g.key, false, SetUpRequest{PlanDigest: shown.Digest, Selected: selected}); err != nil {
		t.Fatal(err)
	}
	g.svc.Wait()
	if len(g.places.renamed) != 0 || len(g.setups.runs) != 1 || g.setups.runs[0].Stage != shown.Stage || g.setups.runs[0].Digest != shown.Digest {
		t.Fatalf("group press: renamed %d runs %+v", len(g.places.renamed), g.setups.runs)
	}
}

// What the host can know before the press is checked before anything changes:
// a plan that is not the one shown, or a ticket that keeps the group or Home
// step from starting, leaves the folder linked.
func TestBecome_OnePressChangesNothingWhenThePlanCannotStart(t *testing.T) {
	b := newBecomeHarness(t)
	view, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	untouched := func(t *testing.T) {
		t.Helper()
		if b.places.count() != 0 || len(b.places.renamed) != 0 || len(b.setups.runs) != 0 {
			t.Fatalf("became %d renamed %d runs %d", b.places.count(), len(b.places.renamed), len(b.setups.runs))
		}
		if _, err := b.svc.deps.Store.ReadAt(b.key); err != nil {
			t.Fatalf("linked record = %v", err)
		}
		if _, err := b.svc.deps.Store.Read("studio"); !errors.Is(err, ErrNoRecord) {
			t.Fatalf("own record = %v", err)
		}
	}
	// The digest of another plan: the linked report's own, the tick's other
	// state, none at all.
	unticked, _ := b.svc.PlanAfterBecomeAt(t.Context(), "me", b.key, nil, nil, false)
	for _, digest := range []string{"", view.Plan.Digest, unticked.Digest} {
		if _, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: digest}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
			t.Fatalf("digest %q = %v", digest, err)
		}
		untouched(t)
	}
	// A ticket runs in the workspace: the report says so before the press, and
	// the press is refused with the same sentence.
	open := true
	b.svc.deps.OpenTicket = func(string) (string, bool, bool) { return "Mix the bridge", false, open }
	const sentence = "“Mix the bridge” is still running in this workspace. Finish or stop it first, then set this up."
	view, _ = b.svc.ViewAt(t.Context(), "me", b.key)
	if view.TicketOpen != sentence {
		t.Fatalf("ticket line = %q", view.TicketOpen)
	}
	_, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: view.Plan.After.Digest})
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Code != "ticket_open" || refusal.Message != sentence {
		t.Fatalf("press with a ticket open = %v", err)
	}
	untouched(t)
	// The tools alone reshape nothing, so they do not wait for the ticket.
	tools, _ := stepOfKind(view.Plan.After, folderlook.StepIntegration)
	shown, err := b.svc.PlanAfterBecomeAt(t.Context(), "me", b.key, []string{tools.Handle}, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: shown.Digest, Selected: []string{tools.Handle}}); err != nil {
		t.Fatalf("tools alone with a ticket open = %v", err)
	}
	b.svc.Wait()
	if b.places.count() != 1 || len(b.setups.runs) != 1 {
		t.Fatalf("became %d runs %d", b.places.count(), len(b.setups.runs))
	}
	open = false
	// A workspace that links a second folder can no longer become the first's.
	c := newBecomeHarness(t)
	cv, _ := c.svc.ViewAt(t.Context(), "me", c.key)
	c.places.set(func() { c.places.check.Become = false })
	if _, err := c.svc.BecomeThenSetUp(t.Context(), "me", c.key, true, SetUpRequest{PlanDigest: cv.Plan.After.Digest}); !errors.Is(err, ErrBecomeChanged) {
		t.Fatalf("press after a second folder = %v", err)
	}
	if c.places.count() != 0 || len(c.setups.runs) != 0 {
		t.Fatalf("became %d runs %d", c.places.count(), len(c.setups.runs))
	}
}

// Once the folder is the work folder nothing is undone: a rename that failed
// changed the names the plan uses, so the plan is shown again to confirm, with
// one sentence saying where things stand.
func TestBecome_OnePressKeepsTheWorkFolderWhenSettingUpCannotStart(t *testing.T) {
	b := newBecomeHarness(t)
	view, _ := b.svc.ViewAt(t.Context(), "me", b.key)
	b.places.set(func() {
		b.places.rename = &RenameResult{Failed: "Studio kept its name: Ori could not rename it. Rename it in Settings if you want to."}
	})
	held, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: view.Plan.After.Digest})
	if err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	if b.places.count() != 1 || len(b.setups.runs) != 0 {
		t.Fatalf("became %d runs %d", b.places.count(), len(b.setups.runs))
	}
	const want = "Studio kept its name: Ori could not rename it. Rename it in Settings if you want to. " +
		"Ori Music Demo is this workspace's work folder now. The plan changed since it was shown: review it, then press Set it up."
	if held.State != StateReported || held.Link != "" || held.Notice != want {
		t.Fatalf("held: state %s link %q notice %q", held.State, held.Link, held.Notice)
	}
	// The plan to confirm is the workspace's own, under the names it kept.
	if held.Plan == nil || !strings.Contains(planLineNames(held.Plan), "Places Studio inside your Music Production Base") {
		t.Fatalf("plan to confirm = %+v", held.Plan)
	}
	if _, err := b.svc.SetUp(t.Context(), "me", "studio", SetUpRequest{PlanDigest: held.Plan.Digest}); err != nil {
		t.Fatalf("confirming it = %v", err)
	}
	b.svc.Wait()
	if len(b.setups.runs) != 1 {
		t.Fatalf("runs = %d", len(b.setups.runs))
	}

	// The plan to confirm keeps the owner's own choice of steps: the group they
	// took over Ori's default, not the Home again.
	g := newBecomeHarness(t)
	gv, _ := g.svc.ViewAt(t.Context(), "me", g.key)
	tools, _ := stepOfKind(gv.Plan.After, folderlook.StepIntegration)
	selected := []string{folderlook.HandleGroup, tools.Handle}
	shown, err := g.svc.PlanAfterBecomeAt(t.Context(), "me", g.key, selected, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	g.places.set(func() { g.places.rename = &RenameResult{Failed: "Studio kept its name."} })
	kept, err := g.svc.BecomeThenSetUp(t.Context(), "me", g.key, true, SetUpRequest{PlanDigest: shown.Digest, Selected: selected})
	if err != nil {
		t.Fatal(err)
	}
	g.svc.Wait()
	if len(g.setups.runs) != 0 || kept.Plan == nil {
		t.Fatalf("runs %d plan %+v", len(g.setups.runs), kept.Plan)
	}
	if got := chosenViewHandles(kept.Plan); !slices.Contains(got, folderlook.HandleGroup) || !slices.Contains(got, tools.Handle) || reshapesHome(kept.Plan) {
		t.Fatalf("plan to confirm chose %v", got)
	}
}

// memoryDir resolves every workspace's Memory to one folder.
type memoryDir string

func (d memoryDir) GetFolderPath(string) (string, error) { return string(d), nil }

// rulesIn is a workspace Memory with its rules, in folders of the test's own.
func rulesIn(t *testing.T) *workspace.MemoryStore {
	t.Helper()
	return workspace.NewMemoryStore(memoryDir(t.TempDir())).
		WithRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "rules.json")))
}

// memoryFile is the workspace's Memory as the host keeps it: what the folder
// is goes into the same file the rules are read from, so it moves the revision
// a plan that saves rules is stamped with.
type memoryFile struct{ store *workspace.MemoryStore }

func (m memoryFile) Remember(id, text, provenance string) error {
	return m.store.Append(id, workspace.MemoryEntry{Type: workspace.MemoryTypeFact, Date: "2026-12-05", Provenance: provenance, Text: text})
}

// Seen in the demo: the look left rules to keep, becoming wrote what the folder
// is to Memory, and the plan confirmed a moment earlier was refused as changed,
// leaving the folder the work folder and nothing set up. Becoming's own write
// is not a change to what the owner confirmed: the press starts the plan shown.
func TestBecome_OnePressStartsThePlanShownThoughBecomingWritesToMemory(t *testing.T) {
	b := newBecomeHarness(t)
	rules := rulesIn(t)
	b.svc.deps.Rules = rules
	b.svc.deps.Memory = memoryFile{rules}
	if _, err := rules.ProposeRule("studio", workspace.ProposalFromLook, "look-1",
		workspace.RuleDraft{Text: "Keep Albums and Picker Songs as they are.", Reason: "The look found them in order."}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.svc.deps.Store.UpdateAt(b.key, func(r *Record) error {
		r.RuleSource = "look-1"
		r.Sections = &folderlook.Sections{WhatItIs: "A folder of eight songs."}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	view, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil || view.Plan == nil || view.Plan.After == nil {
		t.Fatalf("view = %+v %v", view.Plan, err)
	}
	after := view.Plan.After
	if _, ok := stepOfKind(after, StepRules); !ok || !strings.Contains(planLineNames(after), "Save 1 checked rule in Memory") {
		t.Fatalf("the plan after becoming keeps no rule: %s", planLineNames(after))
	}
	before, err := rules.RuleView("studio")
	if err != nil {
		t.Fatal(err)
	}
	started, err := b.svc.BecomeThenSetUp(t.Context(), "me", b.key, true, SetUpRequest{PlanDigest: after.Digest})
	if err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	now, err := rules.RuleView("studio")
	if err != nil || now.Revision == before.Revision {
		t.Fatalf("becoming wrote nothing to Memory, so this proves nothing: %v", err)
	}
	if started.State != StateSettingUp || started.Notice != "" || len(b.setups.runs) != 1 {
		t.Fatalf("started: state %s notice %q runs %d", started.State, started.Notice, len(b.setups.runs))
	}
	// The run is the plan shown, stamped with Memory as it now is: the stamp
	// saving its rules is checked against.
	run := b.setups.runs[0]
	if len(run.RuleIDs) != 1 || run.RuleRevision != now.Revision || planDigestBeforeMemory(run) == run.Digest {
		t.Fatalf("run rules %v revision %q (memory %q)", run.RuleIDs, run.RuleRevision, now.Revision)
	}
	if !reshapes(run) || planLineNames(planViewOf(run)) != planLineNames(after) {
		t.Fatalf("the run is not the plan shown:\n%s\n%s", planLineNames(planViewOf(run)), planLineNames(after))
	}

	// A rule the owner left out stays out, and a plan that is not the one shown
	// still changes nothing.
	c := newBecomeHarness(t)
	other := rulesIn(t)
	c.svc.deps.Rules, c.svc.deps.Memory = other, memoryFile{other}
	proposal, err := other.ProposeRule("studio", workspace.ProposalFromLook, "look-1",
		workspace.RuleDraft{Text: "Use Filed only for finished songs.", Reason: "It is empty today."})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.svc.deps.Store.UpdateAt(c.key, func(r *Record) error {
		r.RuleSource = "look-1"
		r.Sections = &folderlook.Sections{WhatItIs: "A folder of eight songs."}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	cv, _ := c.svc.ViewAt(t.Context(), "me", c.key)
	if _, err := c.svc.BecomeThenSetUp(t.Context(), "me", c.key, true, SetUpRequest{PlanDigest: cv.Plan.After.Digest + "-other"}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		t.Fatalf("a digest that is not the plan's = %v", err)
	}
	if c.places.count() != 0 {
		t.Fatalf("became %d", c.places.count())
	}
	omitted := append(slices.Clone(cv.Plan.After.Selected), omitRule+proposal.ID)
	without, err := c.svc.PlanAfterBecomeAt(t.Context(), "me", c.key, omitted, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.svc.BecomeThenSetUp(t.Context(), "me", c.key, true, SetUpRequest{PlanDigest: without.Digest, Selected: omitted}); err != nil {
		t.Fatal(err)
	}
	c.svc.Wait()
	if len(c.setups.runs) != 1 || len(c.setups.runs[0].RuleIDs) != 0 {
		t.Fatalf("runs %+v", c.setups.runs)
	}
}

func reshapesHome(plan *PlanView) bool {
	for _, step := range plan.Steps {
		if step.Chosen && step.Kind == folderlook.StepHome {
			return true
		}
	}
	return false
}

func reshapesView(plan *PlanView) bool {
	for _, step := range plan.Steps {
		if step.Chosen && (step.Kind == folderlook.StepGroup || step.Kind == folderlook.StepHome) {
			return true
		}
	}
	return false
}

// Becoming never narrows the lead's Toolbox: Set it up and Look further leave
// it as it was (PRD 43), and both recheck that the place's folder is the one
// that was looked at.
func TestBecome_SetUpAndLookFurtherKeepTheToolboxAndRecheckTheFolder(t *testing.T) {
	b := newBecomeHarness(t)
	view, err := b.svc.BecomeLinkedPlace(t.Context(), "me", b.key, false)
	if err != nil {
		t.Fatal(err)
	}
	// Nothing is asked first: the plan is shown at once and may run.
	if view.Premise != nil {
		t.Fatalf("premise = %+v", view.Premise)
	}
	if _, err := b.svc.SetUp(t.Context(), "me", "studio", SetUpRequest{PlanDigest: view.Plan.Digest}); err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	if len(b.setups.runs) != 1 || b.pins.calls.Load() != 0 {
		t.Fatalf("runs %d pins %d", len(b.setups.runs), b.pins.calls.Load())
	}
	if _, err := b.svc.LookFurther(t.Context(), "me", "studio", nil, ""); err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	own, _ := b.svc.deps.Store.Read("studio")
	if b.pins.calls.Load() != 0 || own.CarriedOver || own.State != StateReported {
		t.Fatalf("pins %d carried %v state %s", b.pins.calls.Load(), own.CarriedOver, own.State)
	}
	// The folder at the anchor is replaced: the next look and setup refuse.
	if err := os.Rename(b.root, b.root+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(b.root, 0o750); err != nil {
		t.Fatal(err)
	}
	view, _ = b.svc.View(t.Context(), "me", "studio")
	if _, err := b.svc.SetUp(t.Context(), "me", "studio", SetUpRequest{PlanDigest: view.Plan.Digest}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		t.Fatalf("set up on another folder = %v", err)
	}
	if _, err := b.svc.LookFurther(t.Context(), "me", "studio", nil, ""); err != nil {
		t.Fatal(err)
	}
	b.svc.Wait()
	if own, _ := b.svc.deps.Store.Read("studio"); own.State != StateFailed {
		t.Fatalf("look on another folder = %s", own.State)
	}
}
