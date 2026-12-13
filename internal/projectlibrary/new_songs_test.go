package projectlibrary

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The lead brings up tagging (lead-brings-up-tags): a scan on a Base with a
// tags field keeps the IDs of the songs it created, the summary counts those
// still without tags and passes, and a round opened from the lead's line puts
// them first. Nothing here is a model turn or an agent.

func declaresTags(Scope) string { return "tags" }

// seedNewSongs stands in for a scan that created ids: the digest of the
// fixture's scan, with the songs it created beside it.
func seedNewSongs(t *testing.T, s *Store, scope Scope, ids ...string) {
	t.Helper()
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "new-songs-" + strings.Join(ids, ","), action: "seed", digest: "fixture"},
		func(current *Document) (string, error) {
			current.Digest = &LibraryDigest{ScanID: "scan-music", RootID: "music", ScannedAt: roundNow,
				Coverage: "complete", Projects: len(current.Entries), New: len(ids)}
			current.NewSongs = &NewSongs{ScanID: "scan-music", Entries: ids}
			return "new-songs", nil
		}); err != nil {
		t.Fatal(err)
	}
}

func newUntagged(t *testing.T, s *Store, scope Scope) int {
	t.Helper()
	summary, err := s.Summary(scope)
	if err != nil {
		t.Fatal(err)
	}
	return summary.NewUntagged
}

func TestNewSongs_AScanKeepsTheSongsItCreatedOnlyOnABaseWithTags(t *testing.T) {
	_, scope, roots, file, _, installed := activationFixture(t)
	roots.library = NewStore(file).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(installed).
		WithTagsField(declaresTags)
	doc, err := roots.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	rootID := doc.Roots[0].ID
	first := scanRoot(t, roots, scope, rootID, "new-songs-scan")
	stored, err := roots.library.Read(scope)
	if err != nil || stored.Digest == nil || stored.Digest.New == 0 || stored.NewSongs == nil ||
		stored.NewSongs.ScanID != first.ID || len(stored.NewSongs.Entries) != stored.Digest.New {
		t.Fatalf("the scan's new songs: %+v %+v %v", stored.Digest, stored.NewSongs, err)
	}
	summary, err := roots.library.Summary(scope)
	if err != nil || summary.NewUntagged != stored.Digest.New {
		t.Fatalf("every new song has no tags yet: %d of %d %v", summary.NewUntagged, stored.Digest.New, err)
	}
	// The summary carries the count, never the songs' IDs, names or paths.
	encoded, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range stored.NewSongs.Entries {
		if strings.Contains(string(encoded), id) {
			t.Fatalf("summary names a new song: %s", encoded)
		}
	}
	// The digest itself, and so the scan review's prompt, is what it was.
	if strings.Contains(managerRunUserPrompt(*stored.Digest), "tag") {
		t.Fatalf("the scan review heard about tags: %s", managerRunUserPrompt(*stored.Digest))
	}
	// A second scan finds nothing new: the line goes with the scan it belonged to.
	scanRoot(t, roots, scope, rootID, "new-songs-rescan")
	again, err := roots.library.Read(scope)
	if err != nil || again.Digest == nil || again.Digest.New != 0 || again.NewSongs != nil {
		t.Fatalf("a rescan with nothing new keeps new songs: %+v %+v %v", again.Digest, again.NewSongs, err)
	}
	if got := newUntagged(t, roots.library, scope); got != 0 {
		t.Fatalf("after a rescan with nothing new: %d", got)
	}

	// A Base whose package declares no tags field keeps no IDs at all.
	_, plainScope, plain, plainFile, _, plainInstalled := activationFixture(t)
	plain.library = NewStore(plainFile).WithProviderEvidence(alwaysProviderEvidence).WithInstalledPlugins(plainInstalled)
	plainDoc, err := plain.library.Read(plainScope)
	if err != nil {
		t.Fatal(err)
	}
	scanRoot(t, plain, plainScope, plainDoc.Roots[0].ID, "plain-scan")
	if after, err := plain.library.Read(plainScope); err != nil || after.Digest == nil || after.Digest.New == 0 || after.NewSongs != nil {
		t.Fatalf("a Base without tags kept new songs: %+v %v", after.NewSongs, err)
	}
}

