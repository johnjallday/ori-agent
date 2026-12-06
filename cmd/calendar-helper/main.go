// Command calendar-helper builds ori-calendar-helper, the program inside the
// Mac app that reads the calendars already on this Mac for Ori ("Calendars on
// this Mac").
//
// Ori's server must build with cgo switched off, and macOS's calendar
// framework needs cgo, so the reading happens here, in a separate program the
// server runs:
//
//	ori-calendar-helper status            the permission state; never asks
//	ori-calendar-helper request-access    ask macOS for full access, once
//	ori-calendar-helper mcp               read-only calendar tools over stdio
//
// Everything but the framework calls lives in internal/maccalendar, where it is
// tested against a stand-in. This package has no tests on purpose: a test that
// reached the framework would put a permission dialog on the developer's
// screen, or on the macOS CI runner.
//
// It is built for the Mac. Built anywhere else, or without cgo, it reports
// "unsupported" and reads nothing.
package main

import (
	"context"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"github.com/johnjallday/ori-agent/internal/maccalendar"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/version"
)

func init() {
	// macOS delivers the answer to the access request on the main thread's run
	// loop, which request-access pumps while it waits. Keep main there.
	runtime.LockOSThread()
}

func main() {
	os.Exit(run())
}

func run() int {
	store := newStore()
	// The sandbox switch Ori's demo and test servers set. The permission does
	// not follow their HOME override, so a helper started under one must not
	// read the real calendars of whoever runs it. Ori already refuses to start
	// the helper there; this is the second guard.
	if platform.DesktopOpenDisabled() {
		store = maccalendar.UnsupportedStore{Reason: maccalendar.ReasonSandboxed}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return maccalendar.Run(ctx, os.Args[1:], store, maccalendar.RunOptions{Version: version.Version}, os.Stdout, os.Stderr)
}
