package projectlibrary

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// writeTree writes empty files at the given slash paths below base, making the
// folders on the way. A file named x.flp or x.ptx stands for a project: Ori
// never reads inside one.
func writeTree(t *testing.T, base string, files ...string) {
	t.Helper()
	for _, file := range files {
		path := filepath.Join(base, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("never read"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func scanTreeOf(t *testing.T, r *Roots, scope Scope, root Root, key string) (Scan, Document) {
	t.Helper()
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := r.ReviewTreeScan(scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	scan, _, err := r.CommitTreeScan(context.Background(), scope, root.ID, review.Token, key)
	if err != nil || scan.Status != "complete" {
		t.Fatalf("tree scan %s: %+v %v", key, scan, err)
	}
	doc, err = r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	return scan, doc
}

// songFolders are the folders a record lists a song in, with each one's
// availability.
func songFolders(doc Document, root Root) map[string]string {
	listed := map[string]string{}
	for _, entry := range doc.Entries {
		if observed := observationFor(entry, root.ID); observed != nil {
			listed[filepath.ToSlash(observed.RelativeFolder)] = observed.Availability
		}
	}
	return listed
}

func knownScopes(scan Scan) []string {
	var folders []string
	for _, known := range scan.KnownScopes {
		folders = append(folders, filepath.ToSlash(known.RelativeFolder))
	}
	return folders
}

func newBase(t *testing.T) string {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return base
}

// The acceptance demo's new folder: five Pro Tools session folders, each with
// its "Session File Backups", two FL Studio song folders, one with two
// projects, and FL Studio's "Backup" beside them. Every scan lists seven songs
// and no backup folder (fl-studio-pro-tools-songs requirements 14, 15).
func TestBackupFolders_NoScanListsAnAppsOwnBackupFolder(t *testing.T) {
	base := newBase(t)
	music := filepath.Join(base, "Sessions")
	var files []string
	for _, name := range []string{"One", "Two", "Three", "Four", "Five"} {
		files = append(files, name+"/"+name+".ptx",
			name+"/Session File Backups/"+name+".bak.001.ptx", name+"/Session File Backups/"+name+".bak.002.ptx")
	}
	files = append(files, "Beat/Beat.flp", "Hook/Hook.flp", "Hook/Hook v2.flp",
		"Backup/Beat (autosave).flp", "Backup/Hook (overwritten at 1203h41).flp",
		// FL Studio's backup inside a project's own data folder.
		"Hook/Data/Backup/Hook (autosave).flp")
	writeTree(t, music, files...)
	r, scope, _, root := connectSideBySideRoot(t, music)

	doc := scanSideBySide(t, r, scope, root, "top")
	want := map[string]string{"One": "available", "Two": "available", "Three": "available", "Four": "available",
		"Five": "available", "Beat": "available", "Hook": "available"}
	if got := songFolders(doc, root); !mapsEqual(got, want) {
		t.Fatalf("top-level scan listed %v, want %v", got, want)
	}
	formats := map[string]string{}
	for _, entry := range doc.Entries {
		observed := observationFor(entry, root.ID)
		formats[observed.RelativeFolder] = observed.Format
	}
	if formats["One"] != "pro-tools" || formats["Beat"] != "fl-studio" || formats["Hook"] != "fl-studio" {
		t.Fatalf("formats: %v", formats)
	}

	scan, doc := scanTreeOf(t, r, scope, root, "tree")
	if got := songFolders(doc, root); !mapsEqual(got, want) {
		t.Fatalf("Scan folder and subfolders listed %v, want %v", got, want)
	}
	for _, folder := range knownScopes(scan) {
		if filepath.Base(folder) == "Backup" || filepath.Base(folder) == "Session File Backups" {
			t.Fatalf("a backup folder is a folder to scan: %v", knownScopes(scan))
		}
	}
	if !slices.Contains(knownScopes(scan), "Hook/Data") {
		t.Fatalf("the folder a backup folder sits in is still scanned: %v", knownScopes(scan))
	}
}

// A song folder of Live, the linked folder itself or one inside it: its
// "Backup" of sets is not a song, in either scan.
func TestBackupFolders_LivesBackupInsideASongFolderIsNoSong(t *testing.T) {
	base := newBase(t)
	song := filepath.Join(base, "Night Drive Project")
	writeTree(t, song, "Night Drive.als", "Backup/Night Drive [2026-12-01 101010].als",
		"Backup/Night Drive [2026-12-02 101010].als", "Samples/kick.wav")
	r, scope, _, root := connectSideBySideRoot(t, song)
	doc := scanSideBySide(t, r, scope, root, "top")
	if got := songFolders(doc, root); !mapsEqual(got, map[string]string{"": "available"}) {
		t.Fatalf("a Live song folder linked itself: %v", got)
	}
	scan, doc := scanTreeOf(t, r, scope, root, "tree")
	if got := songFolders(doc, root); !mapsEqual(got, map[string]string{"": "available"}) {
		t.Fatalf("Scan folder and subfolders: %v", got)
	}
	if slices.Contains(knownScopes(scan), "Backup") {
		t.Fatalf("Live's backup folder is a folder to scan: %v", knownScopes(scan))
	}
}

// A folder named like a backup folder that is not where its app keeps one, or
// that holds none of its app's projects, is any other folder (requirement 16).
// The linked folder itself is never taken for one.
func TestBackupFolders_AFolderOnlyNamedLikeOneIsAnyOtherFolder(t *testing.T) {
	base := newBase(t)
	music := filepath.Join(base, "Music")
	writeTree(t, music,
		// Live sets in "Backup" beside the song folders: a song.
		"Song/Song.als", "Backup/Old Song.als",
		// "Session File Backups" beside the sessions, not inside one: a song.
		"Session File Backups/Rescued.ptx",
		// A song folder's "Backup" that holds another app's project: a song.
		"Mixdown/Mixdown.als", "Mixdown/Backup/Mixdown.rpp",
		// A song folder's "Backup" with no project file of its own, and a song
		// further in: the scan goes in and lists that song.
		"Album/Album.als", "Album/Backup/Bonus/Bonus.rpp")
	r, scope, _, root := connectSideBySideRoot(t, music)
	_, doc := scanTreeOf(t, r, scope, root, "tree")
	want := map[string]string{"Song": "available", "Backup": "available", "Session File Backups": "available",
		"Mixdown": "available", "Mixdown/Backup": "available", "Album": "available", "Album/Backup/Bonus": "available"}
	if got := songFolders(doc, root); !mapsEqual(got, want) {
		t.Fatalf("listed %v, want %v", got, want)
	}

	// FL Studio's backups linked on their own: the owner's choice is a song.
	backup := filepath.Join(base, "Backup")
	writeTree(t, backup, "Beat (autosave).flp", "Hook (autosave).flp")
	r, scope, _, root = connectSideBySideRoot(t, backup)
	if got := songFolders(scanSideBySide(t, r, scope, root, "linked"), root); !mapsEqual(got, map[string]string{"": "available"}) {
		t.Fatalf("a linked folder named Backup: %v", got)
	}
}

// A row a Base already holds for a backup folder becomes "no longer found" at
// the next complete scan and keeps everything written on it; a partial scan
// changes nothing, and a song on the map stays on it (requirement 17).
func TestBackupFolders_AnExistingRowIsNoLongerFoundAfterACompleteScan(t *testing.T) {
	base := newBase(t)
	music := filepath.Join(base, "Music")
	// Before the song folder has its own set, its "Backup" is a song folder of
	// its own: the Base lists it, as an older Ori listed every Live backup.
	writeTree(t, music, "Night Drive/Backup/Night Drive [2026-12-01 101010].als", "Glass Hours/Glass Hours.als",
		"Glass Hours/Backup/Glass Hours [2026-12-01 101010].als")
	r, scope, _, root := connectSideBySideRoot(t, music)
	_, doc := scanTreeOf(t, r, scope, root, "before")
	if got := songFolders(doc, root); got["Night Drive/Backup"] != "available" || len(got) != 2 {
		t.Fatalf("before: %v", got)
	}
	var backupRow string
	for _, entry := range doc.Entries {
		if observationFor(entry, root.ID).RelativeFolder == filepath.FromSlash("Night Drive/Backup") {
			backupRow = entry.ID
		}
	}
	link := &ExactLink{WorkspaceID: "on-the-map", LinkID: "bound-backup", Revision: 1}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "tag-backup-row", action: "fixture", digest: "fixture"}, func(doc *Document) (string, error) {
		for i := range doc.Entries {
			if doc.Entries[i].ID == backupRow {
				doc.Entries[i].Fields.NextAction = "Pick the best take"
				doc.Entries[i].Fields.Extra = map[string][]string{"tags": {"keeper"}}
				doc.Entries[i].Link = link
				doc.Entries[i].Revision++
			}
		}
		return "fixture", nil
	}); err != nil {
		t.Fatal(err)
	}
	writeTree(t, music, "Night Drive/Night Drive.als")

	// A scan that could not read every folder removes nothing.
	locked := filepath.Join(music, "Locked")
	if err := os.Mkdir(locked, 0o000); err != nil {
		t.Fatal(err)
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	review, err := r.ReviewTreeScan(scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	partial, _, err := r.CommitTreeScan(context.Background(), scope, root.ID, review.Token, "partial")
	if err != nil || partial.Status != "partial" {
		t.Fatalf("partial scan: %+v %v", partial, err)
	}
	if doc, err = r.library.Read(scope); err != nil {
		t.Fatal(err)
	}
	if got := songFolders(doc, root); got["Night Drive/Backup"] != "available" {
		t.Fatalf("a partial scan changed the backup row: %v", got)
	}
	if err := os.Remove(locked); err != nil {
		t.Fatal(err)
	}

	_, doc = scanTreeOf(t, r, scope, root, "complete")
	want := map[string]string{"Night Drive/Backup": "unavailable", "Night Drive": "available", "Glass Hours": "available"}
	if got := songFolders(doc, root); !mapsEqual(got, want) {
		t.Fatalf("after a complete scan: %v, want %v", got, want)
	}
	for _, entry := range doc.Entries {
		if entry.ID != backupRow {
			continue
		}
		if entry.Fields.NextAction != "Pick the best take" || !slices.Equal(entry.Fields.Extra["tags"], []string{"keeper"}) ||
			entry.Link == nil || *entry.Link != *link {
			t.Fatalf("the backup row lost what was written on it: %+v", entry)
		}
	}
	// The top-level scan of a Live song folder agrees.
	song := filepath.Join(base, "Song Project")
	writeTree(t, song, "Backup/Song.als")
	r, scope, _, root = connectSideBySideRoot(t, song)
	if got := songFolders(scanSideBySide(t, r, scope, root, "top-before"), root); got["Backup"] != "available" {
		t.Fatalf("top-level before: %v", got)
	}
	writeTree(t, song, "Song.als")
	if got := songFolders(scanSideBySide(t, r, scope, root, "top-after"), root); got["Backup"] != "unavailable" || got[""] != "available" {
		t.Fatalf("top-level after: %v", got)
	}
}

// "Scan folder and subfolders" still skips any folder named "Backups"
// (requirement 18), with or without project files.
func TestBackupFolders_BackupsIsStillSkipped(t *testing.T) {
	base := newBase(t)
	music := filepath.Join(base, "Music")
	writeTree(t, music, "Backups/Old/Old.rpp", "Backups/Loose.flp", "Song/Song.flp")
	r, scope, _, root := connectSideBySideRoot(t, music)
	_, doc := scanTreeOf(t, r, scope, root, "tree")
	if got := songFolders(doc, root); !mapsEqual(got, map[string]string{"Song": "available"}) {
		t.Fatalf("listed %v", got)
	}
}

// A scan started in a folder the top-level scan only saw from above (a known
// scope it never listed) asks the rule of that folder too: a backup folder
// lists nothing, and an old row there turns "no longer found".
func TestBackupFolders_AScopedScanOfABackupFolderListsNothing(t *testing.T) {
	base := newBase(t)
	music := filepath.Join(base, "Music")
	writeTree(t, music, "One/One.ptx", "One/Session File Backups/One.bak.001.ptx", "Two/Backup/Two.als")
	r, scope, _, root := connectSideBySideRoot(t, music)
	doc := scanSideBySide(t, r, scope, root, "top")
	scopeID := func(folder string) string {
		t.Helper()
		for _, scan := range doc.Scans {
			for _, known := range scan.KnownScopes {
				if filepath.ToSlash(known.RelativeFolder) == folder {
					return known.ID
				}
			}
		}
		t.Fatalf("no known scope %s", folder)
		return ""
	}
	scoped := func(folder, key string) Document {
		t.Helper()
		id := scopeID(folder)
		current, err := r.library.Read(scope)
		if err != nil {
			t.Fatal(err)
		}
		review, err := r.ReviewScopedScan(scope, root.ID, id, current.Revision)
		if err != nil {
			t.Fatal(err)
		}
		scan, _, err := r.CommitScopedScan(context.Background(), scope, root.ID, id, review.Token, key)
		if err != nil || scan.Status != "complete" {
			t.Fatalf("scoped scan %s: %+v %v", key, scan, err)
		}
		if doc, err = r.library.Read(scope); err != nil {
			t.Fatal(err)
		}
		return doc
	}
	if got := songFolders(scoped("One/Session File Backups", "sessions-backup"), root); !mapsEqual(got, map[string]string{"One": "available"}) {
		t.Fatalf("a scan started in Pro Tools' backups listed %v", got)
	}
	// Before Two holds its own set, its "Backup" is a song folder of its own.
	if got := songFolders(scoped("Two/Backup", "two-backup-before"), root); got["Two/Backup"] != "available" {
		t.Fatalf("before: %v", got)
	}
	writeTree(t, music, "Two/Two.als")
	if got := songFolders(scoped("Two/Backup", "two-backup-after"), root); got["Two/Backup"] != "unavailable" {
		t.Fatalf("after Two holds its set: %v", got)
	}
}

// A backup folder that moves with its song folder in Files is no song at its
// new place: its old row is not carried there as available.
func TestBackupFolders_AMovedSongFolderDoesNotBringItsBackupRowBack(t *testing.T) {
	requireMoveWalk(t)
	base := newBase(t)
	music := filepath.Join(base, "Music")
	writeTree(t, music, "Night/Backup/Night [2026-12-01 101010].als")
	r, scope, _, root := connectSideBySideRoot(t, music)
	if _, doc := scanTreeOf(t, r, scope, root, "before"); songFolders(doc, root)["Night/Backup"] != "available" {
		t.Fatalf("before: %v", songFolders(doc, root))
	}
	writeTree(t, music, "Night/Night.als")
	_, doc := scanTreeOf(t, r, scope, root, "after")
	if got := songFolders(doc, root); got["Night/Backup"] != "unavailable" || got["Night"] != "available" {
		t.Fatalf("after Night holds its set: %v", got)
	}
	song, _, ok := observationAt(doc, root.ID, "Night")
	if !ok {
		t.Fatal("Night is not listed")
	}
	moveOnDisk(t, filepath.Join(music, "Night"), filepath.Join(music, "2024", "Night"))
	followed := NewLinkedMoves(r.library).FollowLinkedMove(moveRequest(scope, root, "move-night"),
		workspace.LinkedMoveItem{From: "Night", To: "2024/Night", Folder: true})
	if followed.Err != nil || followed.Followed != 1 {
		t.Fatalf("follow: %+v", followed)
	}
	after, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"2024/Night": "available", "Night/Backup": "unavailable"}
	if got := songFolders(after, root); !mapsEqual(got, want) {
		t.Fatalf("after the move: %v, want %v", got, want)
	}
	if moved, _, ok := observationAt(after, root.ID, filepath.Join("2024", "Night")); !ok || moved.ID != song.ID {
		t.Fatalf("the song did not keep its record: %+v", moved)
	}
}

func mapsEqual(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for key, value := range a {
		if other, ok := b[key]; !ok || other != value {
			return false
		}
	}
	return true
}
