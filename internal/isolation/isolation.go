// Package isolation tells a person's own Ori from a test, demo, smoke or branch
// server. What is a person's alone on this Mac, such as their Beeper and their
// address book, is only ever reached by the first.
package isolation

import (
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/platform"
)

// branchDataDirName is the data dir scripts/branch-server.sh gives a branch
// server, inside a workspace directory it empties on every start.
const branchDataDirName = ".ori-data"

// Environment is what Isolated looks at, so a test can describe any server.
type Environment struct {
	Getenv      func(string) string
	InTest      bool
	AccountHome string
	Home        string
	TempDirs    []string
}

// Current is the environment of this process.
func Current() Environment {
	env := Environment{
		Getenv:      os.Getenv,
		InTest:      testing.Testing(),
		AccountHome: accountHome(),
		TempDirs:    []string{os.TempDir(), "/tmp"},
	}
	env.Home, _ = os.UserHomeDir()
	return env
}

// accountHome is the home of the account this process runs as, from the
// system's account list and not from $HOME.
func accountHome() string {
	var account *user.User
	var err error
	if runtime.GOOS == "windows" {
		account, err = user.Current()
	} else {
		account, err = user.LookupId(strconv.Itoa(os.Getuid()))
	}
	if err != nil {
		return ""
	}
	return account.HomeDir
}

// Isolated reports whether this is a test, demo, smoke or branch server. Each
// sign is one such servers already carry; any one is enough.
func (e Environment) Isolated() bool {
	if e.InTest {
		return true
	}
	if off, err := strconv.ParseBool(strings.TrimSpace(e.Getenv(platform.NoDesktopOpenEnv))); err == nil && off {
		return true
	}
	// Every sandbox script gives the server a HOME of its own. An account home
	// that cannot be read cannot be compared, and counts as isolated.
	if e.AccountHome == "" || e.Home == "" || physical(e.Home) != physical(e.AccountHome) {
		return true
	}
	dataDir := strings.TrimSpace(e.Getenv("ORI_DATA_DIR"))
	if dataDir == "" {
		return false
	}
	dataDir = physical(dataDir)
	if filepath.Base(dataDir) == branchDataDirName {
		return true
	}
	// A Go test that starts the built server hands it a temporary data dir.
	for _, temp := range e.TempDirs {
		if temp == "" {
			continue
		}
		if rel, err := filepath.Rel(physical(temp), dataDir); err == nil && filepath.IsLocal(rel) {
			return true
		}
	}
	return false
}

func physical(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return filepath.Clean(path)
}
