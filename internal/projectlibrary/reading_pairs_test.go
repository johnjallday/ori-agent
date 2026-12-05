package projectlibrary

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestAVersionMarkIsTakenOffTheEndOfANameAndAPartNumberIsNot(t *testing.T) {
	cases := []struct {
		name, stem   string
		marked, bare bool
	}{
		{"Glass Hours", "glass hours", false, false},
		{"Glass Hours v1", "glass hours", true, false},
		{"Glass_Hours_V2.1", "glass_hours", true, false},
		{"Low Tide old", "low tide", true, false},
		{"Paper Moons copy", "paper moons", true, false},
		{"Paper Moons - Copy 2", "paper moons", true, false},
		{"Paper Moons (2)", "paper moons", true, false},
		{"Late Signal [backup]", "late signal", true, false},
		{"Second Wind 2024-05-01", "second wind", true, false},
		{"Second Wind 20240501", "second wind", true, false},
		{"Night Drive version 3 old", "night drive", true, false},
		{"Song 2", "song", false, true},
		{"Interlude Part 2", "interlude part 2", false, false},
		{"Movement 3", "movement 3", false, false},
		{"Old Radio", "old radio", false, false},
		{"v2", "v2", false, false},
		{"2024-05-01", "2024-05-01", false, false},
	}
	for _, c := range cases {
		stem, marked, bare := versionStem(c.name)
		if stem != c.stem || marked != c.marked || bare != c.bare {
			t.Errorf("versionStem(%q) = %q, %v, %v; want %q, %v, %v", c.name, stem, marked, bare, c.stem, c.marked, c.bare)
		}
	}
}

// habitsDocument is a library of habitsLibrary's songs as a scan saves them,
// with no disk: one linked folder, every song available.
func habitsDocument(scale int, now time.Time) Document {
	songs, _ := habitsLibrary(scale)
	doc := Document{Roots: []Root{{ID: "songs", Path: "/demo/Song Library", FileIdentity: "root", Revision: 1, ApprovedAt: now}}}
	for i, song := range songs {
		doc.Entries = append(doc.Entries, Entry{ID: fmt.Sprintf("song-%03d", i), Revision: 1,
			Fields: Fields{DisplayName: filepath.Base(song.rel)},
			Observations: []Observation{{RootID: "songs", RelativeFolder: song.rel, FileIdentity: fmt.Sprintf("id-%03d", i),
				FileModifiedAt: now.Add(-time.Duration(song.daysAgo) * 24 * time.Hour), Availability: "available"}}})
	}
	return doc
}

func pairNames(pairs []versionPair) []string {
	var names []string
	for _, pair := range pairs {
		var members []string
		for _, member := range pair.members {
			members = append(members, member.folder)
		}
		names = append(names, strings.Join(members, " > "))
	}
	slices.Sort(names)
	return names
}

func TestOriFindsEveryOlderVersionOfTheAcceptanceLibraryAndNoneThatOnlyLooksLikeOne(t *testing.T) {
	doc := habitsDocument(0, time.Now().UTC())
	pairs := doc.versionPairs("songs", doc.readingIndex(), nil)
	want := []string{"Glass Hours > Glass Hours v1", "Late Signal > Late Signal backup", "Low Tide > Low Tide old",
		"Night Drive v2 > Night Drive v1", "Paper Moons > Paper Moons copy", "Second Wind > Second Wind 2024-05-01"}
	if got := pairNames(pairs); !slices.Equal(got, want) {
		t.Fatalf("pairs = %q\nwant %q", got, want)
	}
	for _, pair := range pairs {
		if pair.keep != pair.members[0].folder || pair.why != "" {
			t.Fatalf("%s: keep %q why %q: the newer save stays", pair.members[0].folder, pair.keep, pair.why)
		}
	}
}

// Group 2.0's settle-first measurement (findings-home-songs-habits.md): Ori
// finds every pair of the scale libraries by name and save time with no model,
// while the manager paging through the outline cannot name them inside one
// turn after a scan.
func TestOriFindsEveryOlderVersionAtTwoHundredAndFiveHundredSongs(t *testing.T) {
	for _, scale := range []int{200, 500} {
		songs, want := habitsLibrary(scale)
		if len(songs) != scale {
			t.Fatalf("the %d library has %d songs", scale, len(songs))
		}
		doc := habitsDocument(scale, time.Now().UTC())
		started := time.Now()
		pairs := doc.versionPairs("songs", doc.readingIndex(), nil)
		took := time.Since(started)
		if len(pairs) != want {
			t.Fatalf("%d songs: %d pairs, want %d: %q", scale, len(pairs), want, pairNames(pairs))
		}
		root := doc.outlineTrees(nil)[0]
		loose := len(root.folders[""].children)
		t.Logf("%d songs: Ori found %d of %d pairs in %s with no model; the linked folder holds %d folders at its top",
			scale, len(pairs), want, took.Round(time.Microsecond), loose)
	}
}

