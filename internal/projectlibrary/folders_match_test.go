package projectlibrary

import (
	"errors"
	"fmt"
	"path"
	"slices"
	"strings"
	"testing"
	"time"
)

// The picture of a linked folder after the move (home-songs-folders 1.0):
// drawn from the Home's saved list, with no model, no manager and no disk.

// foldersSong is one song folder of a folders-match library. older marks an
// older version the owner confirmed in a review; reviewed says the review
// read the folder (an older version's pair, or a loose song), so it is the
// owner's choice to keep it.
type foldersSong struct {
	folder   string
	saved    time.Time
	older    bool
	reviewed bool
	setUp    bool
	away     bool
}

func savedIn(year, month, day int) time.Time {
	return time.Date(year, time.Month(month), day, 12, 0, 0, 0, time.UTC)
}

// foldersAcceptanceSongs is the acceptance demo's linked folder: fifteen songs
// in three folders under Albums, six in two folders under Clients, and
// nineteen directly inside it: thirteen loose songs last saved in 2023 (five),
// 2024 (four) and 2025 (four), one of them set up, and six older versions the
// owner confirmed in a review.
func foldersAcceptanceSongs() []foldersSong {
	var songs []foldersSong
	for a, album := range []string{"Blue Hour", "Static Bloom", "Northern Line"} {
		for s := range 5 {
			songs = append(songs, foldersSong{folder: "Albums/" + album + "/" + habitsWords[a*5+s] + " " + habitsNouns[a*5+s],
				saved: savedIn(2022+a, 3, 1+s)})
		}
	}
	for c, client := range []string{"Acme Studio", "Nova Records"} {
		for s := range 3 {
			songs = append(songs, foldersSong{folder: "Clients/" + client + "/" + habitsWords[15+c*3+s] + " " + habitsNouns[15+c*3+s],
				saved: savedIn(2024+c, 9, 1+s)})
		}
	}
	loose := []struct {
		name, older string
		saved       time.Time
		setUp       bool
	}{
		{"Glass Hours", "Glass Hours v1", savedIn(2025, 11, 20), false},
		{"Paper Moons", "Paper Moons copy", savedIn(2025, 8, 2), false},
		{"Second Wind", "Second Wind 2024-05-01", savedIn(2025, 5, 14), false},
		{name: "Loose Idea", saved: savedIn(2025, 2, 3), setUp: true},
		{"Low Tide", "Low Tide old", savedIn(2024, 10, 9), false},
		{"Late Signal", "Late Signal backup", savedIn(2024, 7, 21), false},
		{name: "Voice Memo", saved: savedIn(2024, 4, 4)},
		{name: "Neon Rain", saved: savedIn(2024, 1, 30)},
		{"Night Drive v2", "Night Drive v1", savedIn(2023, 12, 1), false},
		{name: "Interlude Part 1", saved: savedIn(2023, 9, 9)},
		{name: "Interlude Part 2", saved: savedIn(2023, 9, 10)},
		{name: "Dust Motes", saved: savedIn(2023, 5, 5)},
		{name: "Old Radio", saved: savedIn(2023, 2, 2)},
	}
	for _, song := range loose {
		songs = append(songs, foldersSong{folder: song.name, saved: song.saved, reviewed: true, setUp: song.setUp})
		if song.older != "" {
			songs = append(songs, foldersSong{folder: song.older, saved: song.saved.AddDate(0, -2, 0), older: true, reviewed: true})
		}
	}
	return songs
}

var foldersNow = time.Date(2026, time.December, 5, 12, 0, 0, 0, time.UTC)

// foldersDocument writes songs into doc as a scan and a saved review leave
// them: one linked folder, "music", whose newest scan of the whole folder
// knew every folder directly inside it and below those (known adds more).
func foldersDocument(doc *Document, songs []foldersSong, known ...string) {
	foldersDocumentAt(doc, songs, "/Music Projects", func(rel string) string {
		if rel == "" {
			return "music"
		}
		return "music:" + rel
	}, known...)
}

