package projectdesktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

func reviewedApp(t *testing.T) folderdigest.OpenApp {
	t.Helper()
	a, ok := folderdigest.OpenAppForFile("music-project-management", "music-producer-assistant", "Song.rpp")
	if !ok {
		t.Fatal("missing reviewed project application")
	}
	return a
}

// A song whose bound entry the Base opens in no app is refused before any
// check or file read: a project folder, a type with no entry, another Base.
func TestOpenRefusesASongWithNoAppBeforeAnyCheck(t *testing.T) {
	for _, tc := range []struct{ provider, program, file string }{
		{"music-project-management", "music-producer-assistant", "."},
		{"music-project-management", "music-producer-assistant", "Song.logicx"},
		{"music-project-management", "music-producer-assistant", ""},
		{"other-provider", "music-producer-assistant", "Song.rpp"},
	} {
		_, err := RequestOpen(t.Context(), tc.provider, tc.program, tc.file, func() (string, error) {
			t.Fatalf("%+v: a file was resolved for a song with no app", tc)
			return "", nil
		})
		if !errors.Is(err, ErrNoApp) {
			t.Fatalf("%+v: %v", tc, err)
		}
	}
}

func TestBundleSelectionRejectsAmbiguityAndLinks(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	selected := filepath.Join(a, "REAPER.app")
	app := reviewedApp(t)
	if _, _, err := findApplication([]string{a, b}, app); !errors.Is(err, ErrApplication) {
		t.Fatal("missing app accepted")
	}
	if err := os.Mkdir(selected, 0o750); err != nil {
		t.Fatal(err)
	}
	if path, _, err := findApplication([]string{a, b}, app); path != selected || err != nil {
		t.Fatalf("%q %v", path, err)
	}
	if err := os.Mkdir(filepath.Join(b, "REAPER64.app"), 0o750); err != nil {
		t.Fatal(err)
	}
	if _, _, err := findApplication([]string{a, b}, app); !errors.Is(err, ErrAmbiguous) {
		t.Fatal("guessed between two bundles")
	}
	if err := os.Remove(selected); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(b, "REAPER64.app"), selected); err != nil {
		t.Fatal(err)
	}
	if _, _, err := findApplication([]string{a}, app); !errors.Is(err, ErrApplication) {
		t.Fatal("accepted bundle symlink")
	}
}

func TestOpenUsesOnlyTheVerifiedBundleAndResolvedFile(t *testing.T) {
	dir := t.TempDir()
	app, file := filepath.Join(dir, "REAPER.app"), filepath.Join(dir, "Song with spaces.RPP")
	if err := os.Mkdir(app, 0o750); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name                  string
		disabled, launchFails bool
	}{{"targeted", false, false}, {"sandbox", true, false}, {"no fallback", false, true}} {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			resolve := func() (string, error) { calls = append(calls, "resolve"); return file, nil }
			run := func(_ context.Context, program string, args ...string) error {
				calls = append(calls, program)
				switch program {
				case "/usr/bin/codesign":
					if !slices.Equal(args, []string{"--verify", "--strict", `-R=anchor apple generic and identifier "com.cockos.reaper" and certificate leaf[subject.OU] = "Y3T58622SG"`, app}) {
						t.Fatalf("verify args: %v", args)
					}
				case "/usr/bin/open":
					if !slices.Equal(args, []string{"-a", app, "--", file}) {
						t.Fatalf("launch args: %v", args)
					}
					if tc.launchFails {
						return errors.New("not accepted")
					}
				default:
					t.Fatalf("unexpected command: %q", program)
				}
				return nil
			}
			suppressed, err := requestOpen(t.Context(), reviewedApp(t), []string{dir}, resolve, tc.disabled, run)
			want := []string{"/usr/bin/codesign", "resolve"}
			if !tc.disabled {
				want = append(want, "/usr/bin/open")
			}
			if !slices.Equal(calls, want) || suppressed != tc.disabled || (err != nil) != tc.launchFails || (tc.launchFails && !errors.Is(err, ErrLaunch)) {
				t.Fatalf("calls %v, suppressed %v, error %v", calls, suppressed, err)
			}
		})
	}
}

func TestOpenUsesOnlyTheReviewedFileType(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "REAPER.app"), 0o750); err != nil {
		t.Fatal(err)
	}
	verified := false
	_, err := requestOpen(t.Context(), reviewedApp(t), []string{dir}, func() (string, error) {
		return filepath.Join(dir, "not-a-song.als"), nil
	}, false, func(_ context.Context, program string, _ ...string) error {
		if program != "/usr/bin/codesign" {
			t.Fatal("requested a desktop launch for the wrong format")
		}
		verified = true
		return nil
	})
	if !verified || !errors.Is(err, ErrLaunch) {
		t.Fatalf("wrong-format result: %v", err)
	}
}

func TestUnsignedBundleNeverRequestsProject(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("ORI_APPLICATIONS_DIR", dir)
	t.Setenv("ORI_NO_DESKTOP_OPEN", "1")
	if err := os.Mkdir(filepath.Join(dir, "REAPER.app"), 0o750); err != nil {
		t.Fatal(err)
	}
	_, err := RequestOpen(t.Context(), "music-project-management", "music-producer-assistant", "Song.rpp", func() (string, error) { t.Fatal("unsigned application accepted"); return "", nil })
	if !errors.Is(err, ErrApplication) && !errors.Is(err, ErrUnsupported) {
		t.Fatalf("unexpected error %v", err)
	}
}