func TestThePagingAlternativeCannotNameEveryOlderVersionInOneTurn(t *testing.T) {
	system := managerReadingSystemPrompt + strings.Repeat("g", 2400) // the package's guidance is about this long
	for _, scale := range []int{200, 500} {
		doc := habitsDocument(scale, time.Now().UTC())
		_, want := habitsLibrary(scale)
		outline := doc.outline(nil)
		top, _ := json.Marshal(outline)
		var pages [][]byte
		for page := 0; ; page++ {
			result, err := doc.openBranch(nil, branchID("songs", ""), page)
			if err != nil {
				t.Fatal(err)
			}
			encoded, _ := json.Marshal(result)
			pages = append(pages, encoded)
			if result.NextPage == 0 {
				break
			}
		}
		read := len(top)
		for _, page := range pages {
			read += len(page)
		}
		// One call reads the outline and every page at once (tool calls in
		// parallel), the next suggests: the second call carries all of it.
		first := estimateRulesTokens(system) + 60
		second := first + estimateRulesTokens(strings.Repeat("x", read))
		tokens := first + second + 2*managerRunMaxTokens
		calls := 1 + len(pages) + 1
		t.Logf("%d songs: outline %d B, %d pages of the top folder (%d B), %d tool calls, about %d tokens of %d; "+
			"%d pairs to name, at most %d rulings a suggestion",
			scale, len(top), len(pages), read-len(top), calls, tokens, DefaultManagerTokenBudget, want, maxSuggestedRulings)
		if want <= maxSuggestedRulings {
			t.Fatalf("the scale library has %d pairs: one suggestion could name them", want)
		}
		// At 500 even the reading needs more tool calls than a whole turn has,
		// and its tokens come within a few hundred of the budget.
		if scale == 500 && calls <= managerRunMaxToolCalls {
			t.Fatalf("paging 500 songs fits the turn's %d tool calls (%d)", managerRunMaxToolCalls, calls)
		}
	}
}

func TestPairsSayWhyTheyKeepEveryFolderUntilTheOwnerChooses(t *testing.T) {
	now := time.Now().UTC()
	doc := Document{Roots: []Root{{ID: "r", Path: "/x", FileIdentity: "root", Revision: 1, ApprovedAt: now}}}
	add := func(id, folder string, saved time.Time, linked bool) {
		entry := Entry{ID: id, Revision: 1, Observations: []Observation{{RootID: "r", RelativeFolder: folder,
			FileIdentity: "id-" + id, FileModifiedAt: saved, Availability: "available"}}}
		if linked {
			entry.Link = &ExactLink{WorkspaceID: "ws-" + id, LinkID: "l", Revision: 1}
		}
		doc.Entries = append(doc.Entries, entry)
	}
	add("a", "Same", now, false)
	add("b", "Same copy", now.Add(-20*time.Second), false)
	add("c", "Tri v1", now.Add(-48*time.Hour), false)
	add("d", "Tri v2", now.Add(-24*time.Hour), false)
	add("e", "Tri v3", now, false)
	add("f", "Kept", now, false)
	add("g", "Kept old", now.Add(-24*time.Hour), true)
	add("h", "Beat 1", now, false)
	add("i", "Beat 2", now.Add(-time.Hour), false)
	add("j", "Song", now, false)
	add("k", "Song 2", now.Add(-time.Hour), false)
	add("l", "Sub/Song old", now.Add(-time.Hour), false) // another place
	add("m", "Both set up", now, true)
	add("n", "Both set up v1", now.Add(-time.Hour), true)
	why := map[string]string{}
	keep := map[string]string{}
	for _, pair := range doc.versionPairs("r", doc.readingIndex(), nil) {
		why[pair.members[0].folder], keep[pair.members[0].folder] = pair.why, pair.keep
	}
	want := map[string]string{"Same": PairWhySameTime, "Tri v3": PairWhySeveral, "Kept": PairWhySetUp, "Song": ""}
	if len(why) != len(want) {
		t.Fatalf("pairs = %v", why)
	}
	for first, reason := range want {
		if got, ok := why[first]; !ok || got != reason {
			t.Errorf("%s: why %q, want %q", first, got, reason)
		}
	}
	if keep["Song"] != "Song" || keep["Same"] != "" || keep["Kept"] != "" {
		t.Fatalf("keep = %v", keep)
	}
}

