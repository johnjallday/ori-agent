package projectlibrary

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTreeScanReportsUnvisitedSubtreeAtDepthLimit(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	ctx := context.Background()
	dir := tree.root
	for i := 0; i < treeDepthLimit+1; i++ {
		dir = filepath.Join(dir, "Level")
	}
	if err := os.MkdirAll(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Deep.rpp"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	d, err := r.discoverTree(ctx, scope, root)
	if err != nil || d.PartialReason != "depth" || len(d.Candidates) != 4 {
		t.Fatalf("depth-limited discovery: %d candidates, %s, %v", len(d.Candidates), d.PartialReason, err)
	}
	if d.SkippedOther == 0 {
		t.Fatal("unvisited subtree not counted")
	}
}

func TestTreeScanRequiresItsOwnReviewAndListsNestedProjectsOnce(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	for _, rel := range []string{"Albums/Disc/Song", "Albums/Backups/Old", "Albums/.hidden/old"} {
		dir := filepath.Join(tree.root, rel)
		if err := os.MkdirAll(dir, 0750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "Song.rpp"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(tree.single, filepath.Join(tree.root, "Alias")); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	shallow, err := r.ReviewScan(scope, root.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = r.CommitTreeScan(ctx, scope, root.ID, shallow.Token, "unsafe"); !errors.Is(err, ErrConflict) {
		t.Fatal("shallow review authorized a tree", err)
	}
	review, err := r.ReviewTreeScan(scope, root.ID, shallow.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = r.CommitScan(ctx, scope, root.ID, review.Token, "wrong"); !errors.Is(err, ErrConflict) {
		t.Fatal("tree review accepted at shallow commit", err)
	}
	doc, err := r.library.Read(scope)
	if err != nil || len(doc.Entries) != 0 {
		t.Fatal("review listed projects", err)
	}
	scan, _, err := r.CommitTreeScan(ctx, scope, root.ID, review.Token, "tree")
	if err != nil || scan.Status != "complete" || !scan.IncludeSubfolders || scan.SkippedLinks != 1 {
		t.Fatalf("scan %+v %v", scan, err)
	}
	doc, err = r.library.Read(scope)
	if err != nil || len(doc.Entries) != 5 {
		t.Fatalf("entries %d %v", len(doc.Entries), err)
	}
	found := false
	for _, e := range doc.Entries {
		found = found || e.Observations[0].RelativeFolder == "Albums/Disc/Song"
		if e.Link != nil {
			t.Fatal("scan created a workspace link")
		}
	}
	if !found {
		t.Fatal("missed nested song")
	}
	again, replay, err := r.CommitTreeScan(ctx, scope, root.ID, review.Token, "tree")
	if err != nil || !replay || again.ID != scan.ID {
		t.Fatal("tree scan replay", err)
	}
}

func TestTreeCheckMatchesOnlyReviewedCompleteUnchangedListing(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	disclosure, limit := TreeScanDisclosure(nil)
	check := TreeCheck{true, root.Revision, disclosure, limit}
	ctx := t.Context()
	if same, err := r.TreeUnchanged(ctx, scope, root.ID, 3, check); err != nil || same {
		t.Fatalf("first check: %v %v", same, err)
	}
	review, err := r.ReviewTreeScan(scope, root.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.CommitTreeScan(ctx, scope, root.ID, review.Token, "first"); err != nil {
		t.Fatal(err)
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []TreeCheck{{false, root.Revision, disclosure, limit}, {true, root.Revision + 1, disclosure, limit}, {true, root.Revision, "different", limit}, {true, root.Revision, disclosure, limit + 1}} {
		if same, err := r.TreeUnchanged(ctx, scope, root.ID, doc.Revision, bad); !errors.Is(err, ErrConflict) || same {
			t.Fatalf("stale grant: %v %v", same, err)
		}
	}
	verify := func(want bool) {
		t.Helper()
		same, err := r.TreeUnchanged(ctx, scope, root.ID, doc.Revision, check)
		if err != nil || same != want {
			t.Fatalf("unchanged %v, want %v: %v", same, want, err)
		}
	}
	verify(true)
	// Filtering a song from the library must not make the next comparison
	// mistake its project marker for a new song every time.
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "omit", action: "seed", digest: "omit"},
		func(current *Document) (string, error) {
			current.Readings = []FolderReading{{SchemaVersion: readingSchemaVersion, RootID: root.ID, Revision: 1,
				Rulings: []Ruling{{Branch: "Ableton", Verdict: VerdictLeftOut, Reason: ReasonOther, ConfirmedAt: roundNow}}}}
			return "omit", nil
		}); err != nil {
		t.Fatal(err)
	}
	doc, err = r.library.Read(scope)
	if err != nil || len(doc.KeptEntries()) != len(doc.Entries)-1 {
		t.Fatalf("reading did not exclude a project: %v", err)
	}
	verify(true)
	file := filepath.Join(tree.single, "Song.rpp")
	at := roundNow.Add(-24 * time.Hour)
	if err := os.Chtimes(file, at, at); err != nil {
		t.Fatal(err)
	}
	verify(false)
	after, err := r.library.Read(scope)
	if err != nil || after.Revision != doc.Revision || len(after.Scans) != 1 {
		t.Fatalf("check wrote library: %+v %v", after.Scans, err)
	}
}

func TestTreeCheckCannotInterruptConcurrentListing(t *testing.T) {
	r, scope, _, _, root := connectedMusicRoot(t)
	start := Scan{ID: newID(), RootID: root.ID, RootRevision: root.Revision,
		RootDigest: rootDigest(scope, "scan_source", root.Path, root.FileIdentity, root.Revision),
		Status:     "running", StartedAt: time.Now().UTC()}
	_, _, err := r.library.mutate(scope, 3, operation{key: "live-scan", action: "scan_start", digest: "reviewed"},
		func(doc *Document) (string, error) {
			doc.Scans = append(doc.Scans, start)
			return start.ID, nil
		})
	if err != nil {
		t.Fatal(err)
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	disclosure, limit := TreeScanDisclosure(nil)
	same, err := r.TreeUnchanged(t.Context(), scope, root.ID, doc.Revision, TreeCheck{true, root.Revision, disclosure, limit})
	if !errors.Is(err, ErrConflict) || same {
		t.Fatalf("live scan should refuse the review: %v, %v", same, err)
	}
}

func TestTreeCheckNoticesReplacedOrOlderFactsSource(t *testing.T) {
	newest := FactsSource{File: "Song.rpp", Identity: "file1", Size: 50, ModifiedAt: roundNow}
	older := FactsSource{File: "Alternate.rpp", Identity: "file2", Size: 70, ModifiedAt: roundNow.Add(-time.Hour)}
	before := Observation{Facts: &ObservedFacts{ReadFrom: newest}, OtherFacts: []FileFacts{{ReadFrom: older}}}
	observed := Candidate{DatedFile: &newest, Files: []FactsSource{newest, older}}
	if !sameFactsSources(before, observed) {
		t.Fatal("same files reported changed")
	}
	observed.Files[1].Size++
	if sameFactsSources(before, observed) {
		t.Fatal("changed older take went unnoticed")
	}
	observed.Files[1] = older
	newest.Identity = "replacement"
	if sameFactsSources(before, observed) {
		t.Fatal("same save time hid replacement project")
	}
}
