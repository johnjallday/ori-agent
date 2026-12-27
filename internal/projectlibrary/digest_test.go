package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type eventRecorder struct {
	mu     sync.Mutex
	events []workspace.Event
}

func (r *eventRecorder) Publish(event workspace.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, event)
}

func (r *eventRecorder) all() []workspace.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]workspace.Event(nil), r.events...)
}

func alwaysProviderEvidence(Scope, *workspace.Workspace) bool { return true }

// scanRoot runs one reviewed scan exactly as the HTTP route does.
func scanRoot(t *testing.T, r *Roots, scope Scope, rootID, key string) Scan {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := r.ReviewScan(scope, rootID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	result, replay, err := r.CommitScan(context.Background(), scope, rootID, review.Token, key)
	if err != nil || replay {
		t.Fatalf("scan %s: %+v replay=%v err=%v", key, result, replay, err)
	}
	// No test here means to run out of time: say so, rather than fail later on
	// a count that is mysteriously short.
	if result.PartialReason == "time" {
		t.Fatalf("scan %s ran out of its %s budget and stopped early; give the fixture more (r.scanBudget)", key, r.budget())
	}
	return result
}

func TestDigest_CompletedScanPublishesOncePerScanWithPersistedCounts(t *testing.T) {
	_, scope, roots, file, tree, installed := activationFixture(t)
	events := &eventRecorder{}
	roots.library = NewStore(file).WithProviderEvidence(alwaysProviderEvidence).
		WithInstalledPlugins(installed).WithEventBus(events)
	before := fileDigest(t, filepath.Join(tree.single, "Song.rpp"))
	doc, err := roots.library.Read(scope)
	if err != nil || doc.Digest != nil {
		t.Fatalf("fixture already had a digest: %+v %v", doc.Digest, err)
	}
	rootID := doc.Roots[0].ID
	review, err := roots.ReviewScan(scope, rootID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if got := events.all(); len(got) != 0 {
		t.Fatalf("a scan review announced a completion: %+v", got)
	}
	first, _, err := roots.CommitScan(context.Background(), scope, rootID, review.Token, "digest-scan")
	if err != nil || first.Status != "complete" {
		t.Fatalf("scan: %+v %v", first, err)
	}
	stored, err := roots.library.Read(scope)
	if err != nil || stored.Digest == nil {
		t.Fatalf("digest not written with the scan: %+v %v", stored.Digest, err)
	}
	digest := *stored.Digest
	// Single and Alternates carry .rpp files the installed blueprint attaches;
	// the Ableton and Logic folders are cataloged but not attachable.
	if digest.ScanID != first.ID || digest.RootID != rootID || digest.Coverage != "complete" ||
		digest.Projects != 4 || digest.Activatable != 2 || digest.UnsupportedFormat != 2 ||
		digest.SetupNote != "" || digest.New+digest.Updated > digest.Projects || digest.New < 1 {
		t.Fatalf("digest counts: %+v", digest)
	}
	// The Alternates folder holds two .rpp files: one song with two files, set
	// up without a question. Nothing is connected yet.
	if digest.NeedsFileChoice != 0 || digest.Connected != 0 {
		t.Fatalf("file-choice / connected counts: %+v", digest)
	}
	published := events.all()
	if len(published) != 1 {
		t.Fatalf("want one scan-completed event, got %d", len(published))
	}
	payload, ok := workspace.LibraryScanCompletedFromEvent(published[0])
	if !ok || payload.HomeID != scope.HomeID || payload.ScanID != digest.ScanID || payload.RootID != digest.RootID ||
		payload.Projects != digest.Projects || payload.New != digest.New || payload.Updated != digest.Updated ||
		payload.Unavailable != digest.Unavailable || payload.UnsupportedFormat != digest.UnsupportedFormat ||
		payload.Activatable != digest.Activatable || payload.Coverage != digest.Coverage {
		t.Fatalf("event differs from the persisted digest: %+v vs %+v", payload, digest)
	}
	encoded, err := json.Marshal(digest)
	if err != nil || len(encoded) > 512 || strings.Contains(string(encoded), tree.root) ||
		strings.Contains(string(encoded), ".rpp") || strings.Contains(string(encoded), "Single") {
		t.Fatalf("digest is unbounded or leaks a path or file name: %s", encoded)
	}
	// Replaying the commit key neither rescans nor re-announces.
	if replayed, replay, err := roots.CommitScan(context.Background(), scope, rootID, review.Token, "digest-scan"); err != nil ||
		!replay || replayed.ID != first.ID {
		t.Fatalf("replay: %+v %v %v", replayed, replay, err)
	}
	// A restart reads the Home without announcing anything.
	folderPath, err := file.GetFolderPath(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := workspace.NewFileStore(filepath.Dir(folderPath))
	if err != nil {
		t.Fatal(err)
	}
	restarted := NewRoots(NewStore(reopened).WithProviderEvidence(alwaysProviderEvidence).
		WithInstalledPlugins(installed).WithEventBus(events), nil, nil, roots.guards)
	if _, err := restarted.library.Summary(scope); err != nil {
		t.Fatal(err)
	}
	if _, replay, err := restarted.CommitScan(context.Background(), scope, rootID, review.Token, "digest-scan"); err != nil || !replay {
		t.Fatalf("restart replay: %v %v", replay, err)
	}
	if got := events.all(); len(got) != 1 {
		t.Fatalf("replay or restart re-announced a scan: %d events", len(got))
	}
	// A newer completed scan replaces the digest; nothing is new the second time.
	second := scanRoot(t, restarted, scope, rootID, "digest-rescan")
	again, err := restarted.library.Read(scope)
	if err != nil || again.Digest == nil || again.Digest.ScanID != second.ID || again.Digest.New != 0 ||
		again.Digest.Projects != 4 || again.Digest.Activatable != 2 {
		t.Fatalf("rescan digest: %+v %v", again.Digest, err)
	}
	if got := events.all(); len(got) != 2 {
		t.Fatalf("rescan must announce exactly once more: %d events", len(got))
	}
	if fileDigest(t, filepath.Join(tree.single, "Song.rpp")) != before {
		t.Fatal("digest or event read or changed a project file")
	}
}

func TestDigest_FailedCancelledAndInterruptedScansPublishNothing(t *testing.T) {
	t.Run("cancelled", func(t *testing.T) {
		r, scope, file, _, root := connectedMusicRoot(t)
		review, err := r.ReviewScan(scope, root.ID, 3)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		events := &eventRecorder{}
		r.library = NewStore(&cancelAfterScanStart{Store: file, cancel: cancel}).WithEventBus(events)
		result, _, err := r.CommitScan(ctx, scope, root.ID, review.Token, "cancelled-digest")
		if err != nil || result.Status != "cancelled" {
			t.Fatalf("cancelled scan: %+v %v", result, err)
		}
		if doc, err := NewStore(file).Read(scope); err != nil || doc.Digest != nil || len(events.all()) != 0 {
			t.Fatalf("cancelled scan left a digest or event: %+v %d %v", doc.Digest, len(events.all()), err)
		}
	})
	t.Run("failed", func(t *testing.T) {
		r, scope, file, _, root := connectedMusicRoot(t)
		available := true
		events := &eventRecorder{}
		r.library = NewStore(file).WithEventBus(events).WithProviderEvidence(func(Scope, *workspace.Workspace) bool {
			return available
		})
		started := runningScanRecord(t, r, scope, root, "running-before-failure")
		observed, err := r.Discover(context.Background(), scope, root.ID)
		if err != nil {
			t.Fatal(err)
		}
		available = false
		finished, err := r.finishScan(scope, started, observed, "complete", "")
		if err != nil || finished.Status != "failed" {
			t.Fatalf("provider loss: %+v %v", finished, err)
		}
		if doc, err := r.library.Read(scope); err != nil || doc.Digest != nil || len(events.all()) != 0 {
			t.Fatalf("failed scan left a digest or event: %+v %d %v", doc.Digest, len(events.all()), err)
		}
	})
	t.Run("interrupted", func(t *testing.T) {
		r, scope, _, _, root := connectedMusicRoot(t)
		events := &eventRecorder{}
		r.library.WithEventBus(events)
		started := runningScanRecord(t, r, scope, root, "running-before-interruption")
		observed, err := r.Discover(context.Background(), scope, root.ID)
		if err != nil {
			t.Fatal(err)
		}
		doc, err := r.library.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "interrupt", action: "fixture_interrupt", digest: "interrupt"},
			func(current *Document) (string, error) {
				now := time.Now().UTC()
				current.Scans[len(current.Scans)-1].Status = "interrupted"
				current.Scans[len(current.Scans)-1].FinishedAt = &now
				return started.ID, nil
			}); err != nil {
			t.Fatal(err)
		}
		if _, err := r.finishScan(scope, started, observed, "complete", ""); !errors.Is(err, ErrConflict) {
			t.Fatalf("late results finished an interrupted scan: %v", err)
		}
		if doc, err := r.library.Read(scope); err != nil || doc.Digest != nil || len(events.all()) != 0 {
			t.Fatalf("interrupted scan left a digest or event: %+v %d %v", doc.Digest, len(events.all()), err)
		}
	})
}

func runningScanRecord(t *testing.T, r *Roots, scope Scope, root Root, key string) Scan {
	t.Helper()
	home, err := r.library.workspaces.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	started := Scan{ID: newID(), RootID: root.ID, RootRevision: root.Revision,
		RootDigest:       rootDigest(scope, "scan_source", root.Path, root.FileIdentity, root.Revision),
		ProviderRevision: home.GetAssistantProgramState().StateRevision,
		Status:           "running", StartedAt: time.Now().UTC()}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: key, action: "scan_start", digest: "reviewed"},
		func(current *Document) (string, error) {
			current.Scans = append(current.Scans, started)
			return started.ID, nil
		}); err != nil {
		t.Fatal(err)
	}
	return started
}