func habitsLibraryOnDisk(t *testing.T, folders ...string) (*Roots, Scope, Root) {
	t.Helper()
	paths := make([]string, 0, len(folders))
	for _, folder := range folders {
		paths = append(paths, folder+"/"+filepath.Base(folder)+".rpp")
	}
	r, scope, root := deepMusicRoot(t, paths...)
	var nested []string
	for _, folder := range folders {
		if parent, _ := parentBranch(folder); parent != "" && !slices.Contains(nested, parent) {
			nested = append(nested, parent)
		}
	}
	// Older first: each later file is saved a day later.
	at := time.Now().Add(-72 * time.Hour)
	for _, folder := range folders {
		file := filepath.Join(root.Path, filepath.FromSlash(folder), filepath.Base(folder)+".rpp")
		saved := at
		if strings.HasSuffix(folder, " old") || strings.HasSuffix(folder, " v1") {
			saved = at.Add(-24 * time.Hour)
		}
		if err := os.Chtimes(file, saved, saved); err != nil {
			t.Fatal(err)
		}
		at = at.Add(time.Hour)
	}
	walkScopes(t, r, scope, root, nested, 4)
	return r, scope, root
}

// answeredRead records a read the owner asked for that ended now with no
// suggestion, as AskReading's receipt does: the review then shows what Ori
// found.
func answeredRead(t *testing.T, r *Roots, scope Scope) {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	id := readRunPrefix + newID()
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: id, action: "test_read", digest: id},
		func(current *Document) (string, error) {
			current.ProposalRuns = append(current.ProposalRuns, ProposalRun{ScanID: id, Mode: RunModeRead, Status: runFinished,
				AgentName: "Manager", Model: "test-model", StartedAt: now.Add(-time.Minute), FinishedAt: &now})
			return id, nil
		}); err != nil {
		t.Fatal(err)
	}
}

func pairsPicture(t *testing.T, r *Roots, scope Scope, rootID string) (*ReviewView, ReviewPicture) {
	t.Helper()
	review := reviewOf(t, r, scope, rootID)
	if review == nil {
		t.Fatal("no review")
	}
	return review, pictureOf(t, review, "pairs")
}

func TestOlderVersionsAreReviewedAsPairsAndSavedTheWayTheOwnerChose(t *testing.T) {
	r, scope, root := habitsLibraryOnDisk(t, "Glass", "Glass v1", "Tide", "Tide old", "Moons", "Moons old", "Loose")
	// Pairs alone make no review: they wait, listed, for the next one.
	if view := reviewOf(t, r, scope, root.ID); view != nil {
		t.Fatalf("pairs alone made a review: %+v", view)
	}
	answeredRead(t, r, scope)
	review, pairs := pairsPicture(t, r, scope, root.ID)
	if review.SuggestionID != "" || review.Shown != 7 || pairs.Count != 3 || len(pairs.Pairs) != 3 {
		t.Fatalf("review = %+v, pairs = %+v", review, pairs)
	}
	if got := pictureOf(t, review, "loose").Count; got != 4 {
		t.Fatalf("loose = %d: the folders that stay and Loose", got)
	}
	choices := make([]PairChoice, 0, 3)
	for _, pair := range pairs.Pairs {
		if pair.Keep != pair.Members[0].ID || pair.Members[1].Leaves == "" {
			t.Fatalf("pair = %+v", pair)
		}
		switch pair.Members[0].Name {
		case "Glass": // as suggested
			choices = append(choices, PairChoice{ID: pair.ID, Keep: pair.Keep})
		case "Tide": // the other way round
			choices = append(choices, PairChoice{ID: pair.ID, Keep: pair.Members[1].ID})
		case "Moons": // keep both
			choices = append(choices, PairChoice{ID: pair.ID})
		}
	}
	result, _, err := r.library.SaveReview(scope, root.ID, ReviewDecision{LooseDigest: review.LooseDigest,
		Pairs: choices, PairsTicked: true}, "pairs-save")
	if err != nil {
		t.Fatal(err)
	}
	if result.PairsLeft != 2 || result.PairsKept != 1 || result.PairsOutOfDate != 0 || result.Seen == 0 {
		t.Fatalf("save = %+v", result)
	}
	wantNames(t, r, scope, "Glass", "Tide old", "Moons", "Moons old", "Loose")
	if view := reviewOf(t, r, scope, root.ID); view != nil {
		t.Fatalf("a saved review is asked again: %+v", view)
	}
	doc, _ := r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 0 {
		t.Fatalf("uncovered = %d", got)
	}
	// A left-out older version is a confirmed ruling: Put back brings it back.
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, "Glass v1"), "back"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "Glass", "Glass v1", "Tide old", "Moons", "Moons old", "Loose")
}

