package projectlibrary

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// splitFixture is a linked folder holding "Logic Sessions" with the named
// project folders, connected to a Base whose package declares a tags field.
func splitFixture(t *testing.T, names ...string) (*Roots, Scope, Root, string) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	music := filepath.Join(base, "Music")
	for _, name := range names {
		logicProject(t, filepath.Join(music, "Logic Sessions"), name)
	}
	r, scope, _, root := connectSideBySideRoot(t, music)
	r.library.WithTagsField(func(Scope) string { return "tags" })
	return r, scope, root, filepath.Join(music, "Logic Sessions")
}

// listAsOneRow stores the folder as one row, as a Base did before this change,
// with tags, a Key, a pass in the tagging round and a session note.
func listAsOneRow(t *testing.T, r *Roots, scope Scope, root Root, folder string, linked bool) {
	t.Helper()
	info, err := os.Lstat(folder)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := DirectoryIdentity(info)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(folder)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "one-row", action: "fixture_scan", digest: "one-row"}, func(current *Document) (string, error) {
		at := r.library.now().UTC()
		current.Scans = append(current.Scans, Scan{ID: "before", RootID: root.ID, RootRevision: root.Revision,
			RootDigest: strings.Repeat("c", 64), ResultDigest: strings.Repeat("d", 64), Status: "complete", StartedAt: at, FinishedAt: &at})
		entry := Entry{ID: "row", Revision: 1, TagsPassedAt: &at,
			Fields: Fields{Revision: 2, Source: "reviewed_user", UpdatedAt: at,
				Extra: map[string][]string{"tags": {"synthwave", "night"}, "key": {"D minor"}}},
			Observations: []Observation{{RootID: root.ID, RelativeFolder: filepath.Base(folder), FileIdentity: identity,
				Format: "logic", Alternates: names, ScanID: "before", ScannedAt: at, Availability: "available"}}}
		if linked {
			entry.Link = &ExactLink{WorkspaceID: "song-workspace", LinkID: "song-link", Revision: 1}
		}
		current.Entries = append(current.Entries, entry)
		current.Sessions = append(current.Sessions, StudioSession{ID: "note", EntryID: "row", Revision: 1, Goal: "Finish the bridge",
			Author: "owner", State: "draft", UpdatedAt: at})
		return "row", nil
	}); err != nil {
		t.Fatal(err)
	}
}

func dropFields(split ScanSplit) []string {
	var fields []string
	for _, dropped := range split.Dropped {
		fields = append(fields, dropped.Field)
	}
	return fields
}

