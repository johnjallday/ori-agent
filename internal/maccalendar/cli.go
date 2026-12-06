package maccalendar

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// DefaultRequestTimeout is how long request-access waits for the person to
// answer the macOS dialog before it gives up and reports the state as it is.
const DefaultRequestTimeout = 5 * time.Minute

// RunOptions configures Run.
type RunOptions struct {
	// Version is reported in the MCP handshake.
	Version string
	// Location anchors all-day events and is the zone times are written in.
	// Nil means time.Local.
	Location *time.Location
	// Transport serves the mcp subcommand. Nil means stdio.
	Transport mcp.Transport
}

// Run is the helper's whole command line, shared by the real helper and the
// demo stand-in so both behave alike:
//
//	status                         print the permission state; never asks
//	request-access [-timeout 5m]   ask macOS for full access; print the state after
//	mcp                            serve the read-only tools over stdio
//
// It returns the process exit code. Only the status JSON, and the MCP
// protocol, go to stdout; stderr gets usage and error lines that never carry
// anything read from a calendar.
func Run(ctx context.Context, args []string, store Store, opts RunOptions, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}
	svc := NewService(store, opts.Location)
	switch args[0] {
	case CommandStatus:
		return writeStatus(stdout, stderr, svc.Status())
	case CommandRequestAccess:
		flags := flag.NewFlagSet(CommandRequestAccess, flag.ContinueOnError)
		flags.SetOutput(stderr)
		timeout := flags.Duration("timeout", DefaultRequestTimeout, "how long to wait for an answer in the macOS dialog")
		if err := flags.Parse(args[1:]); err != nil {
			return 2
		}
		reqCtx, cancel := context.WithTimeout(ctx, *timeout)
		defer cancel()
		status, err := svc.RequestAccess(reqCtx)
		if err != nil && reqCtx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "request-access: %v\n", err)
			return 1
		}
		// No answer before the timeout is not a failure: the state is
		// reported as it stands, still "not asked".
		return writeStatus(stdout, stderr, status)
	case CommandMCP:
		transport := opts.Transport
		if transport == nil {
			transport = &mcp.StdioTransport{}
		}
		if err := NewMCPServer(svc, opts.Version).Run(ctx, transport); err != nil && ctx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "mcp: %v\n", err)
			return 1
		}
		return 0
	default:
		usage(stderr)
		return 2
	}
}

func writeStatus(stdout, stderr io.Writer, status Status) int {
	if err := json.NewEncoder(stdout).Encode(status); err != nil {
		_, _ = fmt.Fprintf(stderr, "write status: %v\n", err)
		return 1
	}
	return 0
}

func usage(stderr io.Writer) {
	_, _ = fmt.Fprintf(stderr, "usage: %s <%s | %s [-timeout 5m] | %s>\n", HelperBinaryName, CommandStatus, CommandRequestAccess, CommandMCP)
}
