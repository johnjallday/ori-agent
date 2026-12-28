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
)

// readingLibrary is a listed library: two albums, loose templates and a backups
// folder of project folders.
func readingLibrary(t *testing.T) (*Roots, Scope, Root) {
	t.Helper()
	r, scope, root := deepMusicRoot(t,
		"Albums/Blue/One/one.rpp", "Albums/Blue/Two/two.rpp", "Albums/Red/Three/three.rpp",
		"Templates/drums.rpp", "Backups/One old/one.rpp", "Backups/Two old/two.rpp", "Loose/loose.rpp")
	walkScopes(t, r, scope, root, []string{"Albums/Blue", "Albums/Red", "Backups"}, 6)
	return r, scope, root
}

func rescan(t *testing.T, r *Roots, scope Scope, root Root, folder, key string) {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if folder == "" {
		review, err := r.ReviewScan(scope, root.ID, doc.Revision)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := r.CommitScan(context.Background(), scope, root.ID, review.Token, key); err != nil {
			t.Fatal(err)
		}
		return
	}
	page, err := r.ListScanScopes(scope, root.ID, doc.Revision, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range page.Rows {
		if filepath.ToSlash(row.RelativeFolder) != folder {
			continue
		}
		review, err := r.ReviewScopedScan(scope, root.ID, row.ID, doc.Revision)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := r.CommitScopedScan(context.Background(), scope, root.ID, row.ID, review.Token, key); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Fatalf("no known scope %q", folder)
}

func libraryNames(t *testing.T, r *Roots, scope Scope) map[string]string {
	t.Helper()
	groups := map[string]string{}
	query := Search{PageSize: 50}
	page, err := r.library.QueryFolderSections(scope, query)
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != len(page.Rows) {
		t.Fatalf("total %d, rows %d", page.Total, len(page.Rows))
	}
	for _, row := range page.Rows {
		groups[row.Name] = row.Group
		if row.Group != "" && (row.FolderSection == nil || row.FolderSection.Label != row.Group) {
			t.Fatalf("%s: section %+v, group %q", row.Name, row.FolderSection, row.Group)
		}
	}
	return groups
}

func sortedNames(groups map[string]string) []string {
	names := make([]string, 0, len(groups))
	for name := range groups {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

func wantNames(t *testing.T, r *Roots, scope Scope, want ...string) map[string]string {
	t.Helper()
	groups := libraryNames(t, r, scope)
	slices.Sort(want)
	if got := sortedNames(groups); !slices.Equal(got, want) {
		t.Fatalf("shelf = %q, want %q", got, want)
	}
	return groups
}

func suggestReading(t *testing.T, r *Roots, scope Scope, root Root, key string, rulings ...SuggestedRuling) ReadingSuggestion {
	t.Helper()
	saved, _, err := r.library.saveReadingSuggestion(scope, root.ID, suggestionAuthor{instanceID: "inst", name: "Keeper"}, rulings, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func confirmAll(t *testing.T, r *Roots, scope Scope, root Root, saved ReadingSuggestion, key string) ReadingConfirmation {
	t.Helper()
	var ids []string
	for _, ruling := range saved.Rulings {
		ids = append(ids, branchID(root.ID, ruling.Branch))
	}
	result, _, err := r.library.ConfirmReading(scope, root.ID, saved.ID, ids, key)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func leaveOut(branch, reason string) SuggestedRuling {
	return SuggestedRuling{Branch: branch, Verdict: VerdictLeftOut, Reason: reason}
}

func TestReadingChangesNothingUntilConfirmedThenIsFollowedByLaterScansWithNoWrite(t *testing.T) {
	r, scope, root := readingLibrary(t)
	all := []string{"One", "Two", "Three", "Templates", "One old", "Two old", "Loose"}
	if got := len(wantNames(t, r, scope, all...)); got != len(all) {
		t.Fatal(got)
	}
	saved := suggestReading(t, r, scope, root, "s1",
		SuggestedRuling{Branch: "Albums", Verdict: VerdictKept, GroupLevel: 1},
		leaveOut("Templates", ReasonTemplate), leaveOut("Backups", ReasonBackup))
	groups := wantNames(t, r, scope, all...)
	if groups["One"] != "" {
		t.Fatalf("an unconfirmed reading named a group: %+v", groups)
	}
	result := confirmAll(t, r, scope, root, saved, "c1")
	if result.Applied != 3 || result.Declined != 0 || result.OutOfDate != 0 {
		t.Fatalf("confirm = %+v", result)
	}
	groups = wantNames(t, r, scope, "One", "Two", "Three", "Loose")
	if groups["One"] != "Blue" || groups["Two"] != "Blue" || groups["Three"] != "Red" || groups["Loose"] != "" {
		t.Fatalf("groups = %+v", groups)
	}
	// A new candidate under each ruled branch follows its ruling on the next scan.
	for _, relative := range []string{"Albums/Red/Four/four.rpp", "Backups/Four old/four.rpp"} {
		full := filepath.Join(root.Path, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	rescan(t, r, scope, root, "Albums/Red", "again-red")
	rescan(t, r, scope, root, "Backups", "again-backups")
	groups = wantNames(t, r, scope, "One", "Two", "Three", "Four", "Loose")
	if groups["Four"] != "Red" {
		t.Fatalf("new candidate's group = %q", groups["Four"])
	}
	doc, _ := r.library.Read(scope)
	if doc.Digest.LeftOut != 3 || doc.Digest.Projects != 0 {
		t.Fatalf("the backups scan's digest counts left-out candidates: %+v", doc.Digest)
	}
	if got := len(doc.Entries); got != 9 {
		t.Fatalf("entries = %d: a left-out candidate must stay in the library", got)
	}
	for _, name := range []string{"Templates/drums.rpp", "Backups/One old/one.rpp"} {
		if _, err := os.Stat(filepath.Join(root.Path, filepath.FromSlash(name))); err != nil {
			t.Fatal(err)
		}
	}
}

// The Home's Songs button counts the projects it keeps: the summary's kept is
// the unfiltered search total, before and after a reading leaves some out.
func TestSummaryKeptIsTheUnfilteredSearchTotal(t *testing.T) {
	r, scope, root := readingLibrary(t)
	want := func(count int) {
		t.Helper()
		summary, err := r.library.Summary(scope)
		if err != nil {
			t.Fatal(err)
		}
		page, err := r.library.Query(scope, Search{})
		if err != nil {
			t.Fatal(err)
		}
		if summary.Kept != count || page.Total != count {
			t.Fatalf("kept = %d, search total = %d, want %d", summary.Kept, page.Total, count)
		}
	}
	want(7)
	saved := suggestReading(t, r, scope, root, "s1", leaveOut("Templates", ReasonTemplate), leaveOut("Backups", ReasonBackup))
	confirmAll(t, r, scope, root, saved, "c1")
	want(4)
}

func TestOwnersUntickPutBackAndClearWinOverLaterSuggestions(t *testing.T) {
	r, scope, root := readingLibrary(t)
	saved := suggestReading(t, r, scope, root, "s1", leaveOut("Templates", ReasonTemplate), leaveOut("Backups", ReasonBackup))
	// Untick Templates.
	result, _, err := r.library.ConfirmReading(scope, root.ID, saved.ID, []string{branchID(root.ID, "Backups")}, "c1")
	if err != nil || result.Applied != 1 || result.Declined != 1 {
		t.Fatalf("confirm = %+v %v", result, err)
	}
	wantNames(t, r, scope, "One", "Two", "Three", "Templates", "Loose")
	// The same branch again, and a fresh one: only the fresh one is saved.
	next, dropped, err := r.library.saveReadingSuggestion(scope, root.ID, suggestionAuthor{instanceID: "inst", name: "Keeper"},
		[]SuggestedRuling{leaveOut("Templates", ReasonTemplate), leaveOut("Loose", ReasonOther)}, "s2", nil)
	if err != nil || dropped != 1 || len(next.Rulings) != 1 || next.Rulings[0].Branch != "Loose" {
		t.Fatalf("suggestion = %+v dropped %d %v", next, dropped, err)
	}
	// Everything left out above it: the unticked branch still stays.
	top := suggestReading(t, r, scope, root, "s3", leaveOut("", ReasonOther))
	confirmAll(t, r, scope, root, top, "c3")
	wantNames(t, r, scope, "Templates")
	// Put back one candidate, then one whole branch.
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, "Backups/One old"), "p1"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "Templates", "One old")
	if replay, err := r.library.PutBack(scope, root.ID, branchID(root.ID, "Backups/One old"), "p1"); err != nil || !replay {
		t.Fatalf("replayed put back: %t %v", replay, err)
	}
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, "Backups/One old"), "p2"); !errors.Is(err, ErrReadingChanged) {
		t.Fatalf("put back of something kept: %v", err)
	}
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, "Backups"), "p3"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "Templates", "One old", "Two old")
	// A suggestion cannot undo either choice.
	if _, _, err := r.library.saveReadingSuggestion(scope, root.ID, suggestionAuthor{instanceID: "inst", name: "Keeper"},
		[]SuggestedRuling{leaveOut("Backups", ReasonBackup), leaveOut("Backups/One old", ReasonBackup)}, "s4", nil); !errors.Is(err, ErrNothingToSuggest) {
		t.Fatalf("suggesting against the owner: %v", err)
	}
	doc, _ := r.library.Read(scope)
	if got := doc.uncoveredCandidates(root.ID); got != 0 {
		t.Fatalf("uncovered = %d", got)
	}
	// Clear: every candidate is kept again, the choices stay, and the host asks
	// for nothing until a later confirmation.
	if _, err := r.library.ClearReading(scope, root.ID, "x1"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "One", "Two", "Three", "Templates", "One old", "Two old", "Loose")
	doc, _ = r.library.Read(scope)
	reading := doc.reading(root.ID)
	if reading.ClearedAt == nil || len(reading.Rulings) != 0 || len(reading.Pins) == 0 || doc.uncoveredCandidates(root.ID) != 0 {
		t.Fatalf("cleared reading = %+v", reading)
	}
	again := suggestReading(t, r, scope, root, "s5", leaveOut("Loose", ReasonOther))
	confirmAll(t, r, scope, root, again, "c5")
	doc, _ = r.library.Read(scope)
	if doc.reading(root.ID).ClearedAt != nil || doc.uncoveredCandidates(root.ID) == 0 {
		t.Fatal("a later confirmation did not end the clear")
	}
}

// A tick is the owner's newest word on a branch, also over a put back made while
// the suggestion waited; what it reports as applied is in force.
func TestATickAfterAPutBackIsInForce(t *testing.T) {
	r, scope, root := readingLibrary(t)
	top := suggestReading(t, r, scope, root, "s1", leaveOut("", ReasonOther))
	confirmAll(t, r, scope, root, top, "c1")
	const branch = "Backups/One old"
	waiting := suggestReading(t, r, scope, root, "s2", leaveOut(branch, ReasonBackup))
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, branch), "p1"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "One old")
	confirmAll(t, r, scope, root, waiting, "c2")
	wantNames(t, r, scope)
	// Putting it back afterwards still wins.
	if _, err := r.library.PutBack(scope, root.ID, branchID(root.ID, branch), "p2"); err != nil {
		t.Fatal(err)
	}
	wantNames(t, r, scope, "One old")
}

func TestConfirmRefusesAChangedBranchOnlyAndReplaysItsFirstResult(t *testing.T) {
	r, scope, root := readingLibrary(t)
	saved := suggestReading(t, r, scope, root, "s1", leaveOut("Templates", ReasonTemplate), leaveOut("Backups", ReasonBackup))
	full := filepath.Join(root.Path, "Backups", "Five old", "five.rpp")
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Saving a file under Templates is not a change of the branch.
	if err := os.Chtimes(filepath.Join(root.Path, "Templates", "drums.rpp"), time.Now(), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	rescan(t, r, scope, root, "Backups", "again")
	rescan(t, r, scope, root, "", "again-root")
	view, err := r.library.Readings(scope)
	if err != nil || len(view.Folders) != 1 || view.Folders[0].Suggestion == nil {
		t.Fatalf("view = %+v %v", view, err)
	}
	for _, ruling := range view.Folders[0].Suggestion.Rulings {
		if ruling.OutOfDate != (ruling.Name == "Backups") {
			t.Fatalf("review row %+v", ruling)
		}
	}
	result := confirmAll(t, r, scope, root, saved, "c1")
	if result.Applied != 1 || result.OutOfDate != 1 {
		t.Fatalf("confirm = %+v", result)
	}
	wantNames(t, r, scope, "One", "Two", "Three", "One old", "Two old", "Five old", "Loose")
	// Left unticked, a moved branch is not taken as the owner's choice either.
	doc, _ := r.library.Read(scope)
	if pins := doc.reading(root.ID).Pins; len(pins) != 0 {
		t.Fatalf("a moved branch was recorded as a choice: %+v", pins)
	}
	ids := []string{branchID(root.ID, "Backups"), branchID(root.ID, "Templates")}
	replayed, replay, err := r.library.ConfirmReading(scope, root.ID, saved.ID, ids, "c1")
	if err != nil || !replay || replayed.Applied != 1 || replayed.OutOfDate != 1 {
		t.Fatalf("replay = %+v %t %v", replayed, replay, err)
	}
	// The same key for other ticks is a conflict, a spent suggestion is gone.
	if _, _, err := r.library.ConfirmReading(scope, root.ID, saved.ID, ids[:1], "c1"); !errors.Is(err, ErrConflict) {
		t.Fatalf("key reuse: %v", err)
	}
	if _, _, err := r.library.ConfirmReading(scope, root.ID, saved.ID, ids, "c2"); !errors.Is(err, ErrReadingChanged) {
		t.Fatalf("spent suggestion: %v", err)
	}
}

func TestANewerSuggestionReplacesTheWaitingOne(t *testing.T) {
	r, scope, root := readingLibrary(t)
	first := suggestReading(t, r, scope, root, "s1", leaveOut("Templates", ReasonTemplate))
	second := suggestReading(t, r, scope, root, "s2", leaveOut("Backups", ReasonBackup))
	if _, _, err := r.library.ConfirmReading(scope, root.ID, first.ID, []string{branchID(root.ID, "Templates")}, "c1"); !errors.Is(err, ErrReadingChanged) {
		t.Fatalf("confirming a replaced suggestion: %v", err)
	}
	if _, _, err := r.library.ConfirmReading(scope, root.ID, second.ID, []string{branchID(root.ID, "Templates")}, "c2"); !errors.Is(err, ErrReadingChanged) {
		t.Fatalf("ticking an ID the suggestion does not hold: %v", err)
	}
	confirmAll(t, r, scope, root, second, "c3")
	wantNames(t, r, scope, "One", "Two", "Three", "Templates", "Loose")
	// A replayed suggestion answers with the first one, not a new one.
	saved, _, err := r.library.saveReadingSuggestion(scope, root.ID, suggestionAuthor{instanceID: "inst", name: "Keeper"},
		[]SuggestedRuling{leaveOut("Backups", ReasonBackup)}, "s2", nil)
	if !errors.Is(err, ErrReadingChanged) || saved.ID != "" {
		t.Fatalf("replay of a spent suggestion: %+v %v", saved, err)
	}
}

func TestAnEntryWithItsOwnWorkspaceStaysAndASecondFedFolderKeepsItsEntries(t *testing.T) {
	r, scope, root := readingLibrary(t)
	saved := suggestReading(t, r, scope, root, "s1", leaveOut("Backups", ReasonBackup))
	doc, _ := r.library.Read(scope)
	for i := range doc.Entries {
		if filepath.ToSlash(doc.Entries[i].Observations[0].RelativeFolder) == "Backups/One old" {
			doc.Entries[i].Link = &ExactLink{WorkspaceID: "ws", LinkID: "link", Revision: 1}
			if doc.LeftOut(doc.Entries[i]) {
				t.Fatal("an entry with its own workspace was left out")
			}
			confirmed := doc.reading(root.ID)
			confirmed.Rulings = []Ruling{{Branch: "Backups", Verdict: VerdictLeftOut, Reason: ReasonBackup, ConfirmedAt: time.Now()}}
			if doc.LeftOut(doc.Entries[i]) {
				t.Fatal("a reading left out an entry with its own workspace")
			}
		}
	}
	branch := doc.readingBranch(root, "Backups", VerdictLeftOut, 0)
	if branch.Candidates != 2 || branch.Stays != 1 {
		t.Fatalf("review row = %+v", branch)
	}
	// Seen under a second, unruled fed folder: kept.
	other := Root{ID: "other", Path: "/elsewhere", FileIdentity: "x", Revision: 1, ApprovedAt: time.Now()}
	doc.Roots = append(doc.Roots, other)
	for i := range doc.Entries {
		if filepath.ToSlash(doc.Entries[i].Observations[0].RelativeFolder) != "Backups/Two old" {
			continue
		}
		if !doc.LeftOut(doc.Entries[i]) {
			t.Fatal("the branch is not left out")
		}
		seen := doc.Entries[i].Observations[0]
		seen.RootID = other.ID
		doc.Entries[i].Observations = append(doc.Entries[i].Observations, seen)
		if doc.LeftOut(doc.Entries[i]) {
			t.Fatal("left out although a second fed folder keeps it")
		}
		// Only the connected folder counts once the other is disconnected.
		at := time.Now()
		doc.Roots[len(doc.Roots)-1].RevokedAt = &at
		if !doc.LeftOut(doc.Entries[i]) {
			t.Fatal("a disconnected folder kept it")
		}
	}
	_ = saved
}

func TestReadingVerdictAndGroupUseTheDeepestRuling(t *testing.T) {
	at := time.Now()
	ruling := func(branch, verdict string, level int) Ruling {
		reason := ""
		if verdict == VerdictLeftOut {
			reason = ReasonOther
		}
		return Ruling{Branch: branch, Verdict: verdict, GroupLevel: level, Reason: reason, ConfirmedAt: at}
	}
	doc := Document{Readings: []FolderReading{{SchemaVersion: 1, RootID: "r", Revision: 1, Rulings: []Ruling{
		ruling("", VerdictKept, 1), ruling("Archive", VerdictLeftOut, 0), ruling("Archive/Best", VerdictKept, 0),
		ruling("Work/Clients", VerdictKept, 2),
	}, Pins: []ReadingPin{{Branch: "Archive/Keep me", Kind: pinKept, At: at}}}}}
	index := doc.readingIndex().roots["r"]
	for _, test := range []struct {
		folder string
		kept   bool
		group  string
		ruled  bool
	}{
		{"Album/One", true, "Album", true},
		{"Album", true, "", true}, // at the group level itself
		{"", true, "", true},
		{"Archive/Old", false, "Archive", true},
		{"Archive/Best/One", true, "", false}, // a deeper ruling names no group
		{"Archive/Keep me", true, "Archive", true},
		{"Archive/Keep me not", false, "Archive", true}, // not a path prefix match
		{"Work/Clients/A/B/One", true, "Work/Clients/A/B", true},
		{"Work/Clients/A/B", true, "", true},
		{"Work/Clients/A", true, "", true},
		{"Work/Other/One", true, "Work", true},
	} {
		kept, covered := index.verdict(test.folder)
		group, ruled := index.group(test.folder)
		if kept != test.kept || !covered || group != test.group || ruled != test.ruled {
			t.Errorf("%q: kept %t covered %t group %q ruled %t, want kept %t group %q ruled %t",
				test.folder, kept, covered, group, ruled, test.kept, test.group, test.ruled)
		}
	}
	if kept, covered := (rootReading{}).verdict("a/b"); !kept || covered {
		t.Fatal("an empty reading covers something")
	}
}

func TestReadingRefusesWhatItCannotMean(t *testing.T) {
	roots := map[string]bool{"r": true}
	at := time.Now()
	valid := FolderReading{SchemaVersion: 1, RootID: "r", Revision: 1,
		Rulings: []Ruling{{Branch: "A/B", Verdict: VerdictLeftOut, Reason: ReasonTemplate, ConfirmedAt: at}}}
	if !valid.valid(roots) {
		t.Fatal("a valid reading was refused")
	}
	for name, change := range map[string]func(*FolderReading){
		"another root":        func(r *FolderReading) { r.RootID = "x" },
		"absolute branch":     func(r *FolderReading) { r.Rulings[0].Branch = "/A" },
		"parent branch":       func(r *FolderReading) { r.Rulings[0].Branch = "../A" },
		"free reason":         func(r *FolderReading) { r.Rulings[0].Reason = "because" },
		"no reason":           func(r *FolderReading) { r.Rulings[0].Reason = "" },
		"left out with level": func(r *FolderReading) { r.Rulings[0].GroupLevel = 1 },
		"unknown verdict":     func(r *FolderReading) { r.Rulings[0].Verdict = "deleted" },
		"kept with a reason":  func(r *FolderReading) { r.Rulings[0].Verdict = VerdictKept },
		"a level too deep": func(r *FolderReading) {
			r.Rulings[0] = Ruling{Branch: "A", Verdict: VerdictKept, GroupLevel: 4, ConfirmedAt: at}
		},
		"a long note":         func(r *FolderReading) { r.Rulings[0].Note = strings.Repeat("x", 121) },
		"the same branch":     func(r *FolderReading) { r.Rulings = append(r.Rulings, r.Rulings[0]) },
		"an unknown pin":      func(r *FolderReading) { r.Pins = []ReadingPin{{Branch: "A", Kind: "gone", At: at}} },
		"rulings while clear": func(r *FolderReading) { r.ClearedAt = &at },
		"an empty suggestion": func(r *FolderReading) {
			r.Suggestion = &ReadingSuggestion{ID: "s", AgentInstanceID: "i", AgentName: "n", CreatedAt: at}
		},
		"an unfingered ruling": func(r *FolderReading) {
			r.Suggestion = &ReadingSuggestion{ID: "s", AgentInstanceID: "i", AgentName: "n", CreatedAt: at, Rulings: []SuggestedRuling{leaveOut("A", ReasonOther)}}
		},
	} {
		changed := valid
		changed.Rulings = slices.Clone(valid.Rulings)
		change(&changed)
		if changed.valid(roots) {
			t.Errorf("%s was accepted", name)
		}
	}
	if readingsValid([]FolderReading{valid, valid}, roots) {
		t.Fatal("two readings of one fed folder were accepted")
	}
}

// entryReaders is every production file that reads the library's raw entries,
// with how often. A raw read sees the candidates a reading leaves out. A new one
// must be looked at: use KeptEntries (or sessionEntry) unless the code
// reconciles, links, validates, forgets or stores, then raise the count here.
func TestEveryRawEntryReadIsAccountedFor(t *testing.T) {
	want := map[string]int{
		// Reconcile, link, validate, store, forget. model.go also reads every
		// stored observation's earlier "ambiguous" as it is decoded. Reconcile
		// also reads every stored song, a left-out one included, to decide
		// whether a folder's project folders are songs of their own
		// (side-by-side-songs): a left-out song still holds its place, and the
		// songs a confirmed split made take its row's tags. split.go plans a
		// row's split and removes a replaced row the way Forget does (Forget
		// now calls it): a left-out row is split like any other, and its songs
		// stay left out by their folder (requirement 25).
		"projectlibrary/reconcile.go": 23, "projectlibrary/link_association.go": 7, "projectlibrary/model.go": 6,
		"projectlibrary/scans.go": 7, "projectlibrary/split.go": 4,
		// A tree check compares all observations used by reconciliation. A
		// left-out song is still on disk, so it is not new on every check.
		"projectlibrary/tree_scan.go":    1,
		"projectlibrary/arrangements.go": 1, "projectlibrary/collection_effects.go": 3,
		"projectlibrary/collection_correction.go": 2, "projectlibrary/collection_review_page.go": 2,
		"projectlibrary/fields.go": 3, "projectlibrary/fields_bulk.go": 6, "projectlibrary/song_details.go": 3,
		"projectlibrary/studio_sessions.go": 3, "projectlibrary/collection_browse.go": 2,
		// A move Files made: every record inside the moved folder follows it,
		// left out or not, as a scan's relink would (home-songs-move).
		"projectlibrary/linked_moves.go": 9,
		// Write or size one entry's own facts.
		"projectlibrary/sheet_columns.go": 3,
		// Project review checks for duplicate workspace links and overlapping
		// live sources. Hiding a song cannot authorize attaching its folder.
		"projectlibrary/project_choice.go": 2,
		// Only entries with their own workspace, which are never left out.
		"projectlibrary/song_card.go": 2, "projectlibrary/song_names.go": 4, "projectlibrary/song_stage.go": 1, "projectlibrary/keeper_policy.go": 1,
		"projectlibrary/portfolio_bridge.go": 5, "projectlibrary/workspace_folders.go": 2,
		"projectlibrary/collection_candidates.go": 1,
		// Use the reading's index themselves.
		"projectlibrary/reading.go": 5, "projectlibrary/reading_write.go": 7, "projectlibrary/reading_review.go": 4, "projectlibrary/reading_pairs.go": 3, "projectlibrary/query.go": 3,
		"projectlibrary/digest.go": 2, "projectlibrary/outline.go": 1,
		// Going through passed songs again skips a left-out one (home-songs-tagging).
		"projectlibrary/tag_round.go": 2,
		// A word taken off songs leaves every stored song, a left-out one
		// included, so a later reading cannot bring it back; its Undo puts it
		// back on those same songs (remove-used-tag). Counts use KeptEntries.
		"projectlibrary/tag_list_edit.go": 6,
		// The folders that follow the groups (home-songs-folders): a picture
		// weighs every loose folder, an older version left out included, by the
		// reading's index, and knows where every folder is now by its identity
		// (a scan's listing may predate a move); the choices that follow a moved folder keep each
		// song's place on the list, read from the same index. A side-by-side
		// song stays, named from its own entry (side-by-side-songs 30).
		"projectlibrary/folders_match.go": 5, "projectlibrary/folders_choices.go": 4,
		// Outside the package: a saved entry's own fields, format or link.
		"sessionhttp/assistant_library_open.go": 3, "sessionhttp/assistant_library_actions.go": 1,
		"sessionhttp/project_card_words.go": 1,
	}
	got := map[string]int{}
	for _, dir := range []string{"projectlibrary", "sessionhttp", "chathttp", "server", "folderagent"} {
		files, err := filepath.Glob(filepath.Join("..", dir, "*.go"))
		if err != nil || len(files) == 0 {
			t.Fatalf("%s: %v", dir, err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			source, err := os.ReadFile(file) // #nosec G304 -- package sources
			if err != nil {
				t.Fatal(err)
			}
			count := 0
			for _, name := range []string{"doc.Entries", "current.Entries", "d.Entries", "preparedDoc.Entries"} {
				for _, part := range strings.Split(string(source), name)[1:] {
					// doc.EntriesSeen, d.Entries() and the like are other things.
					if part == "" || !strings.ContainsRune("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_(", rune(part[0])) {
						count++
					}
				}
			}
			if count > 0 {
				got[dir+"/"+filepath.Base(file)] = count
			}
		}
	}
	for file, count := range got {
		if count != want[file] {
			t.Errorf("%s reads the raw entries %d times, accounted for %d", file, count, want[file])
		}
	}
	for file, count := range want {
		if got[file] == 0 && count != 0 {
			t.Errorf("%s no longer reads the raw entries; drop it from the list", file)
		}
	}
}
