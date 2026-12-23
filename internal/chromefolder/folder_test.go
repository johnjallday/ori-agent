package chromefolder

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/johnjallday/ori-agent/extensions/downloads"
)

func newFolder(t *testing.T, dir string, files fs.FS) *Folder {
	t.Helper()
	f, err := New(dir, files)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func manifestAt(t *testing.T, version string) []byte {
	t.Helper()
	data, err := downloads.Files.ReadFile(manifestName)
	if err != nil {
		t.Fatal(err)
	}
	return []byte(strings.Replace(string(data), `"version": "1.1.0"`, `"version": "`+version+`"`, 1))
}

// carrying is a later Ori: another version, with a file gone and one new.
func carrying(t *testing.T, version string) fs.FS {
	t.Helper()
	return fstest.MapFS{
		manifestName:   {Data: manifestAt(t, version)},
		"worker.js":    {Data: []byte("worker " + version)},
		"options.html": {Data: []byte("options " + version)},
		"new.js":       {Data: []byte("new " + version)},
	}
}

func contents(t *testing.T, dir string) map[string]string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			t.Fatal(err)
		}
		out[entry.Name()] = string(data)
	}
	return out
}

func wantExactly(t *testing.T, dir string, files fs.FS) {
	t.Helper()
	got := contents(t, dir)
	entries, _ := fs.ReadDir(files, ".")
	if len(got) != len(entries) {
		t.Fatalf("folder holds %d files, Ori carries %d", len(got), len(entries))
	}
	for _, entry := range entries {
		want, _ := fs.ReadFile(files, entry.Name())
		if got[entry.Name()] != string(want) {
			t.Fatalf("%s differs", entry.Name())
		}
	}
}

// alone says the data directory holds the folder and nothing left beside it.
func alone(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != Name {
		t.Fatalf("data directory holds %v, %v", entries, err)
	}
}

func put(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestOnlyAskingMakesTheFolder(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "not made yet")
	f := newFolder(t, dir, downloads.Files)
	if updated, err := f.Update(); updated || err != nil || f.Path() != "" {
		t.Fatalf("before asking: %v %v %q", updated, err, f.Path())
	}
	if _, err := os.Lstat(dir); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("reading or starting made something")
	}
	for range 2 {
		path, err := f.Ensure()
		if err != nil || path != filepath.Join(dir, Name) || f.Path() != path {
			t.Fatalf("Ensure: %q, %v; Path %q", path, err, f.Path())
		}
		wantExactly(t, path, downloads.Files)
		alone(t, dir)
	}
}

func TestAskingMakesADamagedFolderWhole(t *testing.T) {
	for name, damage := range map[string]func(t *testing.T, path string){
		"empty": func(t *testing.T, path string) {
			for file := range contents(t, path) {
				_ = os.Remove(filepath.Join(path, file))
			}
		},
		"a file missing": func(t *testing.T, path string) { _ = os.Remove(filepath.Join(path, "bridge.js")) },
		"a file emptied": func(t *testing.T, path string) { put(t, filepath.Join(path, "bridge.js"), nil) },
		"no manifest":    func(t *testing.T, path string) { _ = os.Remove(filepath.Join(path, manifestName)) },
		"a broken manifest": func(t *testing.T, path string) {
			put(t, filepath.Join(path, manifestName), []byte("{"))
		},
		"another extension": func(t *testing.T, path string) {
			put(t, filepath.Join(path, manifestName), []byte(`{"version":"9.0","background":{"service_worker":"worker.js"},"options_page":"options.html"}`))
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			f := newFolder(t, dir, downloads.Files)
			path, err := f.Ensure()
			if err != nil {
				t.Fatal(err)
			}
			damage(t, path)
			before := contents(t, path)
			if f.Path() != "" {
				t.Fatal("a folder that is not whole is offered to Chrome")
			}
			if updated, err := f.Update(); updated || err != nil || len(contents(t, path)) != len(before) {
				t.Fatalf("starting changed it: %v, %v", updated, err)
			}
			if _, err := f.Ensure(); err != nil {
				t.Fatal(err)
			}
			wantExactly(t, path, downloads.Files)
			alone(t, dir)
		})
	}
}

