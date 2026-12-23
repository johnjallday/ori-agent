// Package beeper is Ori's own client for Beeper Desktop on this Mac, and the
// connection a person makes to it from the Contacts station.
//
// Beeper Desktop answers at one address, http://127.0.0.1:23373, which is set
// here in code. Nothing a person, a page, a route or a stored value can change
// moves it (see Resolve). This package reads, and it posts one message for one
// press on a card (send.go). It has no code for Beeper's own approval step: only
// the person's press on Beeper's page grants.
package beeper

import (
	"net"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/platform"
)

// desktopPort is where Beeper Desktop listens. It listens on IPv4 loopback only.
const (
	desktopPort  = 23373
	loopbackHost = "127.0.0.1"
)

// EnvStandInPort names the port of a stand-in Beeper on this Mac
// (tests/fixtures/fake-beeper). It holds a port number and nothing else, so it
// cannot name another machine, and only an isolated server reads it: a test, a
// demo or a branch server. A person's own Ori ignores it, also when a .env
// file sets it.
const EnvStandInPort = "ORI_BEEPER_STANDIN_PORT"

// branchDataDirName is the data dir scripts/branch-server.sh gives a branch
// server, inside a workspace directory it empties on every start.
const branchDataDirName = ".ori-data"

// Target is where a server may look for Beeper. The zero value is nowhere:
// every request answers ErrClosed without opening a connection.
type Target struct {
	port int
}

// Desktop reports whether this is the real Beeper Desktop.
func (t Target) Desktop() bool { return t.port == desktopPort }

// Address is the one address of this target, or "" when there is none.
func (t Target) Address() string {
	if t.port == 0 {
		return ""
	}
	return "http://" + t.hostPort()
}

func (t Target) hostPort() string {
	return net.JoinHostPort(loopbackHost, strconv.Itoa(t.port))
}

// environment is what Resolve looks at, so a test can describe any server.
type environment struct {
	getenv      func(string) string
	inTest      bool
	accountHome string
	home        string
	tempDirs    []string
}

// Resolve decides once, when the server is built, where it may look for Beeper.
//
// A person's own Ori: Beeper Desktop, always. An isolated server: the stand-in
// it was given, or nowhere. An isolated server never gets Beeper Desktop, so a
// test that calls every route, a demo and a branch server cannot reach the
// Beeper of whoever runs them, and nobody has to remember a switch.
func Resolve() Target {
	env := environment{
		getenv:      os.Getenv,
		inTest:      testing.Testing(),
		accountHome: accountHome(),
		tempDirs:    []string{os.TempDir(), "/tmp"},
	}
	env.home, _ = os.UserHomeDir()
	return resolve(env)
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

func resolve(env environment) Target {
	if !isolated(env) {
		return Target{port: desktopPort}
	}
	port, err := strconv.Atoi(strings.TrimSpace(env.getenv(EnvStandInPort)))
	if err != nil || port < 1 || port > 65535 || port == desktopPort {
		return Target{}
	}
	return Target{port: port}
}

// isolated reports whether this server is a test, demo, smoke or branch
// server. Each sign is one such servers already carry; any one is enough.
func isolated(env environment) bool {
	if env.inTest {
		return true
	}
	if off, err := strconv.ParseBool(strings.TrimSpace(env.getenv(platform.NoDesktopOpenEnv))); err == nil && off {
		return true
	}
	// Every sandbox script gives the server a HOME of its own. An account home
	// that cannot be read cannot be compared, and counts as isolated.
	if env.accountHome == "" || env.home == "" || physical(env.home) != physical(env.accountHome) {
		return true
	}
	dataDir := strings.TrimSpace(env.getenv("ORI_DATA_DIR"))
	if dataDir == "" {
		return false
	}
	dataDir = physical(dataDir)
	if filepath.Base(dataDir) == branchDataDirName {
		return true
	}
	// A Go test that starts the built server hands it a temporary data dir.
	for _, temp := range env.tempDirs {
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
