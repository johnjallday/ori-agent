package folderagent

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// countingPins, countingMemory and countingReports record every workspace-wide
// effect a linked look must never cause.
type countingPins struct{ calls atomic.Int64 }

func (p *countingPins) Pin(string, string, bool) error   { p.calls.Add(1); return nil }
func (p *countingPins) Release(string, string) error     { p.calls.Add(1); return nil }
func (p *countingPins) PinAssigned(string, string) error { p.calls.Add(1); return nil }

type countingMemory struct{ calls atomic.Int64 }

func (m *countingMemory) Remember(string, string, string) error { m.calls.Add(1); return nil }

type countingReports struct{ calls atomic.Int64 }

func (r *countingReports) Reported(context.Context, Report) { r.calls.Add(1) }
func (r *countingReports) Latest(context.Context, string) (ChatRef, bool) {
	return ChatRef{}, false
}
func (r *countingReports) Seen(context.Context, string, string) error { return nil }

// linkedHost stands in for the server: one ordinary workspace "studio" owned
// by "me", led by "Studio Manager", with folders linked by id.
type linkedHost struct {
	mu      sync.Mutex
	lead    string
	links   map[string]string // link id → folder
	witness map[string]string // link id → witness override ("" = read the folder)
	// link id → witness answered by the next Folder call only, then the folder
	// is read again: the folder that was linked, already replaced on disk.
	witnessOnce map[string]string
}

func (l *linkedHost) Lead(owner, id string) (string, string, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.lead, "Studio", owner == "me" && id == "studio" && l.lead != ""
}