func TestAFileInsideThatIsALinkIsReplacedNotFollowed(t *testing.T) {
	f := newFolder(t, t.TempDir(), downloads.Files)
	path, _ := f.Ensure()
	outside := filepath.Join(t.TempDir(), "mine.js")
	put(t, outside, []byte("mine"))
	_ = os.Remove(filepath.Join(path, "worker.js"))
	if err := os.Symlink(outside, filepath.Join(path, "worker.js")); err != nil {
		t.Skip(err)
	}
	if f.Path() != "" {
		t.Fatal("a linked file counts as Ori's")
	}
	if _, err := f.Ensure(); err != nil {
		t.Fatal(err)
	}
	wantExactly(t, path, downloads.Files)
	if data, _ := os.ReadFile(outside); string(data) != "mine" {
		t.Fatal("wrote through the link")
	}
}

func TestSomethingElseAtThePathIsRefused(t *testing.T) {
	for _, kind := range []string{"file", "link", "dangling link"} {
		t.Run(kind, func(t *testing.T) {
			dir, target := t.TempDir(), filepath.Join(t.TempDir(), "target")
			f := newFolder(t, dir, downloads.Files)
			path := filepath.Join(dir, Name)
			var err error
			switch kind {
			case "file":
				put(t, path, []byte("mine"))
			case "link":
				if err = os.Mkdir(target, 0o700); err == nil {
					put(t, filepath.Join(target, manifestName), manifestAt(t, "0.9"))
					err = os.Symlink(target, path)
				}
			default:
				err = os.Symlink(target, path)
			}
			if err != nil {
				t.Skip(err)
			}
			before, _ := os.Lstat(path)
			if updated, err := f.Update(); updated || err != nil {
				t.Fatalf("starting touched it: %v, %v", updated, err)
			}
			if _, err := f.Ensure(); !errors.Is(err, ErrOccupied) || f.Path() != "" {
				t.Fatalf("not refused: %v", err)
			}
			after, err := os.Lstat(path)
			if err != nil || !os.SameFile(before, after) {
				t.Fatal("it was replaced")
			}
			alone(t, dir)
			switch kind {
			case "link":
				if got := contents(t, target); len(got) != 1 {
					t.Fatalf("wrote where the link points: %v", got)
				}
			case "dangling link":
				if _, err := os.Lstat(target); !errors.Is(err, fs.ErrNotExist) {
					t.Fatal("made what the link points at")
				}
			}
		})
	}
}

func TestStartingFollowsOnlyANewerCopy(t *testing.T) {
	for _, c := range []struct {
		on, carried string
		follows     bool
	}{
		{"1.9.0", "1.10.0", true},
		{"0.9", "1.0.0", true},
		{"1.10.0", "1.9.0", false},
		{"1.0", "1.0.0", false},
		{"1.0.0.1", "1.0.0", false},
	} {
		t.Run(c.on+" to "+c.carried, func(t *testing.T) {
			dir := t.TempDir()
			on, carried := carrying(t, c.on), carrying(t, c.carried)
			path, err := newFolder(t, dir, on).Ensure()
			if err != nil {
				t.Fatal(err)
			}
			f := newFolder(t, dir, carried)
			if updated, err := f.Update(); updated != c.follows || err != nil {
				t.Fatalf("updated %v, %v", updated, err)
			}
			want := on
			if c.follows {
				want = carried
			}
			wantExactly(t, path, want)
			alone(t, dir)
			if f.Path() != path {
				t.Fatal("the path is no longer shown")
			}
		})
	}
}

func TestAskingAnOlderOriKeepsTheNewerCopy(t *testing.T) {
	dir := t.TempDir()
	newer := carrying(t, "1.10.0")
	path, err := newFolder(t, dir, newer).Ensure()
	if err != nil {
		t.Fatal(err)
	}
	if got, err := newFolder(t, dir, downloads.Files).Ensure(); err != nil || got != path {
		t.Fatalf("%q, %v", got, err)
	}
	wantExactly(t, path, newer)
}

func TestAskingAnOlderOriNeverTakesANewerCopyBack(t *testing.T) {
	key := newFolder(t, t.TempDir(), downloads.Files).manifest.Key
	for name, c := range map[string]struct {
		manifest string
		whole    bool
	}{
		"options in a dialog": {`"options_ui":{"page":"options.html"},"background":{"service_worker":"worker.js"}`, true},
		"no options":          {`"background":{"service_worker":"worker.js"}`, true},
		"a file missing":      {`"options_page":"gone.html","background":{"service_worker":"worker.js"}`, false},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFolder(t, t.TempDir(), downloads.Files)
			path, err := f.Ensure()
			if err != nil {
				t.Fatal(err)
			}
			newer := `{"version":"2.0","key":"` + key + `",` + c.manifest + `}`
			put(t, filepath.Join(path, manifestName), []byte(newer))
			if _, err := f.Ensure(); c.whole != (err == nil) || (!c.whole && !errors.Is(err, ErrNewer)) {
				t.Fatalf("press: %v", err)
			}
			if (f.Path() != "") != c.whole {
				t.Fatalf("path %q", f.Path())
			}
			if got := contents(t, path)[manifestName]; got != newer {
				t.Fatal("the newer copy was taken back")
			}
		})
	}
}

