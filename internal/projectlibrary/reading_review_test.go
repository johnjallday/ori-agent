package projectlibrary

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func reviewOf(t *testing.T, r *Roots, scope Scope, rootID string) *ReviewView {
	t.Helper()
	view, err := r.library.Readings(scope)
	if err != nil {
		t.Fatal(err)
	}
	for _, folder := range view.Folders {
		if folder.RootID == rootID {
			return folder.Review
		}
	}
	return nil
}

func pictureOf(t *testing.T, review *ReviewView, id string) ReviewPicture {
	t.Helper()
	for _, picture := range review.Pictures {
		if picture.ID == id {
			return picture
		}
	}
	t.Fatalf("no picture %q in %+v", id, review.Pictures)
	return ReviewPicture{}
}

func entryIDsAt(t *testing.T, r *Roots, scope Scope, folders ...string) []string {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, entry := range doc.Entries {
		for _, observed := range entry.Observations {
			if slices.Contains(folders, filepath.ToSlash(observed.RelativeFolder)) {
				ids = append(ids, entry.ID)
			}
		}
	}
	slices.Sort(ids)
	return ids
}

func sortedCopy(ids []string) []string {
	out := slices.Clone(ids)
	slices.Sort(out)
	return out
}

func TestAReviewDrawsEverySongOnceInOnePictureFromTheSavedListing(t *testing.T) {
	r, scope, root := readingLibrary(t)
	suggestReading(t, r, scope, root, "s1",
		SuggestedRuling{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1, Note: "One folder per album."},
		leaveOut("Templates", ReasonTemplate), leaveOut("Backups", ReasonBackup))
	review := reviewOf(t, r, scope, root.ID)
	if review == nil || review.SuggestedBy != "Keeper" || review.Shown != 7 || review.Count != 7 {
		t.Fatalf("review = %+v", review)
	}
	var kinds []string
	for _, picture := range review.Pictures {
		kinds = append(kinds, picture.ID)
	}
	want := []string{"kept:" + branchID(root.ID, "Albums"), "left_out:" + ReasonTemplate, "left_out:" + ReasonBackup, "loose"}
	if !slices.Equal(kinds, want) {
		t.Fatalf("pictures = %q, want %q", kinds, want)
	}
	albums := pictureOf(t, review, want[0])
	if albums.Kind != PictureGroups || albums.Name != "Albums" || albums.Count != 3 || albums.Sentence != "One folder per album." ||
		len(albums.Tiles) != 2 || albums.Tiles[0] != (ReviewTile{Name: "Blue", Count: 2}) || albums.Tiles[1] != (ReviewTile{Name: "Red", Count: 1}) ||
		len(albums.Leaves) != 0 || !slices.Equal(albums.Rulings, []string{branchID(root.ID, "Albums")}) {
		t.Fatalf("albums = %+v", albums)
	}
	backups := pictureOf(t, review, want[2])
	if backups.Count != 2 || len(backups.Folders) != 1 || backups.Folders[0].Name != "Backups" || backups.Folders[0].Count != 2 ||
		!slices.Equal(sortedCopy(backups.Leaves), entryIDsAt(t, r, scope, "Backups/One old", "Backups/Two old")) {
		t.Fatalf("backups = %+v", backups)
	}
	loose := pictureOf(t, review, "loose")
	if loose.Count != 1 || len(loose.Saved) != 1 || loose.Saved[0] == "" || review.LooseDigest == "" || len(loose.Rulings) != 0 {
		t.Fatalf("loose = %+v (digest %q)", loose, review.LooseDigest)
	}
	// The suggestion itself is still in the view, unchanged.
	view, _ := r.library.Readings(scope)
	if view.Folders[0].Suggestion == nil || len(view.Folders[0].Suggestion.Rulings) != 3 {
		t.Fatalf("suggestion = %+v", view.Folders[0].Suggestion)
	}
}