func (l *linkedHost) Folder(owner, id, link string) (string, string, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	root, ok := l.links[link]
	if owner != "me" || id != "studio" || !ok {
		return "", "", false
	}
	if w, set := l.witnessOnce[link]; set {
		delete(l.witnessOnce, link)
		return root, w, true
	}
	if w, set := l.witness[link]; set {
		return root, w, true
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() {
		return root, "", true
	}
	return root, directoryid.Witness(info), true
}

func (l *linkedHost) set(fn func()) { l.mu.Lock(); fn(); l.mu.Unlock() }

type linkedHarness struct {
	*harness
	host    *linkedHost
	pins    *countingPins
	memory  *countingMemory
	reports *countingReports
	quests  atomic.Int64
}

func newLinkedHarness(t *testing.T) *linkedHarness {
	t.Helper()
	h := newHarness(t, "")
	l := &linkedHarness{harness: h, host: &linkedHost{lead: "Studio Manager", links: map[string]string{}, witness: map[string]string{}, witnessOnce: map[string]string{}},
		pins: &countingPins{}, memory: &countingMemory{}, reports: &countingReports{}}
	h.svc.deps.LinkedLead = l.host.Lead
	h.svc.deps.LinkedFolder = l.host.Folder
	h.svc.deps.Pins = l.pins
	h.svc.deps.Memory = l.memory
	h.svc.deps.Reports = l.reports
	h.svc.deps.OnReported = func(context.Context, string, string) { l.quests.Add(1) }
	return l
}

func (l *linkedHarness) link(t *testing.T, id, root string) RecordKey {
	t.Helper()
	l.host.set(func() { l.host.links[id] = root })
	started, err := l.svc.StartLinked(t.Context(), "me", "studio", id)
	if err != nil || !started {
		t.Fatalf("start linked %s: %v %v", id, started, err)
	}
	l.svc.Wait()
	return RecordKey{WorkspaceID: "studio", Link: id}
}

func (l *linkedHarness) noWorkspaceWideEffects(t *testing.T) {
	t.Helper()
	if n := l.pins.calls.Load() + l.memory.calls.Load() + l.reports.calls.Load() + l.quests.Load(); n != 0 {
		t.Fatalf("a linked look reached the workspace: pins %d memory %d reports %d quests %d",
			l.pins.calls.Load(), l.memory.calls.Load(), l.reports.calls.Load(), l.quests.Load())
	}
	if len(l.tickets.backlog) != 0 || len(l.ws.created) != 0 {
		t.Fatalf("a linked look created work: backlog %v workspaces %v", l.tickets.backlog, l.ws.created)
	}
}

func oneSong(t *testing.T, name string) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), name)
	if err := os.MkdirAll(root, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, name+".rpp"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestStartReviewedLinkRejectsMissingConsentChangedLeadAndRelink(t *testing.T) {
	l := newLinkedHarness(t)
	defer l.svc.Wait() // The accepted review starts a background walk that writes to the temporary store.
	l.svc.deps.SeparateLinkConsent = func(string, string) bool { return true }
	l.svc.deps.LinkedLinks = func(string, string) []string { return []string{"night"} }
	l.host.links["night"] = t.TempDir()
	review := l.svc.Unlooked("me", "studio")[0].Review
	for _, change := range []string{"missing", "lead", "link"} {
		value := review
		switch change {
		case "missing":
			value = ""
		case "lead":
			l.host.lead = "Another"
		case "link":
			l.host.lead = "Studio Manager"
			l.host.links["night"] = t.TempDir()
		}
		if started, err := l.svc.StartReviewedLink("me", "studio", "night", value); started || !errors.Is(err, ErrLinkUnverified) {
			t.Fatalf("%s: %v, %v", change, started, err)
		}
	}
	if started, err := l.svc.StartReviewedLink("me", "studio", "night", l.svc.Unlooked("me", "studio")[0].Review); !started || err != nil {
		t.Fatalf("fresh consent: %v, %v", started, err)
	}
}

func TestStartLinked_LooksAtTheFolderAndChangesNothingWorkspaceWide(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))

	rec, err := l.svc.deps.Store.ReadAt(key)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Link != "night" || rec.LinkWitness == "" || rec.AsksPremise || rec.AssignedLink != "" || rec.AgentName != "Studio Manager" ||
		rec.FolderName != "Night Drive" || rec.State != StateReported {
		t.Fatalf("linked record = %+v", rec)
	}
	if got := l.tickets.opened; len(got) != 1 || got[0] != "Look around Night Drive · Studio Manager" {
		t.Fatalf("tickets opened = %v", got)
	}
	if result := l.tickets.finished[rec.TicketID]; !strings.HasPrefix(result, "false|") || !strings.Contains(result, "REAPER") {
		t.Fatalf("ticket closed with %q", result)
	}
	l.noWorkspaceWideEffects(t)
	// The workspace's own record, its welcome and the Today list never see it.
	if _, err := l.svc.deps.Store.Read("studio"); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("anchored record = %v", err)
	}
	if hold := l.svc.FolderWelcome("studio"); hold != WelcomeNotFed {
		t.Fatalf("welcome hold = %v", hold)
	}
	if views := l.svc.List(t.Context(), "me"); len(views) != 0 {
		t.Fatalf("List shows linked views: %+v", views)
	}
	views := l.svc.Linked(t.Context(), "me", "studio")
	if len(views) != 1 || views[0].Link != "night" || views[0].WorkspaceID != "studio" || views[0].State != StateReported || views[0].Chat != nil {
		t.Fatalf("linked views = %+v", views)
	}
	v := views[0]
	if v.Plan == nil || !v.Plan.Runnable || !slices.Contains(v.Actions, ActionSetUp) || slices.Contains(v.Actions, ActionStartNext) {
		t.Fatalf("report = %+v plan %+v", v, v.Plan)
	}
	if !strings.Contains(v.StageLine, "Install REAPER tools and connect them to Night Drive") {
		t.Fatalf("stage line = %q", v.StageLine)
	}
	if v.ModelSentence == "" {
		t.Fatal("a look without a model must say so")
	}
}

func TestStartLinked_SetUpRunsToolsOnlyAndLeavesTheLeadAlone(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{PlanDigest: view.Plan.Digest}); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	rec, _ := l.svc.deps.Store.ReadAt(key)
	if rec.State != StateSetUp || rec.Setup == nil || rec.Setup.Status != personalassistant.FolderSetupDone || rec.OffersSongs || rec.NextTicketID != "" {
		t.Fatalf("after setup = %+v", rec)
	}
	if len(l.setups.runs) != 1 || l.setups.runs[0].Stage != foldermap.StageTools {
		t.Fatalf("runs = %+v", l.setups.runs)
	}
	l.noWorkspaceWideEffects(t)
}