func TestDigest_MissingSetupEvidenceCountsProjectsOnly(t *testing.T) {
	t.Run("no installed source", func(t *testing.T) {
		r, scope, _, _, root := connectedMusicRoot(t)
		scanRoot(t, r, scope, root.ID, "unchecked-scan")
		doc, err := r.library.Read(scope)
		if err != nil || doc.Digest == nil || doc.Digest.SetupNote != setupNoteUnchecked ||
			doc.Digest.Projects != 4 || doc.Digest.New != 4 || doc.Digest.Activatable != 0 || doc.Digest.UnsupportedFormat != 0 {
			t.Fatalf("unchecked digest: %+v %v", doc.Digest, err)
		}
	})
	t.Run("project integration missing", func(t *testing.T) {
		_, scope, roots, file, _, installed := activationFixture(t)
		roots.library = NewStore(file).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(installed[:1])
		doc, err := roots.library.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		scanRoot(t, roots, scope, doc.Roots[0].ID, "no-project-provider-scan")
		doc, err = roots.library.Read(scope)
		if err != nil || doc.Digest == nil || doc.Digest.SetupNote != setupNoteProjectProviderMissing ||
			doc.Digest.Activatable != 0 || doc.Digest.UnsupportedFormat != 0 || doc.Digest.Projects != 4 {
			t.Fatalf("missing project integration digest: %+v %v", doc.Digest, err)
		}
	})
}

