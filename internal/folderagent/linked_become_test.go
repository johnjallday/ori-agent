package folderagent

import (
	"context"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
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
	if become.Title != "Make this workspace Ori Music Demo's place" || !become.Default || place.Default || tools.Default {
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
	if view.Plan.PlaceReason != "As a linked folder, its 8 songs get no workspaces of their own. As this workspace's own folder, they can." {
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
	if !strings.Contains(reference, "[become] · Make this workspace Ori Music Demo's place") ||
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
	if view.Plan.Source != PlanByOri || view.Plan.DefaultReason != "This is Ori's default plan. Look further asks Studio Manager for its own." {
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