func TestSplit_ARowOfSeveralProjectsBecomesItsSongsOnlyOnTheOwnersConfirm(t *testing.T) {
	r, scope, root, folder := splitFixture(t, "Glass Hours.logicx", "Low Tide.logicx", "Night Drive.logicx")
	listAsOneRow(t, r, scope, root, folder, false)
	ctx := context.Background()

	doc, _ := r.library.Read(scope)
	review, err := r.ReviewScan(scope, root.ID, doc.Revision)
	if err != nil || len(review.Splits) != 1 {
		t.Fatalf("review: %+v %v", review, err)
	}
	split := review.Splits[0]
	if split.Line != "Logic Sessions: 1 song becomes 3 songs." || split.Continues != "" ||
		!slices.Equal(split.Songs, []string{"Glass Hours", "Low Tide", "Night Drive"}) ||
		!slices.Equal(split.Tags, []string{"synthwave", "night"}) {
		t.Fatalf("split: %+v", split)
	}
	for _, field := range []string{"extra:key", "pass", "sessions"} {
		if !slices.Contains(dropFields(split), field) {
			t.Fatalf("the review does not name %s as dropped: %+v", field, split.Dropped)
		}
	}
	if slices.Contains(dropFields(split), "extra:tags") {
		t.Fatalf("tags named as dropped: %+v", split.Dropped)
	}

	// A scan the owner did not confirm leaves the row one row (16 needs 17).
	if scan, _, err := r.CommitScan(ctx, scope, root.ID, review.Token, "unconfirmed"); err != nil || scan.Status != "complete" {
		t.Fatalf("unconfirmed scan: %+v %v", scan, err)
	}
	doc, _ = r.library.Read(scope)
	if catalogEntry(doc, "row") == nil || len(songsIn(doc, root, "Logic Sessions")) != 1 {
		t.Fatalf("a scan without the owner's confirm split the row: %+v", songsIn(doc, root, "Logic Sessions"))
	}

	review, err = r.ReviewScan(scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	scan, replay, err := r.CommitReviewedScan(ctx, scope, root.ID, "", false, review.Token, "confirmed", true)
	if err != nil || replay || scan.Status != "complete" {
		t.Fatalf("confirmed scan: %+v %v %v", scan, replay, err)
	}
	doc, _ = r.library.Read(scope)
	songs := songsIn(doc, root, "Logic Sessions")
	if catalogEntry(doc, "row") != nil || len(songs) != 3 {
		t.Fatalf("after the confirm: row kept or songs missing: %+v", songs)
	}
	for name, song := range songs {
		observed := observationFor(song, root.ID)
		if observed.Project == nil || observed.Availability != "available" ||
			!slices.Equal(song.Fields.Extra["tags"], []string{"synthwave", "night"}) || song.Fields.Extra["key"] != nil ||
			song.TagsPassedAt != nil {
			t.Fatalf("%s after the split: %+v", name, song)
		}
	}
	for _, session := range doc.Sessions {
		if session.EntryID == "row" {
			t.Fatalf("a session note of the replaced row was kept: %+v", session)
		}
	}
	if doc.Digest == nil || doc.Digest.New != 3 || doc.Digest.Unavailable != 0 {
		t.Fatalf("digest: %+v", doc.Digest)
	}
	// A retry of the same commit answers with the first result.
	again, replay, err := r.CommitReviewedScan(ctx, scope, root.ID, "", false, review.Token, "confirmed", true)
	if err != nil || !replay || again.ID != scan.ID {
		t.Fatalf("replay: %+v %v %v", again, replay, err)
	}
	if replayed, _ := r.library.Read(scope); len(replayed.Entries) != len(doc.Entries) {
		t.Fatalf("a replay changed the songs: %d, was %d", len(replayed.Entries), len(doc.Entries))
	}
}

func TestSplit_ARowThatHeldOneProjectContinuesAsItsSong(t *testing.T) {
	r, scope, root, folder := splitFixture(t, "Low Tide.logicx")
	ctx := context.Background()
	first := scanSideBySide(t, r, scope, root, "first")
	row := songsIn(first, root, "Logic Sessions")["Logic Sessions"]
	if row.ID == "" || observationFor(row, root.ID).Project != nil {
		t.Fatalf("one project folder in a folder is its folder's song: %+v", row)
	}
	at := time.Now().UTC()
	if _, _, err := r.library.mutate(scope, first.Revision, operation{key: "row-fields", action: "fixture_fields", digest: "f"}, func(current *Document) (string, error) {
		entry := catalogEntry(*current, row.ID)
		entry.Fields.Extra = map[string][]string{"tags": {"ambient"}, "key": {"F major"}}
		entry.Fields.Revision, entry.Fields.Source, entry.Fields.UpdatedAt = 1, "reviewed_user", at
		entry.TagsPassedAt = &at
		return row.ID, nil
	}); err != nil {
		t.Fatal(err)
	}
	logicProject(t, folder, "Low Tide alt.logicx")
	// A scan nobody reviewed (a caller's own) keeps the row and what it listed.
	scanSideBySide(t, r, scope, root, "unreviewed")

	doc, _ := r.library.Read(scope)
	review, err := r.ReviewScan(scope, root.ID, doc.Revision)
	if err != nil || len(review.Splits) != 1 || review.Splits[0].Continues != "Low Tide" || len(review.Splits[0].Dropped) != 0 ||
		review.Splits[0].Line != "Logic Sessions: 1 song becomes 2 songs." {
		t.Fatalf("review: %+v %v", review.Splits, err)
	}
	if _, _, err := r.CommitReviewedScan(ctx, scope, root.ID, "", false, review.Token, "confirm", true); err != nil {
		t.Fatal(err)
	}
	doc, _ = r.library.Read(scope)
	songs := songsIn(doc, root, "Logic Sessions")
	kept, added := songs["Low Tide"], songs["Low Tide alt"]
	if kept.ID != row.ID || observationFor(kept, root.ID).Project == nil || kept.TagsPassedAt == nil ||
		!slices.Equal(kept.Fields.Extra["key"], []string{"F major"}) || len(songs) != 2 {
		t.Fatalf("the row did not continue as its project's song: %+v", songs)
	}
	if added.ID == "" || added.ID == row.ID || !slices.Equal(added.Fields.Extra["tags"], []string{"ambient"}) ||
		added.Fields.Extra["key"] != nil || added.TagsPassedAt != nil {
		t.Fatalf("the new song: %+v", added)
	}
}

// A one-row folder the owner renames is still that row: today's relink rule
// carries it, and no scan alone splits it (22).
func TestSplit_ARenamedOneRowFolderKeepsItsRow(t *testing.T) {
	r, scope, root, folder := splitFixture(t, "A.logicx", "B.logicx")
	listAsOneRow(t, r, scope, root, folder, false)
	renamed := filepath.Join(filepath.Dir(folder), "Logic Sessions 2025")
	if err := os.Rename(folder, renamed); err != nil {
		t.Fatal(err)
	}
	doc := scanSideBySide(t, r, scope, root, "after-rename")
	row := catalogEntry(doc, "row")
	if row == nil {
		t.Fatal("the renamed row is gone")
	}
	observed := observationFor(*row, root.ID)
	if observed.RelativeFolder != "Logic Sessions 2025" || observed.Project != nil || observed.Availability != "available" ||
		!slices.Equal(row.Fields.Extra["key"], []string{"D minor"}) {
		t.Fatalf("the renamed row: %+v", row)
	}
	if songs := songsIn(doc, root, "Logic Sessions 2025"); len(songs) != 1 {
		t.Fatalf("a scan alone split a renamed row: %+v", songs)
	}
}

func TestSplit_AFolderChangedSinceItsReviewAppliesNothing(t *testing.T) {
	r, scope, root, folder := splitFixture(t, "A.logicx", "B.logicx", "C.logicx")
	listAsOneRow(t, r, scope, root, folder, false)
	doc, _ := r.library.Read(scope)
	review, err := r.ReviewScan(scope, root.ID, doc.Revision)
	if err != nil || len(review.Splits) != 1 {
		t.Fatalf("review: %+v %v", review, err)
	}
	logicProject(t, folder, "D.logicx")
	before, _ := r.library.Read(scope)
	if _, _, err := r.CommitReviewedScan(context.Background(), scope, root.ID, "", false, review.Token, "changed", true); !errors.Is(err, ErrSplitChanged) {
		t.Fatalf("a changed folder was applied: %v", err)
	}
	after, _ := r.library.Read(scope)
	if after.Revision != before.Revision || catalogEntry(after, "row") == nil {
		t.Fatalf("something changed: revision %d → %d", before.Revision, after.Revision)
	}
	// The review drawn again shows the folder as it is now.
	review, err = r.ReviewScan(scope, root.ID, after.Revision)
	if err != nil || len(review.Splits) != 1 || len(review.Splits[0].Songs) != 4 {
		t.Fatalf("fresh review: %+v %v", review.Splits, err)
	}
}

func TestSplit_ARowOnTheMapAndAPartialListingSplitNothing(t *testing.T) {
	r, scope, root, folder := splitFixture(t, "A.logicx", "B.logicx")
	listAsOneRow(t, r, scope, root, folder, true)
	doc, _ := r.library.Read(scope)
	if plan := r.reviewSplitPlan(scope, doc, root, nil, false); len(plan) != 0 {
		t.Fatalf("a row on the map was planned to split (6.1): %+v", plan)
	}

	r2, scope2, root2, folder2 := splitFixture(t, "A.logicx", "B.logicx")
	listAsOneRow(t, r2, scope2, root2, folder2, false)
	doc2, _ := r2.library.Read(scope2)
	plan := r2.reviewSplitPlan(scope2, doc2, root2, nil, false)
	if len(plan) != 1 {
		t.Fatalf("plan: %+v", plan)
	}
	observed, err := r2.Discover(context.Background(), scope2, root2.ID)
	if err != nil {
		t.Fatal(err)
	}
	observed.PartialReason = "time"
	entries, _ := cloneEntries(doc2.Entries)
	prepared := doc2
	prepared.Entries = entries
	if err := cloneSplitRecords(&prepared); err != nil {
		t.Fatal(err)
	}
	scan := Scan{ID: "partial", RootID: root2.ID, RootRevision: root2.Revision}
	if _, err := reconcileCandidatesSplitting(&prepared, scan, observed, root2, workspace.NewInMemoryStore(), scope2,
		&splitConsent{items: plan, tagsField: "tags", at: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	if catalogEntry(prepared, "row") == nil || len(songsIn(prepared, root2, "Logic Sessions")) != 1 {
		t.Fatalf("a partial listing split a row (25): %+v", songsIn(prepared, root2, "Logic Sessions"))
	}
}