func TestSavingAReviewMarksItsLooseSongsReadSoOnlyNewOnesAreAskedAbout(t *testing.T) {
	r, scope, root := readingLibrary(t)
	saved := suggestReading(t, r, scope, root, "s1",
		SuggestedRuling{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1}, leaveOut("Backups", ReasonBackup))
	review := reviewOf(t, r, scope, root.ID)
	// Templates and Loose are loose: no ruling reaches them.
	if got := pictureOf(t, review, "loose").Count; got != 2 {
		t.Fatalf("loose = %d", got)
	}
	doc, _ := r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 7 {
		t.Fatalf("uncovered before = %d", got)
	}
	result, _, err := r.library.SaveReview(scope, root.ID, ReviewDecision{SuggestionID: saved.ID,
		Ticked: pictureOf(t, review, "kept:"+branchID(root.ID, "Albums")).Rulings, LooseDigest: review.LooseDigest}, "save-1")
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || result.Declined != 1 || result.Seen != 2 || result.LooseOutOfDate {
		t.Fatalf("save = %+v", result)
	}
	doc, _ = r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 0 {
		t.Fatalf("uncovered after = %d: songs the owner saw are asked about again", got)
	}
	// Unticked Backups is the owner's no: it stays listed.
	wantNames(t, r, scope, "One", "Two", "Three", "Templates", "One old", "Two old", "Loose")
	// A song added later is the only one asked about.
	full := filepath.Join(root.Path, "Fresh", "fresh.rpp")
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	rescan(t, r, scope, root, "", "again")
	doc, _ = r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 1 {
		t.Fatalf("uncovered after a new song = %d", got)
	}
	// A retried save replays its first result.
	again, replay, err := r.library.SaveReview(scope, root.ID, ReviewDecision{SuggestionID: saved.ID,
		Ticked: pictureOf(t, review, "kept:"+branchID(root.ID, "Albums")).Rulings, LooseDigest: review.LooseDigest}, "save-1")
	if err != nil || !replay || again.Seen != 2 {
		t.Fatalf("replay = %+v %v %v", again, replay, err)
	}
}

func TestALooseSetThatChangedSinceItWasDrawnIsNotMarkedRead(t *testing.T) {
	r, scope, root := readingLibrary(t)
	saved := suggestReading(t, r, scope, root, "s1", leaveOut("Backups", ReasonBackup))
	review := reviewOf(t, r, scope, root.ID)
	full := filepath.Join(root.Path, "Fresh", "fresh.rpp")
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	rescan(t, r, scope, root, "", "again")
	result, _, err := r.library.SaveReview(scope, root.ID, ReviewDecision{SuggestionID: saved.ID,
		Ticked: []string{branchID(root.ID, "Backups")}, LooseDigest: review.LooseDigest}, "save-1")
	if err != nil {
		t.Fatal(err)
	}
	if !result.LooseOutOfDate || result.Seen != 0 || result.Applied+result.OutOfDate != 1 {
		t.Fatalf("save = %+v", result)
	}
	doc, _ := r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got == 0 {
		t.Fatal("songs the owner never saw were marked read")
	}
}

func TestAReviewCountsWhatATickWouldLeaveOutAndNeverASetUpSong(t *testing.T) {
	r, scope, root := readingLibrary(t)
	suggestReading(t, r, scope, root, "s1", leaveOut("Backups", ReasonBackup))
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	for i := range doc.Entries {
		if filepath.ToSlash(doc.Entries[i].Observations[0].RelativeFolder) == "Backups/One old" {
			doc.Entries[i].Link = &ExactLink{WorkspaceID: "ws", LinkID: "link", Revision: 1}
		}
	}
	view := doc.readingsView()
	review := view.Folders[0].Review
	backups := pictureOf(t, review, "left_out:"+ReasonBackup)
	if backups.Stays != 1 || backups.Folders[0].Stays != 1 ||
		!slices.Equal(backups.Leaves, entryIDsAt(t, r, scope, "Backups/Two old")) {
		t.Fatalf("backups = %+v", backups)
	}
}
