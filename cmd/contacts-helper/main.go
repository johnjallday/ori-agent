// Command contacts-helper builds ori-contacts-helper, the program inside the
// Mac app that reads your Mac's Contacts app for Ori's Contacts station and
// saves one change there when the person pressed Add.
//
// Ori's server must build with cgo switched off, and macOS's contacts framework
// needs cgo, so the work happens here, in a separate program the server runs:
//
//	ori-contacts-helper status            the permission; never asks
//	ori-contacts-helper request-access    ask macOS, once
//	ori-contacts-helper read              names, numbers and birthdays
//	ori-contacts-helper add               one number, or one contact
//	ori-contacts-helper undo              take that back
//
// It has no MCP server and no tool: only Ori's own routes run it. Everything
// but the framework calls lives in internal/maccontacts, where it is tested
// against a made-up address book. The file that calls the framework is run by
// no test.
//
// Built anywhere but on a Mac, or without cgo, it reports "unsupported" and
// reads nothing.
package main

import (
	"context"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"github.com/johnjallday/ori-agent/internal/isolation"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

func init() {
	// request-access pumps the main thread's run loop while it waits.
	runtime.LockOSThread()
}

func main() {
	os.Exit(run())
}

func run() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return maccontacts.Run(ctx, os.Args[1:], storeFor(isolation.Current(), newStore), os.Stdin, os.Stdout, os.Stderr)
}

// storeFor is the second guard. Only a person's own Ori may start this program
// (maccontacts.Host). It inherits that server's environment, so it can tell a
// demo, a sandbox, a test or a branch server by itself, and reaches no address
// book for one.
func storeFor(env isolation.Environment, reach func() maccontacts.Store) maccontacts.Store {
	if env.Isolated() {
		return maccontacts.UnsupportedStore{Reason: maccontacts.ReasonSandboxed}
	}
	return reach()
}