// The path must never be without a folder, so the exchange keeps both.
func TestTheExchangeSwapsBothFolders(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "a"), filepath.Join(dir, "b")
	for _, path := range []string{a, b} {
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
		put(t, filepath.Join(path, "was"), []byte(path))
	}
	if err := exchange(a, b); err != nil {
		t.Fatal(err)
	}
	if contents(t, a)["was"] != b || contents(t, b)["was"] != a {
		t.Fatal("one of the two was removed on the way")
	}
}

func TestAStopAtTheExchangeKeepsTheOldCopy(t *testing.T) {
	dir := t.TempDir()
	old, later := carrying(t, "1.0.0"), carrying(t, "1.1.0")
	path, err := newFolder(t, dir, old).Ensure()
	if err != nil {
		t.Fatal(err)
	}
	f := newFolder(t, dir, later)
	stop, reached := errors.New("stopped"), false
	f.exchange = func(staging, target string) error {
		reached = true
		wantExactly(t, target, old)
		wantExactly(t, staging, later) // the new copy is whole before it is used
		return stop
	}
	if _, err := f.Update(); !reached || !errors.Is(err, stop) {
		t.Fatalf("reached %v, %v", reached, err)
	}
	wantExactly(t, path, old)
	alone(t, dir)
}

func TestReplacingLeavesNoFileOfTheOldCopy(t *testing.T) {
	dir := t.TempDir()
	path, _ := newFolder(t, dir, downloads.Files).Ensure()
	beside := filepath.Join(dir, "Beside.txt")
	put(t, beside, []byte("mine"))
	put(t, filepath.Join(path, ".DS_Store"), []byte("finder"))
	later := carrying(t, "1.10.0")
	if updated, err := newFolder(t, dir, later).Update(); !updated || err != nil {
		t.Fatalf("%v, %v", updated, err)
	}
	wantExactly(t, path, later) // bridge.js, options.js and .DS_Store went with the old copy
	if data, _ := os.ReadFile(beside); string(data) != "mine" {
		t.Fatal("touched a file outside the folder")
	}
}

func TestAWriteThatFailsKeepsTheOldCopy(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes anywhere")
	}
	dir := t.TempDir()
	path, _ := newFolder(t, dir, downloads.Files).Ensure()
	put(t, filepath.Join(path, manifestName), manifestAt(t, "0.9"))
	if err := os.Chmod(dir, 0o500); err != nil { // #nosec G302 -- a data directory Ori may not write to
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) // #nosec G302 -- restored for cleanup
	f := newFolder(t, dir, downloads.Files)
	if _, err := f.Update(); err == nil {
		t.Fatal("a failed update is not reported")
	}
	if _, err := f.Ensure(); err == nil || errors.Is(err, ErrOccupied) {
		t.Fatalf("a failed press: %v", err)
	}
	if got := contents(t, path); len(got) != 5 || got[manifestName] != string(manifestAt(t, "0.9")) || f.Path() != path {
		t.Fatal("the old copy no longer works")
	}
}

func TestWhatAStoppedRunLeftIsSweptAndALiveOneIsNot(t *testing.T) {
	dir := t.TempDir()
	f := newFolder(t, dir, downloads.Files)
	if _, err := f.Ensure(); err != nil {
		t.Fatal(err)
	}
	stopped, live := filepath.Join(dir, stagingPrefix+"1"), filepath.Join(dir, stagingPrefix+"2")
	for _, staging := range []string{stopped, live} {
		if err := os.Mkdir(staging, 0o700); err != nil {
			t.Fatal(err)
		}
		put(t, filepath.Join(staging, "worker.js"), []byte("half"))
	}
	old := time.Now().Add(-2 * stagingAge)
	if err := os.Chtimes(stopped, old, old); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Update(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(stopped); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("a stopped run's copy is still there")
	}
	if _, err := os.Lstat(live); err != nil {
		t.Fatal("another Ori's copy was taken away while it wrote")
	}
}

func TestVersionsCompareAsChromeDoes(t *testing.T) {
	for _, bad := range []string{"", "1.", "1.0.0.0.0", "1.-1", "1.x", "70000"} {
		if _, err := parseVersion(bad); err == nil {
			t.Errorf("%q is a version", bad)
		}
	}
}
