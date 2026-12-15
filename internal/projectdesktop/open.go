// Package projectdesktop opens an independently verified project file in its
// reviewed, signed application. No plugin process or default-app fallback.
package projectdesktop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/platform"
)

var (
	ErrUnsupported = errors.New("opening a verified project application is supported on macOS only")
	ErrApplication = errors.New("the signed project application could not be verified in Applications")
	ErrAmbiguous   = errors.New("multiple installations were found; no application was chosen")
	ErrLaunch      = errors.New("the request to open the verified project was not accepted")
	// ErrNoApp: the host table names no app this Base opens the song's project
	// in (a project folder, or a file type with no entry). Nothing is checked.
	ErrNoApp = errors.New("no app on this Base opens this song's project; its workspace still opens from its pane")
)

// AppNotOpened says why an app whose table entry allows several copies was
// not opened: no copy was found, or none was confirmed. It is ErrApplication
// to every caller that only asks whether the app was verified.
type AppNotOpened struct {
	Name  string
	Found bool
}

func (e *AppNotOpened) Error() string {
	if !e.Found {
		return e.Name + " was not opened: Ori did not find it in Applications."
	}
	return e.Name + " was not opened: Ori could not confirm that the copy in Applications is from its publisher."
}

func (e *AppNotOpened) Unwrap() error { return ErrApplication }

// maxCopies bounds how many copies of one app are checked, so the request's
// one time limit holds however many folders fit the table's names.
const maxCopies = 8

func findApplication(dirs []string, app folderdigest.OpenApp) (string, os.FileInfo, error) {
	var found string
	var info os.FileInfo
	for _, dir := range dirs {
		for _, name := range app.Bundles {
			if name != filepath.Base(name) || !strings.HasSuffix(name, ".app") || strings.ContainsAny(name, `*?[]\\`) {
				return "", nil, ErrApplication
			}
			path := filepath.Join(dir, name)
			candidate, err := os.Lstat(path) // #nosec G304 G703 -- exact host table name, in a configured Applications directory.
			if os.IsNotExist(err) {
				continue
			}
			if err != nil || !candidate.IsDir() {
				return "", nil, ErrApplication
			}
			if info != nil && !os.SameFile(info, candidate) {
				return "", nil, ErrAmbiguous
			}
			found, info = path, candidate
		}
	}
	if found == "" {
		return "", nil, ErrApplication
	}
	return found, info, nil
}

// appCopy is one app folder found at the top of an Applications folder.
type appCopy struct {
	path     string
	identity os.FileInfo
}

// findCopies lists, in a fixed order (the system Applications folder first,
// then the owner's, each by name), the real folders directly inside them
// whose names fit the table's names for the app. A name may hold one "*"; a
// link, a file and anything below the top are never listed. Nothing inside a
// folder is read here.
func findCopies(dirs []string, app folderdigest.OpenApp) ([]appCopy, error) {
	for _, name := range app.Bundles {
		if name != filepath.Base(name) || !strings.HasSuffix(name, ".app") || strings.ContainsAny(name, `?[]\\`) || strings.Count(name, "*") > 1 {
			return nil, ErrApplication
		}
	}
	var copies []appCopy
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries { // ReadDir answers in name order
			if !slices.ContainsFunc(app.Bundles, func(pattern string) bool {
				matched, err := filepath.Match(pattern, entry.Name())
				return err == nil && matched
			}) {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			info, err := os.Lstat(path) // #nosec G304 G703 -- a name the Applications folder itself listed, fitting a host table name; Lstat only.
			if err != nil || !info.IsDir() || slices.ContainsFunc(copies, func(c appCopy) bool { return os.SameFile(c.identity, info) }) {
				continue
			}
			copies = append(copies, appCopy{path: path, identity: info})
			if len(copies) == maxCopies {
				return copies, nil
			}
		}
	}
	return copies, nil
}