// foldersDocumentAt is foldersDocument for a linked folder at path, whose
// folders have the identities identity gives ("" is the linked folder).
func foldersDocumentAt(doc *Document, songs []foldersSong, at string, identity func(rel string) string, known ...string) {
	doc.Roots = append(doc.Roots, Root{ID: "music", Path: at, FileIdentity: identity(""), Revision: 1, ApprovedAt: foldersNow})
	scan := Scan{ID: "scan-music", RootID: "music", RootRevision: 1, RootDigest: strings.Repeat("0", 64),
		ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: foldersNow, FinishedAt: &foldersNow}
	reading := FolderReading{SchemaVersion: readingSchemaVersion, RootID: "music", Revision: 1}
	seen := map[string]bool{}
	scope := func(rel string) {
		if !seen[rel] {
			seen[rel] = true
			scan.KnownScopes = append(scan.KnownScopes, ScanScope{ID: fmt.Sprintf("s-%03d", len(scan.KnownScopes)), RelativeFolder: rel, FileIdentity: identity(rel)})
		}
	}
	for _, rel := range known {
		scope(rel)
	}
	for i, song := range songs {
		parts := strings.Split(song.folder, "/")
		scope(parts[0])
		if len(parts) > 1 {
			scope(parts[0] + "/" + parts[1])
		}
		id := fmt.Sprintf("song-%03d", i)
		availability := "available"
		if song.away {
			availability = "unavailable"
		}
		entry := Entry{ID: id, Revision: 1, Fields: Fields{DisplayName: path.Base(song.folder)},
			Observations: []Observation{{RootID: "music", RelativeFolder: song.folder, FileIdentity: identity(song.folder),
				Format: "reaper", Alternates: []string{"song.rpp"}, Availability: availability, ScanID: "scan-music",
				ScannedAt: foldersNow, FileModifiedAt: song.saved}}}
		if song.setUp {
			entry.Link = &ExactLink{WorkspaceID: id + "-workspace", LinkID: "link-" + id, Revision: 1}
		}
		doc.Entries = append(doc.Entries, entry)
		switch {
		case song.older:
			reading.Rulings = append(reading.Rulings, Ruling{Branch: song.folder, Verdict: VerdictLeftOut, Reason: ReasonBackup,
				SuggestedBy: "Ori", ConfirmedAt: foldersNow})
		case song.reviewed:
			reading.Pins = append(reading.Pins, ReadingPin{Branch: song.folder, Kind: pinKept, At: foldersNow})
		}
	}
	doc.Scans = append(doc.Scans, scan)
	if len(reading.Rulings) > 0 || len(reading.Pins) > 0 {
		doc.Readings = append(doc.Readings, reading)
	}
}

func seedFoldersLibrary(t testing.TB, songs []foldersSong, known ...string) (*Store, Scope) {
	t.Helper()
	file, scope := libraryHome(t)
	s := NewStore(file)
	initializeLibrary(t, s, scope)
	if _, _, err := s.mutate(scope, 1, operation{key: "folders-fixture", action: "seed", digest: "fixture"},
		func(doc *Document) (string, error) {
			foldersDocument(doc, songs, known...)
			return "folders-fixture", nil
		}); err != nil {
		t.Fatal(err)
	}
	return s, scope
}

func foldersPictureOf(t testing.TB, s *Store, scope Scope) FoldersPicture {
	t.Helper()
	pictures, _, err := s.FoldersPictures(scope, "UTC")
	if err != nil {
		t.Fatal(err)
	}
	if len(pictures) != 1 {
		t.Fatalf("pictures = %d, want one", len(pictures))
	}
	return pictures[0]
}

// destinationsText is a picture's After as one line: each destination's name,
// whether it is new, and its songs.
func destinationsText(picture FoldersPicture) string {
	var parts []string
	for _, dest := range picture.Destinations {
		names := []string{}
		for _, song := range dest.Songs {
			name := song.Name
			if song.SetUp {
				name += "*"
			}
			names = append(names, name)
		}
		state := "there"
		if dest.New {
			state = "new"
		}
		parts = append(parts, fmt.Sprintf("%s (%s, %d): %s", dest.Name, state, len(dest.Songs), strings.Join(names, ", ")))
	}
	return strings.Join(parts, " | ")
}

func staysText(picture FoldersPicture) string {
	var parts []string
	for _, stay := range picture.Stays {
		parts = append(parts, stay.Name+"="+stay.Reason)
	}
	return strings.Join(parts, ", ")
}