func TestLinked_ManyProjectsNeverOfferOrRunTheGroupOrHomeStep(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "albums", demo(t))
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if view.Stage == foldermap.StageGroup || view.Stage == foldermap.StageHome {
		t.Fatalf("stage = %q", view.Stage)
	}
	for _, step := range view.Plan.Steps {
		if step.Kind == folderlook.StepGroup || step.Kind == folderlook.StepHome {
			t.Fatalf("linked catalog offers %+v", step)
		}
	}
	if strings.Contains(view.StageLine, "group") {
		t.Fatalf("stage line = %q", view.StageLine)
	}
	// A forged selection naming the group finds no such step.
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{Selected: []string{"group"}, PlanDigest: view.Plan.Digest}); err == nil {
		t.Fatal("a forged group selection was set up")
	}
	// An old or forged record holding the Home stage and a Home provider never
	// reaches the runner either.
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Stage = foldermap.StageHome
		r.Candidates = append(r.Candidates, folderlook.Candidate{ID: "home", Kind: folderlook.KindHomeProvider, Name: "Music", Required: true, HomeProviderKey: "music_project_management"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	forged, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range forged.Candidates {
		if c.Kind == folderlook.KindHomeProvider {
			t.Fatal("a stored Home provider reached the linked view")
		}
	}
	if forged.Stage == foldermap.StageHome || forged.Plan.Stage == foldermap.StageHome {
		t.Fatalf("forged stage shown: %q / %q", forged.Stage, forged.Plan.Stage)
	}
	if err := l.svc.CheckPlanAt(key, Plan{Stage: foldermap.StageGroup, Runnable: true}); err == nil {
		t.Fatal("a group plan passed the linked check")
	}
	if len(l.setups.runs) != 0 {
		t.Fatalf("runner reached: %+v", l.setups.runs)
	}
	l.noWorkspaceWideEffects(t)
}

func TestStartLinked_AnchoredRecordIsUntouched(t *testing.T) {
	l := newLinkedHarness(t)
	l.svc.deps.Folders = fakeFolders{path: demo(t)}
	fed := l.start(t, "")
	// The fed workspace is the one the host leads.
	l.host.set(func() { l.host.lead = "Ori Music Demo Manager" })
	lead := l.svc.deps.LinkedLead
	l.svc.deps.LinkedLead = func(owner, id string) (string, string, bool) {
		agent, name, _ := lead("me", "studio")
		return agent, name, owner == "u1" && id == fed.WorkspaceID
	}
	l.svc.deps.LinkedFolder = func(owner, id, link string) (string, string, bool) {
		return l.host.Folder("me", "studio", link)
	}
	path, err := l.svc.deps.Store.path(RecordKey{WorkspaceID: fed.WorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	pinsBefore, memoryBefore, reportsBefore, questsBefore := l.pins.calls.Load(), l.memory.calls.Load(), l.reports.calls.Load(), l.quests.Load()
	l.host.set(func() { l.host.links["night"] = oneSong(t, "Night Drive") })
	started, err := l.svc.StartLinked(t.Context(), "u1", fed.WorkspaceID, "night")
	if err != nil || !started {
		t.Fatalf("start linked: %v %v", started, err)
	}
	l.svc.Wait()
	key := RecordKey{WorkspaceID: fed.WorkspaceID, Link: "night"}
	if _, err := l.svc.KeepAt(t.Context(), "u1", key); err != nil {
		t.Fatal(err)
	}
	l.svc.Unlinked(fed.WorkspaceID, "night")
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("a linked look changed the workspace's own record")
	}
	if l.pins.calls.Load() != pinsBefore || l.memory.calls.Load() != memoryBefore || l.reports.calls.Load() != reportsBefore || l.quests.Load() != questsBefore {
		t.Fatal("a linked look reached the fed workspace's pin, memory, chat or quests")
	}
	if err := l.svc.deps.Store.Create(&Record{WorkspaceID: fed.WorkspaceID, OwnerUserID: "u1"}); err == nil {
		t.Fatal("a second anchored record was created")
	}
}

func TestMatchesLinkedLookRequiresCurrentOwnerLeadAndFolder(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Night Drive")
	key := l.link(t, "night", root)
	match := func() bool { return l.svc.MatchesLinkedLook("me", key, "Studio Manager", root) }
	if !match() || l.svc.MatchesLinkedLook("other", key, "Studio Manager", root) ||
		l.svc.MatchesLinkedLook("me", key, "Other", root) ||
		l.svc.MatchesLinkedLook("me", key, "Studio Manager", t.TempDir()) {
		t.Fatal("a linked look must belong to this owner, lead and folder")
	}
	l.host.set(func() { l.host.lead = "Another Manager" })
	if match() || l.svc.MatchesLinkedLook("me", key, "Another Manager", root) {
		t.Fatal("a replacement lead inherited a linked look")
	}
	l.host.set(func() {
		l.host.lead = "Studio Manager"
		l.host.witness["night"] = "replaced"
	})
	if match() {
		t.Fatal("a replacement folder inherited a linked look")
	}
	l.noWorkspaceWideEffects(t)
}

func TestLinked_RecheckRefusesAReplacedFolderOrAChangedLead(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Night Drive")
	l.host.set(func() { l.host.links["night"] = root })
	// The folder is swapped for another at the same place between the link and
	// the walk: rename the original aside (kept, so its inode is not reused).
	if err := os.Rename(root, root+" (old)"); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(root, 0o750); err != nil {
		t.Fatal(err)
	}
	old, _ := os.Lstat(root + " (old)")
	// The link was made to the original: StartLinked records its witness, and
	// every later read sees the folder now there. A one-shot answer, so the
	// look's own check never races the test (deleting a standing override
	// after StartLinked returned lost to a fast worker, which then walked).
	l.host.set(func() { l.host.witnessOnce["night"] = directoryid.Witness(old) })
	if started, err := l.svc.StartLinked(t.Context(), "me", "studio", "night"); err != nil || !started {
		t.Fatalf("start: %v %v", started, err)
	}
	l.svc.Wait()
	rec, _ := l.svc.deps.Store.ReadAt(RecordKey{WorkspaceID: "studio", Link: "night"})
	// Refused before the walk: never a report.
	if rec.LinkWitness != directoryid.Witness(old) || rec.State != StateFailed || rec.Map != nil || rec.Turn != nil ||
		rec.Failure != "The folder or the lead agent changed. Nothing was scanned." {
		t.Fatalf("replaced folder was walked: %+v", rec)
	}
	view, _ := l.svc.ViewAt(t.Context(), "me", rec.Key())
	if len(view.Actions) != 0 {
		t.Fatalf("an unverified folder offers %v", view.Actions)
	}

	// A lead that changed after the report: nothing to set up.
	key := l.link(t, "other", oneSong(t, "Other"))
	l.host.set(func() { l.host.lead = "Someone Else" })
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if view.Plan == nil || view.Plan.Runnable || slices.Contains(view.Actions, ActionSetUp) || view.PolicyNote == "" || view.Look != nil {
		t.Fatalf("changed lead report = %+v", view)
	}
	if _, err := l.svc.LookFurtherAt(t.Context(), "me", key, nil, ""); err == nil {
		t.Fatal("a changed lead could look further")
	}
	l.noWorkspaceWideEffects(t)
}

func TestLinked_MissingFolderSaysSoAndOffersNothing(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Night Drive")
	key := l.link(t, "night", root)
	if err := os.Rename(root, root+" (moved)"); err != nil {
		t.Fatal(err)
	}
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if view.PolicyNote != folderlook.PolicyLine(folderlook.RootUnresolved) || view.Plan.Runnable || !slices.Equal(view.Actions, []string{ActionKeep}) {
		t.Fatalf("missing folder report = %+v", view)
	}
	// No look is offered, whatever its job would be: it would be refused.
	if view.Look != nil {
		t.Fatalf("missing folder look = %+v", view.Look)
	}
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{PlanDigest: view.Plan.Digest}); err == nil {
		t.Fatal("set up a missing folder")
	}
}

func TestLinked_UnlinkRemovesTheReportAndClosesALook(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))
	// A look still running when the folder is unlinked: its ticket closes.
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error { r.State = StateLooking; return nil }); err != nil {
		t.Fatal(err)
	}
	rec, _ := l.svc.deps.Store.ReadAt(key)
	l.host.set(func() { delete(l.host.links, "night") })
	l.svc.Unlinked("studio", "night")
	if _, err := l.svc.deps.Store.ReadAt(key); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("report survived the unlink: %v", err)
	}
	// Closed as the person chose, not as a failure asking for attention.
	if got := l.tickets.finished[rec.TicketID]; got != "false|"+unlinkedSentence {
		t.Fatalf("ticket = %q", got)
	}
	if _, err := l.svc.deps.Store.UpdateAt(key, func(*Record) error { return nil }); !errors.Is(err, ErrNoRecord) {
		t.Fatal("a running look could write its report back")
	}
	if views := l.svc.Linked(t.Context(), "me", "studio"); len(views) != 0 {
		t.Fatalf("linked views = %+v", views)
	}
}