// A scan made before the project tools were installed keeps its note (it was
// true then), but the summary counts what can be set up with the tools
// installed now, over every connected root: the map's chip and badge read that
// count, and it is what the projects sheet offers. Nothing is rescanned.
func TestSummary_CountsWhatCanBeSetUpWithTheToolsInstalledNow(t *testing.T) {
	_, scope, roots, file, _, installed := activationFixture(t)
	roots.library = NewStore(file).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(installed[:1])
	doc, err := roots.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	scanRoot(t, roots, scope, doc.Roots[0].ID, "before-tools-scan")
	before, err := roots.library.Summary(scope)
	if err != nil || before.ToSetUp == nil || *before.ToSetUp != 0 || before.Digest == nil ||
		before.Digest.SetupNote != setupNoteProjectProviderMissing {
		t.Fatalf("without the tools: %+v %v", before, err)
	}

	withTools := NewStore(file).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(installed)
	after, err := withTools.Summary(scope)
	if err != nil || after.ToSetUp == nil || after.NeedsFileChoice == nil {
		t.Fatalf("with the tools: %+v %v", after, err)
	}
	// Single and Alternates carry .rpp files; two .rpp files are no question.
	if *after.ToSetUp != 2 || *after.NeedsFileChoice != 0 {
		t.Fatalf("to set up = %d (file choice %d), want 2 (0)", *after.ToSetUp, *after.NeedsFileChoice)
	}
	if after.Digest == nil || after.Digest.SetupNote != setupNoteProjectProviderMissing || after.Revision != before.Revision {
		t.Fatalf("the summary changed the stored digest or the Home: %+v", after)
	}

	// No installed source: nothing is claimed, the client keeps the digest.
	if unchecked, err := NewStore(file).WithProviderEvidence(alwaysProviderEvidence).Summary(scope); err != nil ||
		unchecked.ToSetUp != nil || unchecked.NeedsFileChoice != nil {
		t.Fatalf("unchecked: %+v %v", unchecked, err)
	}
}

