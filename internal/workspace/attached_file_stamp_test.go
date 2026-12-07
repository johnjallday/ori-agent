package workspace

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// AttachedFolderFiles names only the regular files directly inside the folder
// that the caller's rule takes, with the identity of the folder they were read
// from: never a link, a folder, a hidden name or anything deeper.
func TestAttachedFolderFiles_ListsOnlyRegularFilesDirectlyInsideTheFolder(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(root, "Song")
	if err := os.MkdirAll(filepath.Join(folder, "Takes"), 0o700); err != nil {
		t.Fatal(err)
	}
	saved := time.Now().Add(-time.Hour).Truncate(time.Second).UTC()
	write := func(path string) {
		t.Helper()
		if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, saved, saved); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"Song.rpp", "Song v2.RPP", "Song.rpp-bak", ".Hidden.rpp", "Notes.txt", filepath.Join("Takes", "Deep.rpp")} {
		write(filepath.Join(folder, name))
	}
	if err := os.Mkdir(filepath.Join(folder, "Folder.rpp"), 0o700); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(root, "Outside.rpp")
	write(outside)
	if err := os.Symlink(outside, filepath.Join(folder, "Linked.rpp")); err != nil {
		t.Fatal(err)
	}
	projects := func(name string) bool { return strings.EqualFold(filepath.Ext(name), ".rpp") }

	directoryID, files, ok := AttachedFolderFiles(folder, projects)
	var names []string
	for _, file := range files {
		names = append(names, file.Name)
		if !file.ModifiedAt.Equal(saved) {
			t.Fatalf("%s: saved %v, want %v", file.Name, file.ModifiedAt, saved)
		}
	}
	slices.Sort(names)
	if !ok || !slices.Equal(names, []string{"Song v2.RPP", "Song.rpp"}) {
		t.Fatalf("listed %v ok=%v", names, ok)
	}
	// The identity is the one a stamp of a file in this folder witnesses.
	if witnessed, _, witnessedOK := AttachedFileWitnesses(folder, "Song.rpp"); !witnessedOK || witnessed != directoryID || directoryID == "" {
		t.Fatalf("folder identity %q, the stamp's %q", directoryID, witnessed)
	}

	// A folder that is not there, is reached through a link, or is not named
	// by a clean absolute path is not listed.
	link := filepath.Join(root, "Song link")
	if err := os.Symlink(folder, link); err != nil {
		t.Fatal(err)
	}
	for _, refused := range []string{filepath.Join(root, "Missing"), link, "Song", folder + string(filepath.Separator), filepath.Join(folder, "Song.rpp")} {
		if id, listed, ok := AttachedFolderFiles(refused, projects); ok || id != "" || listed != nil {
			t.Fatalf("%q was listed: %q %v", refused, id, listed)
		}
	}
	if _, _, ok := AttachedFolderFiles(folder, nil); ok {
		t.Fatal("a listing with no rule was answered")
	}

	// A folder replaced by another of the same name has another identity.
	if err := os.Rename(folder, folder+" old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(folder, "Song.rpp"))
	if replaced, _, ok := AttachedFolderFiles(folder, projects); !ok || replaced == directoryID {
		t.Fatalf("a replaced folder kept its identity: %q", replaced)
	}
}
