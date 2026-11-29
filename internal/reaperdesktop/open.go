// Package reaperdesktop handles the explicit owner-only, targeted desktop
// open. No plugin process, REAPER configuration, or Web Remote is involved.
package reaperdesktop

import (
	"context"
	"errors"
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
	ErrUnsupported = errors.New("opening a verified REAPER application is supported on macOS only")
	ErrApplication = errors.New("a signed installation of REAPER could not be verified in Applications")
	ErrAmbiguous   = errors.New("multiple REAPER installations were found; no application was chosen")
	ErrLaunch      = errors.New("the request to open the verified project in REAPER was not accepted")
)

// The publisher and bundle ID, not just an app called REAPER.app. A copied
// or renamed unrelated application cannot satisfy this signing requirement.
const signature = `anchor apple generic and identifier "com.cockos.reaper" and certificate leaf[subject.OU] = "Y3T58622SG"`

func findApplication(dirs []string) (string, os.FileInfo, error) {
	tool, _ := folderdigest.ToolByID("reaper")
	var found string
	var info os.FileInfo
	for _, dir := range dirs {
		for _, name := range tool.AppBundles {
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
func RequestOpen(ctx context.Context, resolve func() (string, error)) (suppressed bool, err error) {
	if runtime.GOOS != "darwin" {
		return false, ErrUnsupported
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	home, err := os.UserHomeDir()
	if err != nil {
		return false, ErrApplication
	}
	return requestOpen(ctx, folderdigest.ApplicationDirectories(home), resolve, platform.DesktopOpenDisabled(), func(ctx context.Context, program string, args ...string) error {
		// #nosec G204 -- requestOpen chooses a fixed system verifier/launcher and verified arguments, never a shell command.
		return exec.CommandContext(ctx, program, args...).Run()
	})
}

func requestOpen(ctx context.Context, dirs []string, resolve func() (string, error), disabled bool, run func(context.Context, string, ...string) error) (bool, error) {
	bundle, identity, err := findApplication(dirs)
	if err != nil {
		return false, err
	}
	if err := run(ctx, "/usr/bin/codesign", "--verify", "--strict", "-R="+signature, bundle); err != nil {
		return false, ErrApplication
	}
	file, err := resolve()
	if err != nil {
		return false, err
	}
	if !filepath.IsAbs(file) || file != filepath.Clean(file) || !strings.EqualFold(filepath.Ext(file), ".rpp") || ctx.Err() != nil {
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