// RequestOpen checks the signed application on each click and asks the
// library to resolve the exact file *after* that potentially slow check.
// Suppressed means the sandbox verified the request but launched nothing.
// songFile is the song's own bound project file as the server holds it: its
// type alone chooses the app, through the host table.
func RequestOpen(ctx context.Context, homePluginID, programID, songFile string, resolve func() (string, error)) (suppressed bool, err error) {
	// Only the authenticated Home and the song's bound file select a reviewed
	// policy. No caller can pass in a bundle, file suffix, or custom signing
	// requirement.
	app, ok := folderdigest.OpenAppForFile(homePluginID, programID, songFile)
	if !ok {
		return false, ErrNoApp
	}
	if runtime.GOOS != "darwin" {
		return false, ErrUnsupported
	}
	// One limit for the whole request, every copy's check included.
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	home, err := os.UserHomeDir()
	if err != nil {
		return false, ErrApplication
	}
	return requestOpen(ctx, app, folderdigest.ApplicationDirectories(home), resolve, platform.DesktopOpenDisabled(), func(ctx context.Context, program string, args ...string) error {
		// #nosec G204 -- requestOpen chooses a fixed system verifier/launcher and verified arguments, never a shell command.
		return exec.CommandContext(ctx, program, args...).Run()
	})
}

// verifyArgs are the codesign arguments for the app's check. The requirement
// is fixed and built from the host table's identifier and team only.
func verifyArgs(app folderdigest.OpenApp, bundle string) []string {
	signature := fmt.Sprintf(`anchor apple generic and identifier "%s" and certificate leaf[subject.OU] = "%s"`, app.BundleID, app.TeamID)
	if app.Check == folderdigest.AppCheckProgram {
		// The signed program, its identity and its Info.plist; not the other
		// files in the app folder (docs/architecture/project-library.md).
		return []string{"--verify", "--strict", "--ignore-resources", "-R=" + signature, bundle}
	}
	return []string{"--verify", "--strict", "-R=" + signature, bundle}
}

func requestOpen(ctx context.Context, app folderdigest.OpenApp, dirs []string, resolve func() (string, error), disabled bool, run func(context.Context, string, ...string) error) (bool, error) {
	var bundle string
	var identity os.FileInfo
	notConfirmed := error(ErrApplication)
	if app.Copies == folderdigest.CopiesNewest {
		chosen, err := newestConfirmedCopy(ctx, app, dirs, run)
		if err != nil {
			return false, err
		}
		bundle, identity = chosen.path, chosen.identity
		notConfirmed = &AppNotOpened{Name: app.Name, Found: true}
	} else {
		var err error
		if bundle, identity, err = findApplication(dirs, app); err != nil {
			return false, err
		}
		if err := run(ctx, "/usr/bin/codesign", verifyArgs(app, bundle)...); err != nil {
			return false, ErrApplication
		}
	}
	file, err := resolve()
	if err != nil {
		return false, err
	}
	if !filepath.IsAbs(file) || file != filepath.Clean(file) || !app.AcceptsFile(file) || ctx.Err() != nil {
		return false, ErrLaunch
	}
	current, err := os.Lstat(bundle) // #nosec G304 G703 -- compare the exact bundle just verified, not a client-supplied application.
	if err != nil || !os.SameFile(current, identity) {
		return false, notConfirmed
	}
	if disabled {
		return true, nil
	}
	if err := run(ctx, "/usr/bin/open", "-a", bundle, "--", file); err != nil {
		return false, ErrLaunch
	}
	return false, nil
}

// newestConfirmedCopy checks every copy found, passes over one that fails,
// and answers the confirmed copy with the newest version. The version is the
// one in the copy's Info.plist, which the check itself covers; it is read
// before and after the check and must not change in between. A copy whose
// version cannot be read ranks below every copy whose version can; a tie
// goes to the first copy in findCopies's order.
func newestConfirmedCopy(ctx context.Context, app folderdigest.OpenApp, dirs []string, run func(context.Context, string, ...string) error) (appCopy, error) {
	copies, err := findCopies(dirs, app)
	if err != nil {
		return appCopy{}, err
	}
	if len(copies) == 0 {
		return appCopy{}, &AppNotOpened{Name: app.Name}
	}
	var chosen appCopy
	var chosenVersion appVersion
	confirmed := false
	for _, c := range copies {
		if ctx.Err() != nil {
			break
		}
		before := readAppVersion(c.path)
		if err := run(ctx, "/usr/bin/codesign", verifyArgs(app, c.path)...); err != nil {
			continue
		}
		if after := readAppVersion(c.path); !slices.Equal(before, after) {
			continue
		}
		if !confirmed || before.newerThan(chosenVersion) {
			chosen, chosenVersion, confirmed = c, before, true
		}
	}
	if !confirmed {
		return appCopy{}, &AppNotOpened{Name: app.Name, Found: true}
	}
	return chosen, nil
}
