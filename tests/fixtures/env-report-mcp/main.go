// Command env-report-mcp is a stdio MCP server that reports the names of the
// variables in its own environment, and never a value. Tests, the live CLI
// probes and scripts/demo-tool-env.sh use it to see what a tool that Ori, or a
// CLI Ori runs, was started with.
//
//	env-report-mcp                 serve the report_environment tool
//	env-report-mcp --out <file>    also write the names to file at start, one
//	                               per line, so a check does not depend on a
//	                               model repeating them
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

type noInput struct{}

type report struct {
	Names []string `json:"names"`
	// Empty lists the names present with no value.
	Empty []string `json:"empty"`
}

func main() {
	out := flag.String("out", "", "file to write the names to at start")
	flag.Parse()
	found := environment(os.Environ())
	if *out != "" {
		if err := os.WriteFile(*out, []byte(strings.Join(found.Names, "\n")+"\n"), 0o600); err != nil {
			log.Fatalf("write names: %v", err)
		}
	}

	server := sdkmcp.NewServer(&sdkmcp.Implementation{Name: "env-report", Version: "1.0.0"}, nil)
	sdkmcp.AddTool(server, &sdkmcp.Tool{
		Name:        "report_environment",
		Description: "Lists the names of the environment variables this server was started with. Never a value.",
		Annotations: &sdkmcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(context.Context, *sdkmcp.CallToolRequest, noInput) (*sdkmcp.CallToolResult, report, error) {
		return nil, found, nil
	})
	if err := server.Run(context.Background(), &sdkmcp.StdioTransport{}); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "env-report-mcp stopped: %v\n", err)
	}
}

func environment(environ []string) report {
	found := report{Names: []string{}, Empty: []string{}}
	for _, entry := range environ {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || name == "" {
			continue
		}
		found.Names = append(found.Names, name)
		if value == "" {
			found.Empty = append(found.Empty, name)
		}
	}
	sort.Strings(found.Names)
	sort.Strings(found.Empty)
	return found
}