func TestLinked_AFolderNoLongerLinkedHasNoReport(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))
	l.host.set(func() { delete(l.host.links, "night") })
	if _, err := l.svc.RecordAt("me", key); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("record = %v", err)
	}
	if _, err := l.svc.RecordAt("someone", key); err == nil {
		t.Fatal("another owner read the report")
	}
}

func TestStartLinked_StartsNothingWithoutALeadOrTwice(t *testing.T) {
	l := newLinkedHarness(t)
	root := oneSong(t, "Night Drive")
	l.host.set(func() { l.host.links["night"] = root; l.host.lead = "" })
	if l.svc.WillLookLinked("me", "studio") {
		t.Fatal("a workspace with no lead promises a look")
	}
	if started, err := l.svc.StartLinked(t.Context(), "me", "studio", "night"); started || err != nil {
		t.Fatalf("no lead started %v %v", started, err)
	}
	if len(l.tickets.opened) != 0 || len(l.svc.deps.Store.Links("studio")) != 0 {
		t.Fatal("a look began without a lead")
	}
	l.host.set(func() { l.host.lead = "Studio Manager" })
	if !l.svc.WillLookLinked("me", "studio") {
		t.Fatal("an ordinary led workspace promises no look")
	}
	l.link(t, "night", root)
	if started, err := l.svc.StartLinked(t.Context(), "me", "studio", "night"); started || err != nil {
		t.Fatalf("second start %v %v", started, err)
	}
	if len(l.tickets.opened) != 1 {
		t.Fatalf("tickets = %v", l.tickets.opened)
	}
	if started, _ := l.svc.StartLinked(t.Context(), "me", "studio", "../escape"); started {
		t.Fatal("a bad link id started a look")
	}
}