func TestFoldersPicture_TheAcceptanceLibraryMovesNineteenFolders(t *testing.T) {
	s, scope := seedFoldersLibrary(t, foldersAcceptanceSongs())
	picture := foldersPictureOf(t, s, scope)
	want := "2025 (new, 4): Glass Hours, Loose Idea*, Paper Moons, Second Wind" +
		" | 2024 (new, 4): Late Signal, Low Tide, Neon Rain, Voice Memo" +
		" | 2023 (new, 5): Dust Motes, Interlude Part 1, Interlude Part 2, Night Drive v2, Old Radio" +
		" | Older versions (new, 6): Glass Hours v1, Late Signal backup, Low Tide old, Night Drive v1, Paper Moons copy, Second Wind 2024-05-01"
	if got := destinationsText(picture); got != want {
		t.Fatalf("after =\n%s\nwant\n%s", got, want)
	}
	if picture.Moves != 19 || picture.Loose != 19 || len(picture.Stays) != 0 || picture.Pairs || picture.LeftOut != 0 {
		t.Fatalf("moves %d, loose %d, stays %q, pairs %v, left out %d", picture.Moves, picture.Loose, staysText(picture), picture.Pairs, picture.LeftOut)
	}
	folders := fmt.Sprint(picture.Folders)
	if folders != "[{Albums 15} {Clients 6}]" {
		t.Fatalf("folders that stay = %s", folders)
	}
	if picture.Label != "Music Projects" || picture.ScannedAt == nil || !picture.ScannedAt.Equal(foldersNow) || picture.ID == "" {
		t.Fatalf("label %q, scanned %v, id %q", picture.Label, picture.ScannedAt, picture.ID)
	}
	// The picture reads the same however many times it is drawn.
	if again := foldersPictureOf(t, s, scope); again.ID != picture.ID {
		t.Fatalf("picture ID changed between two reads: %s, %s", picture.ID, again.ID)
	}
}

func TestFoldersPicture_EachSongThatStaysSaysWhy(t *testing.T) {
	songs := []foldersSong{
		{folder: "Albums/One/Song A", saved: savedIn(2024, 1, 1)},
		{folder: "2024/Taken", saved: savedIn(2024, 3, 3)},
		{folder: "Taken", saved: savedIn(2024, 2, 2), reviewed: true},
		{folder: "Undated", reviewed: true},
		{folder: "Gone", saved: savedIn(2024, 5, 5), reviewed: true, away: true},
		// Two loose folders that look like versions of one song, not reviewed.
		{folder: "Beat", saved: savedIn(2025, 6, 6)},
		{folder: "Beat v2", saved: savedIn(2025, 7, 7)},
		// A project folder named like the year another song goes into.
		{folder: "2023", saved: savedIn(2022, 1, 1), reviewed: true},
		{folder: "Clash", saved: savedIn(2023, 4, 4), reviewed: true},
		{folder: "Fine", saved: savedIn(2024, 6, 6), reviewed: true},
	}
	s, scope := seedFoldersLibrary(t, songs)
	picture := foldersPictureOf(t, s, scope)
	if got, want := staysText(picture), "Beat=pair, Beat v2=pair, Clash=song_named, Gone=away, Taken=name_taken, Undated=no_save_date"; got != want {
		t.Fatalf("stays = %s\nwant   %s", got, want)
	}
	if !picture.Pairs {
		t.Fatal("the picture does not point to the review for the unreviewed pair")
	}
	if got, want := destinationsText(picture), "2024 (there, 1): Fine | 2022 (new, 1): 2023"; got != want {
		t.Fatalf("after = %s\nwant    %s", got, want)
	}
	if picture.Destinations[0].Holds != 1 {
		t.Fatalf("2024 holds %d listed songs, want 1", picture.Destinations[0].Holds)
	}
	if fmt.Sprint(picture.Folders) != "[{Albums 1}]" {
		t.Fatalf("folders that stay = %v", picture.Folders)
	}
}

func TestFoldersPicture_AYearFolderTheScanKnewIsUsedNotNew(t *testing.T) {
	s, scope := seedFoldersLibrary(t, []foldersSong{{folder: "Song", saved: savedIn(2024, 1, 1), reviewed: true}}, "2024")
	picture := foldersPictureOf(t, s, scope)
	if got := destinationsText(picture); got != "2024 (there, 1): Song" {
		t.Fatalf("after = %s", got)
	}
}