// Project files of more than one app in one folder are the only file choice a
// scan still counts, and the scan says so on the row it stores: "ambiguous"
// with MixedFormats. Several files of one app stay "available".
func TestDigest_OnlyFilesOfMoreThanOneAppNeedAFileChoice(t *testing.T) {
	_, scope, roots, file, tree, installed := activationFixture(t)
	roots.library = NewStore(file).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(installed)
	if err := os.WriteFile(filepath.Join(tree.single, "Arrangement.als"), []byte("another app's fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	doc, err := roots.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	scanRoot(t, roots, scope, doc.Roots[0].ID, "mixed-folder-scan")
	stored, err := roots.library.Read(scope)
	if err != nil || stored.Digest == nil || stored.Digest.Activatable != 2 || stored.Digest.NeedsFileChoice != 1 {
		t.Fatalf("digest after a mixed folder: %+v %v", stored.Digest, err)
	}
	seen := map[string]Observation{}
	for _, entry := range stored.Entries {
		for _, observed := range entry.Observations {
			seen[observed.RelativeFolder] = observed
		}
	}
	if mixed := seen["Single"]; mixed.Availability != "ambiguous" || !mixed.MixedFormats {
		t.Fatalf("a folder with two apps' files: %+v", mixed)
	}
	if several := seen["Alternates"]; several.Availability != "available" || several.MixedFormats || len(several.Alternates) != 2 {
		t.Fatalf("a folder with two files of one app: %+v", several)
	}
	summary, err := roots.library.Summary(scope)
	if err != nil || summary.ToSetUp == nil || summary.NeedsFileChoice == nil || *summary.ToSetUp != 2 || *summary.NeedsFileChoice != 1 {
		t.Fatalf("summary after a mixed folder: %+v %v", summary, err)
	}
}

func TestShelfToSetUp_SkipsLinkedUnavailableUnsupportedAndDisconnected(t *testing.T) {
	obs := func(root, availability, alternate string) Observation {
		return Observation{RootID: root, ScanID: "s", Availability: availability, Alternates: []string{alternate}}
	}
	doc := Document{
		Roots: []Root{{ID: "a"}, {ID: "b"}, {ID: "gone", RevokedAt: &time.Time{}}},
		Entries: []Entry{
			{ID: "ready", Observations: []Observation{obs("a", "available", "Song.rpp")}},
			{ID: "two roots", Observations: []Observation{obs("a", "available", "Song.rpp"), obs("b", "available", "Song.rpp")}},
			{ID: "choose", Observations: []Observation{obs("b", "ambiguous", "Song.rpp")}},
			{ID: "linked", Link: &ExactLink{}, Observations: []Observation{obs("a", "available", "Song.rpp")}},
			{ID: "logic", Observations: []Observation{obs("a", "available", "Song.logicx")}},
			{ID: "missing", Observations: []Observation{obs("a", "unavailable", "Song.rpp")}},
			{ID: "revoked root", Observations: []Observation{obs("gone", "available", "Song.rpp")}},
		},
	}
	evidence := setupEvidence{fileTypes: map[string]int{".rpp": 1}}
	if tally := countShelfSetup(doc, nil, evidence, map[string]string{"a": "/Music", "b": "/Music/Nested"}); tally.ready != 3 || tally.choice != 1 || tally.byRoot["a"] != 1 || tally.byRoot["b"] != 2 || tally.remainder != 0 {
		t.Fatalf("wrong total or nested root attribution: %+v", tally)
	}
	inactive := &workspace.AssistantProgramState{ProjectLibraryInactiveRoots: []string{"b"}}
	if tally := countShelfSetup(doc, inactive, evidence, nil); tally.ready != 2 || tally.choice != 0 || tally.remainder != 2 {
		t.Fatalf("with b inactive and a shelf-only root: %+v", tally)
	}
	if tally := countShelfSetup(doc, nil, setupEvidence{note: setupNoteProjectProviderMissing}, nil); tally.ready != 0 {
		t.Fatalf("a true note still counted %d", tally.ready)
	}
}

// Each song found by a scan lands in exactly one bucket, so the counts never
// double-count a connected song as also "can be set up", and a file choice is a
// subset of "can be set up" rather than another bucket.
func TestDigest_BucketsAreDisjointAndFileChoiceIsASubsetOfSetup(t *testing.T) {
	const scanID = "scan-1"
	observed := func(availability, alternate string) []Observation {
		return []Observation{{RootID: "root", ScanID: scanID, Availability: availability, Alternates: []string{alternate}}}
	}
	entries := []Entry{
		{ID: "connected", Link: &ExactLink{}, Observations: observed("available", "Song.rpp")},
		{ID: "ready", Observations: observed("available", "Song.rpp")},
		{ID: "choose-a-file", Observations: observed("ambiguous", "Song.rpp")},
		{ID: "logic", Observations: observed("available", "Song.logicx")},
		{ID: "gone", Observations: observed("unavailable", "Song.rpp")},
	}
	evidence := setupEvidence{fileTypes: map[string]int{".rpp": 1}}
	digest := buildLibraryDigest(nil, entries, Scan{ID: scanID, RootID: "root"}, time.Now(), "complete", evidence, readingIndex{})
	if digest.Projects != 5 || digest.Connected != 1 || digest.Activatable != 2 ||
		digest.NeedsFileChoice != 1 || digest.UnsupportedFormat != 1 {
		t.Fatalf("buckets: %+v", digest)
	}
	if digest.Connected+digest.Activatable+digest.UnsupportedFormat > digest.Projects || digest.NeedsFileChoice > digest.Activatable {
		t.Fatalf("a song was counted twice: %+v", digest)
	}
	// Without host evidence nothing is claimed about setup, but a linked song is
	// still a fact the library holds.
	unchecked := buildLibraryDigest(nil, entries, Scan{ID: scanID, RootID: "root"}, time.Now(), "complete", setupEvidence{note: setupNoteUnchecked}, readingIndex{})
	if unchecked.Activatable != 0 || unchecked.UnsupportedFormat != 0 || unchecked.NeedsFileChoice != 0 || unchecked.Connected != 1 {
		t.Fatalf("no evidence: %+v", unchecked)
	}
	// With a second team that opens Logic projects, the Logic song can go on
	// the map too; each song is counted by its own team (plain-song-team R12).
	both := setupEvidence{fileTypes: map[string]int{".rpp": 1, ".logicx": 1, ".als": 1}}
	digest = buildLibraryDigest(nil, entries, Scan{ID: scanID, RootID: "root"}, time.Now(), "complete", both, readingIndex{})
	if digest.Activatable != 3 || digest.UnsupportedFormat != 0 || digest.SetupNote != "" ||
		!digest.valid([]Scan{{ID: scanID, RootID: "root", Status: "complete"}}) {
		t.Fatalf("two teams: %+v", digest)
	}
}

// A song whose file type two teams open is held for review and counted in
// neither bucket; so is a folder of several Logic projects side by side. The
// other songs keep their counts (plain-song-team R10, R41).
func TestDigest_HeldSongsAreNeitherReadyNorUnsupported(t *testing.T) {
	const scanID = "scan-1"
	observed := func(alternates ...string) []Observation {
		return []Observation{{RootID: "root", ScanID: scanID, Availability: "available", Alternates: alternates}}
	}
	entries := []Entry{
		{ID: "reaper", Observations: observed("Song.rpp")},
		{ID: "live", Observations: observed("Song.als")},
		{ID: "logic", Observations: observed("Song.logicx")},
		{ID: "side-by-side", Observations: observed("A.logicx", "B.logicx")},
		{ID: "two-sets", Observations: observed("A.als", "B.als")},
	}
	twoLive := setupEvidence{fileTypes: map[string]int{".rpp": 1, ".logicx": 1, ".als": 2}}
	digest := buildLibraryDigest(nil, entries, Scan{ID: scanID, RootID: "root"}, time.Now(), "complete", twoLive, readingIndex{})
	// REAPER and the one Logic project are ready; both Live songs and the
	// side-by-side folder are held.
	if digest.Activatable != 2 || digest.UnsupportedFormat != 0 || digest.SetupNote != "" {
		t.Fatalf("held songs: %+v", digest)
	}
	plain := setupEvidence{fileTypes: map[string]int{".logicx": 1, ".als": 1}}
	digest = buildLibraryDigest(nil, entries, Scan{ID: scanID, RootID: "root"}, time.Now(), "complete", plain, readingIndex{})
	// Several Live sets in one folder stay one song that can go on the map.
	if digest.Activatable != 3 || digest.UnsupportedFormat != 1 {
		t.Fatalf("plain team only: %+v", digest)
	}
	// Two teams that both open every file type leave the Base as a whole for
	// review, as two fitting teams did before songs were picked by file type.
	overlap := setupEvidence{fileTypes: map[string]int{".rpp": 2}}
	if got := (&Store{}).setupEvidence(Scope{}, nil, nil, nil); got.note == "" {
		t.Fatalf("no state: %+v", got)
	}
	if overlap.fit([]string{"Song.rpp"}) != fitHeld {
		t.Fatal("a file type two teams open is not held")
	}
}

func TestDigest_DocumentRejectsForgedDigests(t *testing.T) {
	r, scope, _, _, root := connectedMusicRoot(t)
	scanRoot(t, r, scope, root.ID, "forgery-baseline")
	doc, err := r.library.Read(scope)
	if err != nil || doc.Digest == nil || !doc.valid(scope) {
		t.Fatalf("baseline: %+v %v", doc.Digest, err)
	}
	for name, forge := range map[string]func(*LibraryDigest){
		"unknown scan":        func(d *LibraryDigest) { d.ScanID = "missing" },
		"other root":          func(d *LibraryDigest) { d.RootID = "other" },
		"coverage mismatch":   func(d *LibraryDigest) { d.Coverage = "partial" },
		"negative count":      func(d *LibraryDigest) { d.Unavailable = -1 },
		"more new than seen":  func(d *LibraryDigest) { d.New = d.Projects + 1 },
		"note with a count":   func(d *LibraryDigest) { d.Activatable = 1 },
		"unknown setup note":  func(d *LibraryDigest) { d.SetupNote = "install it for me" },
		"missing scan time":   func(d *LibraryDigest) { d.ScannedAt = time.Time{} },
		"overcounted setup":   func(d *LibraryDigest) { d.SetupNote, d.Activatable, d.UnsupportedFormat = "", d.Projects, 1 },
		"failed scan claimed": func(d *LibraryDigest) { d.Coverage = "failed" },
		"overcounted connected": func(d *LibraryDigest) {
			d.SetupNote, d.Connected, d.Activatable, d.UnsupportedFormat = "", d.Projects, 0, 1
		},
		"more file choices than setups": func(d *LibraryDigest) { d.NeedsFileChoice = d.Activatable + 1 },
		"negative connected":            func(d *LibraryDigest) { d.Connected = -1 },
		"negative file choice":          func(d *LibraryDigest) { d.NeedsFileChoice = -1 },
	} {
		forged := doc
		copied := *doc.Digest
		forge(&copied)
		forged.Digest = &copied
		if forged.valid(scope) {
			t.Fatalf("%s: forged digest accepted: %+v", name, copied)
		}
	}
}

func TestSummary_ReadsPersistedStateOnlyAndDropsDisconnectedDigest(t *testing.T) {
	file, scope := libraryHome(t)
	if summary, err := NewStore(file).Summary(scope); err != nil || summary.Initialized || summary.Digest != nil ||
		summary.ReadyProposals != 0 {
		t.Fatalf("uninitialized Home summary: %+v %v", summary, err)
	}
	r, scope, _, tree, root := connectedMusicRoot(t)
	scan := scanRoot(t, r, scope, root.ID, "summary-scan")
	before, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	summary, err := r.library.Summary(scope)
	if err != nil || !summary.Initialized || summary.Digest == nil || summary.Digest.ScanID != scan.ID ||
		summary.Revision != before.Revision || summary.ReadyProposals != 0 || summary.Listed == 0 || summary.Listed != summary.Kept {
		t.Fatalf("summary: %+v %v", summary, err)
	}
	// The freshness age is the complete scan's finish time.
	if summary.LastCompleteScanAt == nil || scan.FinishedAt == nil || !summary.LastCompleteScanAt.Equal(*scan.FinishedAt) {
		t.Fatalf("last complete scan: %v vs %v", summary.LastCompleteScanAt, scan.FinishedAt)
	}
	encoded, err := json.Marshal(summary)
	if err != nil || len(encoded) > 1024 || strings.Contains(string(encoded), tree.root) {
		t.Fatalf("summary is unbounded or leaks a path: %s", encoded)
	}
	if after, err := r.library.Read(scope); err != nil || after.Revision != before.Revision || len(after.Scans) != len(before.Scans) {
		t.Fatalf("summary mutated or scanned: %d -> %d, %v", before.Revision, after.Revision, err)
	}
	review, err := r.ReviewRevoke(scope, root.ID, before.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.CommitRevoke(scope, root.ID, review.Token, "summary-revoke"); err != nil {
		t.Fatal(err)
	}
	if after, err := r.library.Summary(scope); err != nil || after.Digest != nil || after.LastCompleteScanAt != nil ||
		after.Listed != 0 || after.Kept != summary.Kept {
		t.Fatalf("disconnected root should keep its songs without listing them: %+v %v", after, err)
	}
}

// A partial or failed scan never moves the freshness age (FR6); only a newer
// complete scan does.
func TestSummary_LastCompleteScanAtIgnoresPartialAndFailedScans(t *testing.T) {
	r, scope, _, _, root := connectedMusicRoot(t)
	if summary, err := r.library.Summary(scope); err != nil || summary.LastCompleteScanAt != nil {
		t.Fatalf("an unscanned Home has a scan age: %+v %v", summary, err)
	}
	first := scanRoot(t, r, scope, root.ID, "age-complete")
	for _, status := range []string{"partial", "failed"} {
		started := runningScanRecord(t, r, scope, root, "age-"+status)
		observed, err := r.Discover(context.Background(), scope, root.ID)
		if err != nil {
			t.Fatal(err)
		}
		reason := ""
		if status == "partial" {
			reason = "entry_limit"
		}
		if finished, err := r.finishScan(scope, started, observed, status, reason); err != nil || finished.Status != status {
			t.Fatalf("%s scan: %+v %v", status, finished, err)
		}
		summary, err := r.library.Summary(scope)
		if err != nil || summary.LastCompleteScanAt == nil || !summary.LastCompleteScanAt.Equal(*first.FinishedAt) {
			t.Fatalf("%s scan moved the age: %v vs %v (%v)", status, summary.LastCompleteScanAt, first.FinishedAt, err)
		}
	}
	second := scanRoot(t, r, scope, root.ID, "age-complete-again")
	if summary, err := r.library.Summary(scope); err != nil || summary.LastCompleteScanAt == nil ||
		!summary.LastCompleteScanAt.Equal(*second.FinishedAt) {
		t.Fatalf("a newer complete scan did not move the age: %+v %v", summary, err)
	}
}

// The digest lives inside the mirrored library document, so a SQLite-primary
// Home with a folder mirror must still read as agreeing after a scan.
func TestDigest_MirroredHomeStaysInAgreementAfterScan(t *testing.T) {
	_, scope, roots, file, _, installed := activationFixture(t)
	db := testdb.Open(t)
	defer func() {
		if err := db.Close(); err != nil {
			t.Errorf("close SQLite digest fixture: %v", err)
		}
	}()
	primary := session.NewWorkspaceStoreAdapter(session.NewHybridStoreWithDB(db, 10))
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	if err := primary.Save(home); err != nil {
		t.Fatal(err)
	}
	events := &eventRecorder{}
	roots.library = NewStore(workspace.NewSyncStore(primary, file)).WithProviderEvidence(alwaysProviderEvidence).
		WithInstalledPlugins(installed).WithEventBus(events)
	doc, err := roots.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	scan := scanRoot(t, roots, scope, doc.Roots[0].ID, "mirrored-digest-scan")
	folderPath, err := file.GetFolderPath(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := workspace.NewFileStore(filepath.Dir(folderPath))
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := NewStore(workspace.NewSyncStore(primary, reopened)).Read(scope)
	if err != nil || fresh.Digest == nil || fresh.Digest.ScanID != scan.ID {
		t.Fatalf("mirrored digest diverged or was lost: %+v %v", fresh.Digest, err)
	}
	if len(events.all()) != 1 {
		t.Fatalf("mirrored scan announced %d times", len(events.all()))
	}
}