func TestAnUntickedPairsPictureKeepsEveryPairAndAChangedPairIsNotTouched(t *testing.T) {
	r, scope, root := habitsLibraryOnDisk(t, "Glass", "Glass v1", "Tide", "Tide old")
	answeredRead(t, r, scope)
	review, pairs := pairsPicture(t, r, scope, root.ID)
	choices := []PairChoice{{ID: pairs.Pairs[0].ID, Keep: pairs.Pairs[0].Keep}, {ID: "p_000000000000", Keep: ""}}
	result, _, err := r.library.SaveReview(scope, root.ID, ReviewDecision{LooseDigest: review.LooseDigest, Pairs: choices}, "untick")
	if err != nil {
		t.Fatal(err)
	}
	if result.PairsLeft != 0 || result.PairsKept != 1 || result.PairsOutOfDate != 1 {
		t.Fatalf("save = %+v", result)
	}
	wantNames(t, r, scope, "Glass", "Glass v1", "Tide", "Tide old")
	// The pair not sent still waits for a review; the kept one is not asked
	// about again.
	answeredRead(t, r, scope)
	_, left := pairsPicture(t, r, scope, root.ID)
	if len(left.Pairs) != 1 || left.Pairs[0].ID == pairs.Pairs[0].ID {
		t.Fatalf("waiting pairs = %+v", left.Pairs)
	}
}

func TestANewOlderVersionAfterALaterScanWaitsForTheOwner(t *testing.T) {
	r, scope, root := habitsLibraryOnDisk(t, "Glass", "Loose")
	if view := reviewOf(t, r, scope, root.ID); view != nil {
		t.Fatalf("a library with no pairs has a review: %+v", view)
	}
	full := filepath.Join(root.Path, "Glass old", "glass.rpp")
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-240 * time.Hour)
	if err := os.Chtimes(full, old, old); err != nil {
		t.Fatal(err)
	}
	rescan(t, r, scope, root, "", "again")
	// It stays listed, and is one more folder no reading covers: the list
	// offers a read, and the review that follows shows the pair.
	wantNames(t, r, scope, "Glass", "Glass old", "Loose")
	doc, _ := r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 3 {
		t.Fatalf("uncovered = %d", got)
	}
	answeredRead(t, r, scope)
	if _, pairs := pairsPicture(t, r, scope, root.ID); len(pairs.Pairs) != 1 {
		t.Fatalf("pairs = %+v", pairs)
	}
}

func TestAPairInsideASuggestedLeftOutBranchIsThatPicturesAndAFullFolderRefusesTheSave(t *testing.T) {
	r, scope, root := habitsLibraryOnDisk(t, "Archive/Glass", "Archive/Glass v1", "Tide", "Tide old")
	suggestReading(t, r, scope, root, "s1", leaveOut("Archive", ReasonBackup))
	review, pairs := pairsPicture(t, r, scope, root.ID)
	if len(pairs.Pairs) != 1 || pairs.Pairs[0].Members[0].Name != "Tide" {
		t.Fatalf("pairs = %+v", pairs.Pairs)
	}
	if got := pictureOf(t, review, "left_out:"+ReasonBackup).Count; got != 2 {
		t.Fatalf("archive = %d", got)
	}
	// A linked folder that already records every ruling it can refuses the
	// whole save.
	doc, _ := r.library.Read(scope)
	reading := doc.reading(root.ID)
	for i := len(reading.Rulings); i < maxReadingRulings; i++ {
		reading.Rulings = append(reading.Rulings, Ruling{Branch: fmt.Sprintf("Gone %03d", i), Verdict: VerdictKept, ConfirmedAt: time.Now()})
	}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "fill", action: "test_fill", digest: "fill"},
		func(current *Document) (string, error) {
			current.Readings = doc.Readings
			return "fill", nil
		}); err != nil {
		t.Fatal(err)
	}
	review, pairs = pairsPicture(t, r, scope, root.ID)
	_, _, err := r.library.SaveReview(scope, root.ID, ReviewDecision{SuggestionID: review.SuggestionID,
		Pairs: []PairChoice{{ID: pairs.Pairs[0].ID, Keep: pairs.Pairs[0].Keep}}, PairsTicked: true}, "full")
	if err == nil || !strings.Contains(err.Error(), "most it can") {
		t.Fatalf("save into a full folder = %v", err)
	}
	wantNames(t, r, scope, "Glass", "Glass v1", "Tide", "Tide old")
}