// A scan made while a song sat in its year folder, before an Undo put it
// back: the list's own place for the folder is newer than the scan's.
func TestFoldersPicture_AScanFromBeforeAnUndoDoesNotTakeTheSongsOwnName(t *testing.T) {
	doc := Document{}
	foldersDocument(&doc, []foldersSong{{folder: "Song", saved: savedIn(2025, 1, 1), reviewed: true}})
	doc.Scans[0].KnownScopes = append(doc.Scans[0].KnownScopes,
		ScanScope{ID: "s-2025", RelativeFolder: "2025", FileIdentity: "music:2025"},
		ScanScope{ID: "s-2025-song", RelativeFolder: "2025/Song", FileIdentity: "music:Song"},
		ScanScope{ID: "s-2025-other", RelativeFolder: "2025/Other", FileIdentity: "music:other"})
	drawn := doc.foldersPicture(doc.Roots[0], foldersYears(doc), "UTC")
	if got := destinationsText(drawn.picture); got != "2025 (there, 1): Song" || len(drawn.picture.Stays) != 0 {
		t.Fatalf("after = %s, stays %q", got, staysText(drawn.picture))
	}
	// A folder of that name that is another folder still takes the name.
	doc.Scans[0].KnownScopes[len(doc.Scans[0].KnownScopes)-1].RelativeFolder = "2025/Song"
	doc.Scans[0].KnownScopes = doc.Scans[0].KnownScopes[:len(doc.Scans[0].KnownScopes)-2]
	doc.Scans[0].KnownScopes = append(doc.Scans[0].KnownScopes, ScanScope{ID: "s-x", RelativeFolder: "2025/Song", FileIdentity: "music:other"})
	if drawn := doc.foldersPicture(doc.Roots[0], foldersYears(doc), "UTC"); staysText(drawn.picture) != "Song=name_taken" {
		t.Fatalf("stays = %q", staysText(drawn.picture))
	}
}

func TestFoldersPicture_LeftOutFoldersOtherThanOlderVersionsStay(t *testing.T) {
	s, scope := seedFoldersLibrary(t, []foldersSong{
		{folder: "Song", saved: savedIn(2024, 1, 1), reviewed: true},
		{folder: "Template", saved: savedIn(2024, 1, 2)},
	})
	if _, _, err := s.mutate(scope, 2, operation{key: "left-out", action: "seed", digest: "fixture"}, func(doc *Document) (string, error) {
		doc.Readings[0].Rulings = append(doc.Readings[0].Rulings, Ruling{Branch: "Template", Verdict: VerdictLeftOut,
			Reason: ReasonTemplate, ConfirmedAt: foldersNow})
		return "left-out", nil
	}); err != nil {
		t.Fatal(err)
	}
	picture := foldersPictureOf(t, s, scope)
	if picture.LeftOut != 1 || picture.Moves != 1 || picture.Loose != 1 || len(picture.Stays) != 0 {
		t.Fatalf("left out %d, moves %d, loose %d, stays %q", picture.LeftOut, picture.Moves, picture.Loose, staysText(picture))
	}
}

func TestFoldersPicture_NothingToMoveDrawsNoDestination(t *testing.T) {
	s, scope := seedFoldersLibrary(t, []foldersSong{{folder: "Albums/One/Song", saved: savedIn(2024, 1, 1)}})
	picture := foldersPictureOf(t, s, scope)
	if picture.Moves != 0 || len(picture.Destinations) != 0 || picture.Loose != 0 {
		t.Fatalf("moves %d, destinations %v", picture.Moves, picture.Destinations)
	}
}

func TestFoldersPicture_TheYearIsReadInTheViewersZone(t *testing.T) {
	// Saved at 23:30 UTC on New Year's Eve: 2025 in Tokyo, 2024 in UTC.
	s, scope := seedFoldersLibrary(t, []foldersSong{{folder: "Late", saved: time.Date(2024, 12, 31, 23, 30, 0, 0, time.UTC), reviewed: true}})
	pictures, _, err := s.FoldersPictures(scope, "Asia/Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	if got := destinationsText(pictures[0]); got != "2025 (new, 1): Late" {
		t.Fatalf("after in Tokyo = %s", got)
	}
	utc := foldersPictureOf(t, s, scope)
	if got := destinationsText(utc); got != "2024 (new, 1): Late" || utc.ID == pictures[0].ID {
		t.Fatalf("after in UTC = %s (same ID: %v)", got, utc.ID == pictures[0].ID)
	}
	if _, _, err := s.FoldersPictures(scope, "not a zone"); !errors.Is(err, ErrConflict) {
		t.Fatalf("a malformed zone = %v", err)
	}
}

