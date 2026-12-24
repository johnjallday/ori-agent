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
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/isolation"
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

// Resolve decides once, when the server is built, where it may look for Beeper.
//
// A person's own Ori: Beeper Desktop, always. An isolated server
// (internal/isolation): the stand-in it was given, or nowhere. An isolated
// server never gets Beeper Desktop, so a test that calls every route, a demo
// and a branch server cannot reach the Beeper of whoever runs them, and nobody
// has to remember a switch.
func Resolve() Target {
	return resolve(isolation.Current())
}

func resolve(env isolation.Environment) Target {
	if !env.Isolated() {
		return Target{port: desktopPort}
	}
	port, err := strconv.Atoi(strings.TrimSpace(env.Getenv(EnvStandInPort)))
	if err != nil || port < 1 || port > 65535 || port == desktopPort {
		return Target{}
	}
	return Target{port: port}
}
