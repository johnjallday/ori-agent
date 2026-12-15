package projectdesktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// liveApp is the table's entry for a Base's Ableton sets.
func liveApp(t *testing.T) folderdigest.OpenApp {
	t.Helper()
	a, ok := folderdigest.OpenAppForFile("music-project-management", "music-producer-assistant", "Set.als")
	if !ok {
		t.Fatal("missing Live's entry")
	}
	return a
}

const liveRequirement = `-R=anchor apple generic and identifier "com.ableton.live" and certificate leaf[subject.OU] = "MWR434WD94"`

// standInLive makes a stand-in app folder with an Info.plist naming version;
// an empty version writes no Info.plist.
func standInLive(t *testing.T, dir, name, version string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Join(path, "Contents"), 0o750); err != nil {
		t.Fatal(err)
	}
	if version != "" {
		writePlist(t, path, version)
	}
	return path
}

func writePlist(t *testing.T, bundle, version string) {
	t.Helper()
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>com.ableton.live</string>
	<key>CFBundleDocumentTypes</key>
	<array><dict><key>CFBundleShortVersionString</key><string>99.0</string></dict></array>
	<key>CFBundleShortVersionString</key>
	<string>` + version + `</string>
	<key>LSRequiresNativeExecution</key>
	<true/>
</dict>
</plist>
`
	if err := os.WriteFile(filepath.Join(bundle, "Contents", "Info.plist"), []byte(plist), 0o600); err != nil {
		t.Fatal(err)
	}
}

// liveRun is an injected command runner: it records each command, passes
// the program check for the folders in confirmed, and fails it otherwise.
type liveRun struct {
	t         *testing.T
	confirmed map[string]bool
	calls     []string
	launched  string
	onCheck   func(bundle string)
}

func (r *liveRun) run(_ context.Context, program string, args ...string) error {
	r.t.Helper()
	switch program {
	case "/usr/bin/codesign":
		bundle := args[len(args)-1]
		if !slices.Equal(args, []string{"--verify", "--strict", "--ignore-resources", liveRequirement, bundle}) {
			r.t.Fatalf("Live's check: %v", args)
		}
		r.calls = append(r.calls, "check "+filepath.Base(bundle))
		if r.onCheck != nil {
			r.onCheck(bundle)
		}
		if !r.confirmed[bundle] {
			return errors.New("code failed to satisfy specified code requirement(s)")
		}
	case "/usr/bin/open":
		if len(args) != 4 || args[0] != "-a" || args[2] != "--" {
			r.t.Fatalf("launch args: %v", args)
		}
		r.calls = append(r.calls, "open "+filepath.Base(args[1]))
		r.launched = args[1]
	default:
		r.t.Fatalf("unexpected command %q", program)
	}
	return nil
}

func TestLiveOpensTheSetInTheNewestConfirmedCopy(t *testing.T) {
	system, user := t.TempDir(), t.TempDir()
	set := filepath.Join(t.TempDir(), "Song.als")
	eleven := standInLive(t, system, "Ableton Live 11 Suite.app", "11.3.43 (2025-10-06_b466d4f56c)")
	twelve := standInLive(t, user, "Ableton Live 12 Standard.app", "12.1.5")
	r := &liveRun{t: t, confirmed: map[string]bool{eleven: true, twelve: true}}
	resolved := 0
	suppressed, err := requestOpen(t.Context(), liveApp(t), []string{system, user}, func() (string, error) {
		resolved++
		return set, nil
	}, false, r.run)
	if err != nil || suppressed || resolved != 1 || r.launched != twelve {
		t.Fatalf("launched %q (%v, suppressed %v, resolved %d)", r.launched, err, suppressed, resolved)
	}
	if want := []string{"check Ableton Live 11 Suite.app", "check Ableton Live 12 Standard.app", "open Ableton Live 12 Standard.app"}; !slices.Equal(r.calls, want) {
		t.Fatalf("calls %v", r.calls)
	}

	// The sandbox switch runs every check and launches nothing (R19).
	r = &liveRun{t: t, confirmed: map[string]bool{eleven: true, twelve: true}}
	suppressed, err = requestOpen(t.Context(), liveApp(t), []string{system, user}, func() (string, error) { return set, nil }, true, r.run)
	if err != nil || !suppressed || r.launched != "" || len(r.calls) != 2 {
		t.Fatalf("sandbox: %v %v %v", err, suppressed, r.calls)
	}
}

// A copy that fails the check is never launched, also when another passes
// (R14), and the order a copy is listed in never makes it newer.
func TestLiveNeverLaunchesACopyThatFailsTheCheck(t *testing.T) {
	system, user := t.TempDir(), t.TempDir()
	set := filepath.Join(t.TempDir(), "Song.als")
	other := standInLive(t, system, "Ableton Live 12 Suite.app", "12.9")
	good := standInLive(t, user, "Ableton Live 11 Suite.app", "11.3.43")
	r := &liveRun{t: t, confirmed: map[string]bool{good: true}}
	if _, err := requestOpen(t.Context(), liveApp(t), []string{system, user}, func() (string, error) { return set, nil }, false, r.run); err != nil || r.launched != good {
		t.Fatalf("launched %q, want the confirmed copy only: %v", r.launched, err)
	}
	if r.launched == other {
		t.Fatal("the copy that failed was launched")
	}
}

func TestLiveSaysWhyItWasNotOpened(t *testing.T) {
	never := func() (string, error) {
		t.Fatal("a file was resolved for an app that was not confirmed")
		return "", nil
	}

	// No copy: nothing is checked or launched (R18).
	empty := t.TempDir()
	if err := os.WriteFile(filepath.Join(empty, "Ableton Live 12 Suite.app"), []byte("a file, not an app"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(empty, "Ableton Live 11 Suite.app")); err != nil {
		t.Fatal(err)
	}
	standInLive(t, empty, "Live.app", "12.0")
	standInLive(t, empty, "Nested", "")
	standInLive(t, filepath.Join(empty, "Nested"), "Ableton Live 12 Suite.app", "12.0")
	r := &liveRun{t: t}
	_, err := requestOpen(t.Context(), liveApp(t), []string{empty, filepath.Join(t.TempDir(), "missing")}, never, false, r.run)
	var notOpened *AppNotOpened
	if !errors.As(err, &notOpened) || notOpened.Found || !errors.Is(err, ErrApplication) || len(r.calls) != 0 ||
		err.Error() != "Ableton Live was not opened: Ori did not find it in Applications." {
		t.Fatalf("no copy: %v %v", err, r.calls)
	}

	// Copies, none confirmed: each is checked, none launched.
	dir := t.TempDir()
	standInLive(t, dir, "Ableton Live 11 Suite.app", "11.3.43")
	standInLive(t, dir, "Ableton Live 12 Suite.app", "12.0")
	r = &liveRun{t: t}
	_, err = requestOpen(t.Context(), liveApp(t), []string{dir}, never, false, r.run)
	if !errors.As(err, &notOpened) || !notOpened.Found || r.launched != "" || len(r.calls) != 2 ||
		err.Error() != "Ableton Live was not opened: Ori could not confirm that the copy in Applications is from its publisher." {
		t.Fatalf("none confirmed: %v %v", err, r.calls)
	}

	// A copy whose Info.plist changes while it is checked is not confirmed.
	r = &liveRun{t: t, confirmed: map[string]bool{filepath.Join(dir, "Ableton Live 11 Suite.app"): true},
		onCheck: func(bundle string) { writePlist(t, bundle, "13.0") }}
	if _, err = requestOpen(t.Context(), liveApp(t), []string{dir}, never, false, r.run); !errors.As(err, &notOpened) || !notOpened.Found {
		t.Fatalf("a version changed during the check: %v", err)
	}
}

// Two confirmed copies of one version: the same one every time, the first in
// the fixed order (the Mac's Applications folder before the owner's, then by
// name), whichever order the folders are found in on disk (R13).
func TestLiveSettlesATieTheSameWayEveryTime(t *testing.T) {
	system, user := t.TempDir(), t.TempDir()
	set := filepath.Join(t.TempDir(), "Song.als")
	b := standInLive(t, system, "Ableton Live 12 Suite.app", "12.1")
	a := standInLive(t, system, "Ableton Live 12 Standard.app", "12.1.0")
	c := standInLive(t, user, "Ableton Live 12 Intro.app", "12.1")
	for range 3 {
		r := &liveRun{t: t, confirmed: map[string]bool{a: true, b: true, c: true}}
		if _, err := requestOpen(t.Context(), liveApp(t), []string{system, user}, func() (string, error) { return set, nil }, false, r.run); err != nil || r.launched != a {
			t.Fatalf("tie went to %q: %v", r.launched, err)
		}
	}
	// An unreadable version ranks below any readable one.
	d := standInLive(t, t.TempDir(), "Ableton Live 13 Suite.app", "")
	r := &liveRun{t: t, confirmed: map[string]bool{d: true, c: true}}
	if _, err := requestOpen(t.Context(), liveApp(t), []string{filepath.Dir(d), user}, func() (string, error) { return set, nil }, false, r.run); err != nil || r.launched != c {
		t.Fatalf("a copy with no readable version won: %q %v", r.launched, err)
	}
}

// The copy launched is the copy checked (R17): a folder replaced after its
// check, while the file is resolved, launches nothing; a resolver refusal
// (the set moved, or a choice to make) launches nothing.
func TestLiveLaunchesOnlyTheCopyItChecked(t *testing.T) {
	dir := t.TempDir()
	set := filepath.Join(t.TempDir(), "Song.als")
	live := standInLive(t, dir, "Ableton Live 12 Suite.app", "12.1")
	r := &liveRun{t: t, confirmed: map[string]bool{live: true}}
	_, err := requestOpen(t.Context(), liveApp(t), []string{dir}, func() (string, error) {
		if err := os.Rename(live, live+".old"); err != nil {
			t.Fatal(err)
		}
		standInLive(t, dir, "Ableton Live 12 Suite.app", "12.1")
		return set, nil
	}, false, r.run)
	var notOpened *AppNotOpened
	if !errors.As(err, &notOpened) || !notOpened.Found || r.launched != "" {
		t.Fatalf("a replaced copy: %v launched %q", err, r.launched)
	}
	for _, refusal := range []error{errors.New("the attached project file or its folder is missing or has been replaced"), errors.New("choose")} {
		r = &liveRun{t: t, confirmed: map[string]bool{live: true}}
		if _, err := requestOpen(t.Context(), liveApp(t), []string{dir}, func() (string, error) { return "", refusal }, false, r.run); err != refusal || r.launched != "" {
			t.Fatalf("a resolver refusal: %v launched %q", err, r.launched)
		}
	}
	// Only a set: the resolved file must be of Live's type.
	r = &liveRun{t: t, confirmed: map[string]bool{live: true}}
	if _, err := requestOpen(t.Context(), liveApp(t), []string{dir}, func() (string, error) { return filepath.Join(dir, "Song.rpp"), nil }, false, r.run); !errors.Is(err, ErrLaunch) || r.launched != "" {
		t.Fatalf("another type opened in Live: %v", err)
	}
}

// However many folders fit the names, at most maxCopies are checked, so the
// request's one time limit holds; an expired request launches nothing.
func TestLiveChecksABoundedNumberOfCopiesWithinOneLimit(t *testing.T) {
	dir := t.TempDir()
	for i := range maxCopies + 4 {
		standInLive(t, dir, "Ableton Live "+strings.Repeat("x", i+1)+".app", "12.0")
	}
	r := &liveRun{t: t}
	if _, err := requestOpen(t.Context(), liveApp(t), []string{dir}, func() (string, error) { return "", nil }, false, r.run); !errors.Is(err, ErrApplication) || len(r.calls) != maxCopies {
		t.Fatalf("checked %d copies: %v", len(r.calls), err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	r = &liveRun{t: t, confirmed: map[string]bool{}}
	if _, err := requestOpen(ctx, liveApp(t), []string{dir}, func() (string, error) { return "", nil }, false, r.run); err == nil || r.launched != "" || len(r.calls) != 0 {
		t.Fatalf("an expired request: %v %v", err, r.calls)
	}
}

func TestAppVersionReadsOnlyTheTopLevelVersion(t *testing.T) {
	bundle := standInLive(t, t.TempDir(), "Ableton Live 11 Suite.app", "11.3.43 (2025-10-06_b466d4f56c)")
	if v := readAppVersion(bundle); !slices.Equal(v, appVersion{11, 3, 43}) {
		t.Fatalf("version %v", v)
	}
	for text, want := range map[string]appVersion{"12": {12}, "12.10": {12, 10}, "": nil, "beta": nil, "1..2": nil} {
		if got := parseAppVersion(text); !slices.Equal(got, want) {
			t.Fatalf("%q: %v", text, got)
		}
	}
	if !(appVersion{12, 10}).newerThan(appVersion{12, 9}) || (appVersion{12}).newerThan(appVersion{12, 0}) || !(appVersion{1}).newerThan(nil) || appVersion(nil).newerThan(appVersion{1}) {
		t.Fatal("wrong order")
	}
	link := filepath.Join(t.TempDir(), "Linked.app")
	if err := os.MkdirAll(filepath.Join(link, "Contents"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(bundle, "Contents", "Info.plist"), filepath.Join(link, "Contents", "Info.plist")); err != nil {
		t.Fatal(err)
	}
	if v := readAppVersion(link); v != nil {
		t.Fatalf("a linked Info.plist was read: %v", v)
	}
	if err := os.WriteFile(filepath.Join(bundle, "Contents", "Info.plist"), []byte("bplist00\x00\x01"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v := readAppVersion(bundle); v != nil {
		t.Fatalf("a binary list was read: %v", v)
	}
}

// REAPER's open is the same command as before: exact names, the full check,
// and two copies refused (R23).
func TestTheBasesFirstAppKeepsItsCheck(t *testing.T) {
	a := reviewedApp(t)
	if a.Check != folderdigest.AppCheckFull || a.Copies != folderdigest.CopiesOne {
		t.Fatalf("%+v", a)
	}
	if got := verifyArgs(a, "/Applications/REAPER.app"); !slices.Equal(got, []string{"--verify", "--strict",
		`-R=anchor apple generic and identifier "com.cockos.reaper" and certificate leaf[subject.OU] = "Y3T58622SG"`, "/Applications/REAPER.app"}) {
		t.Fatalf("args %v", got)
	}
}