func TestStore_LinkedRecordsSitBesideTheWorkspaceRecord(t *testing.T) {
	dir := t.TempDir()
	store := NewStore(func(id string) (string, error) { return filepath.Join(dir, id), nil })
	released := atomic.Int64{}
	store.OnWelcomeRelease(func(string) { released.Add(1) })
	for _, bad := range []string{"../x", "a/b", "", strings.Repeat("a", 65), "x.json"} {
		if _, err := store.ReadAt(RecordKey{WorkspaceID: "ws", Link: bad}); !errors.Is(err, ErrNoRecord) {
			t.Fatalf("link %q: %v", bad, err)
		}
	}
	if err := store.Delete(RecordKey{WorkspaceID: "ws"}); err == nil {
		t.Fatal("deleted the workspace's own record")
	}
	if err := store.Create(&Record{WorkspaceID: "ws", Link: "a", State: StateLooking}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateAt(RecordKey{WorkspaceID: "ws", Link: "a"}, func(r *Record) error { r.State = StateKept; return nil }); err != nil {
		t.Fatal(err)
	}
	if released.Load() != 0 {
		t.Fatal("a linked record released the welcome")
	}
	if _, err := store.Read("ws"); !errors.Is(err, ErrNoRecord) {
		t.Fatal("a linked record read as the workspace's own")
	}
	// A file whose link differs from its name is not that record.
	path, _ := store.path(RecordKey{WorkspaceID: "ws", Link: "a"})
	raw, _ := os.ReadFile(path)
	if err := os.WriteFile(filepath.Join(filepath.Dir(path), "b.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ReadAt(RecordKey{WorkspaceID: "ws", Link: "b"}); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("mismatched file read as b: %v", err)
	}
	if got := store.Links("ws"); !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("links = %v", got)
	}
}

// numberedTickets gives each opened ticket its own id.
type numberedTickets struct {
	*fakeTickets
	n atomic.Int64
}

func (t *numberedTickets) Open(ws, title, agent string) (string, error) {
	if _, err := t.fakeTickets.Open(ws, title, agent); err != nil {
		return "", err
	}
	return fmt.Sprintf("ticket-%s-%d", ws, t.n.Add(1)), nil
}

// gatedSetups holds every look in its Readiness read until the gate opens.
type gatedSetups struct {
	*fakeSetups
	entered chan string
	gate    chan struct{}
}

func (g gatedSetups) Readiness(ctx context.Context, user string) folderlook.Readiness {
	g.entered <- user
	<-g.gate
	return g.fakeSetups.Readiness(ctx, user)
}

// PRD 12 and 14: linked folders in one workspace are looked at one at a time;
// the next waits its turn, signed Waiting to look, and unlinking a waiting
// folder ends its wait and removes its report.
func TestLinked_OneLookAtATimeAndAWaitingLookCanBeUnlinked(t *testing.T) {
	l := newLinkedHarness(t)
	gated := gatedSetups{fakeSetups: l.setups, entered: make(chan string, 4), gate: make(chan struct{})}
	l.svc.deps.Setups = gated
	l.svc.deps.Tickets = &numberedTickets{fakeTickets: l.tickets}
	start := func(link, root string) RecordKey {
		l.host.set(func() { l.host.links[link] = root })
		if started, err := l.svc.StartLinked(t.Context(), "me", "studio", link); err != nil || !started {
			t.Fatalf("start %s: %v %v", link, started, err)
		}
		return RecordKey{WorkspaceID: "studio", Link: link}
	}
	first := start("first", oneSong(t, "First"))
	<-gated.entered // the first look is inside its walk's follow-up
	second := start("second", oneSong(t, "Second"))
	third := start("third", oneSong(t, "Third"))
	waitFor := func(key RecordKey) {
		for range 200 {
			if l.svc.WaitingTurn(key) {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("%s never waited", key.Link)
	}
	waitFor(second)
	waitFor(third)
	if v, _ := l.svc.ViewAt(t.Context(), "me", second); !v.Waiting || v.Receipt != "Waiting to look" {
		t.Fatalf("second = %+v", v)
	}
	if v, _ := l.svc.ViewAt(t.Context(), "me", first); v.Waiting {
		t.Fatal("the running look reads as waiting")
	}
	// Unlinked while it waits: its wait ends, its ticket closes, no report.
	rec, _ := l.svc.deps.Store.ReadAt(third)
	l.host.set(func() { delete(l.host.links, "third") })
	l.svc.Unlinked("studio", "third")
	close(gated.gate)
	l.svc.Wait()
	if _, err := l.svc.deps.Store.ReadAt(third); !errors.Is(err, ErrNoRecord) {
		t.Fatalf("unlinked report = %v", err)
	}
	if got := l.tickets.finished[rec.TicketID]; got != "false|"+unlinkedSentence {
		t.Fatalf("unlinked ticket = %q", got)
	}
	for _, key := range []RecordKey{first, second} {
		if r, _ := l.svc.deps.Store.ReadAt(key); r.State != StateReported {
			t.Fatalf("%s = %s", key.Link, r.State)
		}
	}
}

func TestSweepInterrupted_ClosesALinkedLookAndItsTicket(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))
	l.ws.anchors["studio"] = "/elsewhere" // the workspace is listed by the host
	if _, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error { r.State, r.Map = StateLooking, nil; return nil }); err != nil {
		t.Fatal(err)
	}
	rec, _ := l.svc.deps.Store.ReadAt(key)
	if closed := l.svc.SweepInterrupted(); closed != 1 {
		t.Fatalf("closed = %d", closed)
	}
	swept, _ := l.svc.deps.Store.ReadAt(key)
	if swept.State != StateFailed || !strings.HasPrefix(l.tickets.finished[rec.TicketID], "true|") {
		t.Fatalf("swept = %+v ticket %q", swept, l.tickets.finished[rec.TicketID])
	}
	l.noWorkspaceWideEffects(t)
}