func TestFoldersPicture_FiveHundredLooseSongsAndOneMoreStays(t *testing.T) {
	var songs []foldersSong
	for i := range maxFoldersMatchMoves + 7 {
		songs = append(songs, foldersSong{folder: fmt.Sprintf("Loose %04d", i), saved: savedIn(2020+i%5, 1+i%12, 1+i%28), reviewed: true})
	}
	s, scope := seedFoldersLibrary(t, songs)
	start := time.Now()
	picture := foldersPictureOf(t, s, scope)
	took := time.Since(start)
	if picture.Moves != maxFoldersMatchMoves || len(picture.Stays) != 7 || picture.Stays[0].Reason != FoldersStayLimit {
		t.Fatalf("moves %d, stays %d (%v)", picture.Moves, len(picture.Stays), picture.Stays[:min(1, len(picture.Stays))])
	}
	t.Logf("a picture of %d loose songs took %s", len(songs), took)
}

func TestFoldersPlan_APressNamesThePictureItSawAndTheUntickedFolders(t *testing.T) {
	s, scope := seedFoldersLibrary(t, foldersAcceptanceSongs())
	picture := foldersPictureOf(t, s, scope)
	var y2023 string
	for _, dest := range picture.Destinations {
		if dest.Name == "2023" {
			y2023 = dest.ID
		}
	}
	plan, err := s.FoldersPlanFor(scope, "music", "UTC", picture.ID, []string{y2023})
	if !errors.Is(err, ErrUnavailable) {
		// The test Home has no station for its linked folder: Files cannot
		// reach it, so nothing can move there.
		t.Fatalf("a linked folder Files cannot reach = %v", err)
	}
	// What the press would move is drawn all the same, for the plan's tests.
	roots, err := s.foldersRoots(scope, "UTC")
	if err != nil {
		t.Fatal(err)
	}
	roots[0].fed = true
	moves := 0
	for _, dest := range roots[0].picture.Destinations {
		if dest.ID != y2023 {
			moves += len(roots[0].moves[dest.ID])
		}
	}
	if moves != 14 || plan.Picture.ID != picture.ID {
		t.Fatalf("moves without 2023 = %d, picture %s", moves, plan.Picture.ID)
	}
}

func TestFoldersPlan_AChangedListOrAnUnknownTickMovesNothing(t *testing.T) {
	doc := Document{}
	foldersDocument(&doc, foldersAcceptanceSongs())
	years := foldersYears(doc)
	before := doc.foldersPicture(doc.Roots[0], years, "UTC")
	// A tag or a note changes nothing the press acts on.
	doc.Entries[0].Fields.NextAction = "Mix it"
	if again := doc.foldersPicture(doc.Roots[0], years, "UTC"); again.picture.ID != before.picture.ID {
		t.Fatal("a field change changed the picture")
	}
	// A loose song saved again in another year does.
	for i := range doc.Entries {
		if doc.Entries[i].Fields.DisplayName == "Old Radio" {
			doc.Entries[i].Observations[0].FileModifiedAt = savedIn(2025, 1, 1)
		}
	}
	after := doc.foldersPicture(doc.Roots[0], foldersYears(doc), "UTC")
	if after.picture.ID == before.picture.ID {
		t.Fatal("a song that changed year left the picture the same")
	}
	// A folder replaced on disk and scanned again is another folder.
	doc.Entries[len(doc.Entries)-1].Observations[0].FileIdentity = "music:replaced"
	if again := doc.foldersPicture(doc.Roots[0], foldersYears(doc), "UTC"); again.picture.ID == after.picture.ID {
		t.Fatal("a replaced folder left the picture the same")
	}
	names := []string{}
	for _, dest := range after.picture.Destinations {
		names = append(names, dest.Name)
	}
	if !slices.Equal(names, []string{"2025", "2024", "2023", FoldersOlderName}) {
		t.Fatalf("destinations = %q", names)
	}
}

// foldersYears is each kept entry's year as Group by Year reads it in UTC:
// the newest save among its usable folders.
func foldersYears(doc Document) map[string]string {
	years := map[string]string{}
	for _, entry := range doc.KeptEntries() {
		var newest *time.Time
		for _, observed := range entry.Observations {
			if usableObservation(observed) && !observed.FileModifiedAt.IsZero() && (newest == nil || observed.FileModifiedAt.After(*newest)) {
				saved := observed.FileModifiedAt
				newest = &saved
			}
		}
		years[entry.ID] = yearHeading(newest, time.UTC)
	}
	return years
}
