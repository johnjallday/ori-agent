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
	ErrNoApp = errors.New("Ori opens this song's project in no app here; its workspace still opens from its pane")
)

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

func requestOpen(ctx context.Context, app folderdigest.OpenApp, dirs []string, resolve func() (string, error), disabled bool, run func(context.Context, string, ...string) error) (bool, error) {
	bundle, identity, err := findApplication(dirs, app)
	if err != nil {
		return false, err
	}
	// The strict requirement is fixed; both identities come from the host table.
	signature := fmt.Sprintf(`anchor apple generic and identifier "%s" and certificate leaf[subject.OU] = "%s"`, app.BundleID, app.TeamID)
	if err := run(ctx, "/usr/bin/codesign", "--verify", "--strict", "-R="+signature, bundle); err != nil {
		return false, ErrApplication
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
		return false, ErrApplication
	}
	if disabled {
		return true, nil
	}
	if err := run(ctx, "/usr/bin/open", "-a", bundle, "--", file); err != nil {
		return false, ErrLaunch
	}
	return false, nil
}
