package workspacesurface

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

const envServiceFlag = "WORKSPACESURFACE_TEST_ENV_SERVICE"

// TestEnvServiceProcess is not a test: it is the plugin service the test below
// starts.
func TestEnvServiceProcess(t *testing.T) {
	if os.Getenv(envServiceFlag) != "1" {
		t.Skip("only run as a child process")
	}
	server := sdkmcp.NewServer(&sdkmcp.Implementation{Name: "env-service", Version: "1"}, nil)
	type answer struct {
		Home string `json:"home"`
	}
	sdkmcp.AddTool(server, &sdkmcp.Tool{Name: "status.read", Description: "Its setting."},
		func(context.Context, *sdkmcp.CallToolRequest, struct{}) (*sdkmcp.CallToolResult, answer, error) {
			return nil, answer{Home: os.Getenv("REAPER_PLUGIN_HOME")}, nil
		})
	_ = server.Run(context.Background(), &sdkmcp.StdioTransport{})
	os.Exit(0)
}

// A dashboard's service takes settings such as REAPER_PLUGIN_HOME from Ori's own
// environment. MCP servers no longer inherit it; this must.
func TestDashboardServiceKeepsOrisEnvironment(t *testing.T) {
	t.Setenv("REAPER_PLUGIN_HOME", "/made/up/reaper")
	process := newMCPServiceProcess(ServiceSpec{PluginID: "a-plugin", ServiceID: "a-service", Command: os.Args[0],
		Args: []string{"-test.run=^TestEnvServiceProcess$"}, Env: map[string]string{envServiceFlag: "1"}})
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := process.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = process.Stop(context.Background()) })
	raw, err := process.Call(ctx, "status.read", nil)
	if err != nil {
		t.Fatal(err)
	}
	var answer struct {
		Home string `json:"home"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil || answer.Home != "/made/up/reaper" {
		t.Fatalf("answer = %s, %v", raw, err)
	}
}