func TestNewSongs_SummaryCountsNewSongsUntilTaggedOrPassed(t *testing.T) {
	seeded, scope := seedRoundLibrary(t, roundSongs())
	s := NewStore(seeded.workspaces).WithTagsField(declaresTags)
	if got := newUntagged(t, s, scope); got != 0 {
		t.Fatalf("no scan created a song yet: %d", got)
	}
	seedNewSongs(t, s, scope, "loose a", "loose b", "loose c")
	if got := newUntagged(t, s, scope); got != 3 {
		t.Fatalf("three new songs with no tags: %d", got)
	}
	yes := true
	if _, err := s.CommitBulkFields(scope, []BulkFieldsEntry{
		{EntryID: "loose a", Tags: &TagsPatch{ID: "tags", Add: []string{"ambient"}}},
		{EntryID: "loose b", Pass: &yes},
	}, FieldsPatch{}, "tag-and-pass", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := newUntagged(t, s, scope); got != 1 {
		t.Fatalf("one tagged and one passed leave one: %d", got)
	}
	// The song list's own count is unchanged: it still counts the passed song.
	page, err := s.QueryFolderSections(scope, Search{PageSize: 1, TagsField: "tags"})
	if err != nil || page.Untagged != 19 {
		t.Fatalf("the list's untagged count: %d %v", page.Untagged, err)
	}
	// No tags field, a read-only Base: no count.
	if got := newUntagged(t, NewStore(seeded.workspaces), scope); got != 0 {
		t.Fatalf("a Base without a tags field: %d", got)
	}
	readOnly := NewStore(seeded.workspaces).WithTagsField(declaresTags).
		WithProviderEvidence(func(Scope, *workspace.Workspace) bool { return false })
	if got := newUntagged(t, readOnly, scope); got != 0 {
		t.Fatalf("a read-only Base: %d", got)
	}
	// The digest's folder disconnected: its new songs go with it.
	doc, err := s.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.mutate(scope, doc.Revision, operation{key: "revoke", action: "seed", digest: "fixture"},
		func(current *Document) (string, error) {
			revoked := roundNow.Add(time.Hour)
			current.Roots[0].RevokedAt = &revoked
			return "revoke", nil
		}); err != nil {
		t.Fatal(err)
	}
	if got := newUntagged(t, s, scope); got != 0 {
		t.Fatalf("a disconnected folder's new songs: %d", got)
	}
}

func TestNewSongs_ARoundFromTheLeadsLinePutsThemFirst(t *testing.T) {
	seeded, scope := seedRoundLibrary(t, roundSongs())
	s := NewStore(seeded.workspaces).WithTagsField(declaresTags)
	seedNewSongs(t, s, scope, "album 3", "loose a")
	newFirst := func() TagRound {
		t.Helper()
		round, err := s.TagRoundNewFirst(scope, "tags", nil, "UTC", time.Time{})
		if err != nil {
			t.Fatal(err)
		}
		return round
	}
	// A new song never shares a batch with the songs that were there before:
	// album 3 alone, from its folder, then loose a, then the round's own order.
	round := newFirst()
	if got := batchIDs(round); got != "album 3" || round.Left != 20 || round.Batch.Label != "Album One" {
		t.Fatalf("new songs first: %q %+v", got, round.Batch)
	}
	if got := batchIDs(roundOf(t, s, scope)); got != "album 1,album 2,album 3,album 4,album 5,album 6" {
		t.Fatalf("an ordinary round keeps its own order: %s", got)
	}
	if _, err := s.CommitBulkFields(scope, batchSave(round, nil), FieldsPatch{}, "pass-album-3", "owner"); err != nil {
		t.Fatal(err)
	}
	round = newFirst()
	if got := batchIDs(round); got != "loose a" || round.Batch.By != TagBatchYear {
		t.Fatalf("then the other new song: %q %+v", got, round.Batch)
	}
	if _, err := s.CommitBulkFields(scope, batchSave(round, map[string][]string{"loose a": {"ambient"}}), FieldsPatch{},
		"tag-loose-a", "owner"); err != nil {
		t.Fatal(err)
	}
	if got := batchIDs(newFirst()); got != "album 1,album 2,album 4,album 5,album 6" {
		t.Fatalf("then the rest in the round's own order: %s", got)
	}
	if got := newUntagged(t, s, scope); got != 0 {
		t.Fatalf("every new song tagged or passed: %d", got)
	}
}

func TestNewSongs_DocumentRejectsForgedNewSongs(t *testing.T) {
	seeded, scope := seedRoundLibrary(t, roundSongs())
	s := NewStore(seeded.workspaces).WithTagsField(declaresTags)
	seedNewSongs(t, s, scope, "loose a", "loose b")
	doc, err := s.Read(scope)
	if err != nil || doc.NewSongs == nil || !doc.valid(scope) {
		t.Fatalf("baseline: %+v %v", doc.NewSongs, err)
	}
	for name, forge := range map[string]func(*Document){
		"another scan":       func(d *Document) { d.NewSongs.ScanID = "scan-other" },
		"more than new":      func(d *Document) { d.NewSongs.Entries = append(d.NewSongs.Entries, "loose c") },
		"a song twice":       func(d *Document) { d.NewSongs.Entries[1] = d.NewSongs.Entries[0] },
		"no songs":           func(d *Document) { d.NewSongs.Entries = nil },
		"an empty id":        func(d *Document) { d.NewSongs.Entries[0] = "" },
		"without its digest": func(d *Document) { d.Digest = nil },
	} {
		forged := doc
		copied := NewSongs{ScanID: doc.NewSongs.ScanID, Entries: append([]string(nil), doc.NewSongs.Entries...)}
		forged.NewSongs = &copied
		forge(&forged)
		if forged.valid(scope) {
			t.Fatalf("%s: forged new songs accepted: %+v", name, forged.NewSongs)
		}
	}
}
