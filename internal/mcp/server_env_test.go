package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"os"
	"slices"
	"strings"
	"testing"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

// envReportArg makes this test binary serve one tool that returns its own
// environment, so a test sees what a started server really got.
const envReportArg = "-test.run=^TestEnvReportProcess$"

const envReportFlag = "MCP_TEST_ENV_REPORT"

// TestEnvReportProcess is not a test: it is the server the tests below start.
func TestEnvReportProcess(t *testing.T) {
	if os.Getenv(envReportFlag) != "1" {
		t.Skip("only run as a child process")
	}
	server := sdkmcp.NewServer(&sdkmcp.Implementation{Name: "env-report", Version: "1"}, nil)
	type report struct {
		Environ []string `json:"environ"`
	}
	sdkmcp.AddTool(server, &sdkmcp.Tool{Name: "environ", Description: "Its environment."},
		func(context.Context, *sdkmcp.CallToolRequest, struct{}) (*sdkmcp.CallToolResult, report, error) {
			return nil, report{Environ: os.Environ()}, nil
		})
	_ = server.Run(context.Background(), &sdkmcp.StdioTransport{})
	os.Exit(0)
}

func reportedEnviron(t *testing.T, server *Server) map[string][]string {
	t.Helper()
	if err := server.Start(); err != nil {
		t.Fatalf("start: %v", err)
	}
	t.Cleanup(func() { _ = server.Stop() })
	result, err := server.CallTool(context.Background(), "environ", nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(result.StructuredContent)
	var report struct {
		Environ []string `json:"environ"`
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	got := map[string][]string{}
	for _, entry := range report.Environ {
		name, value, _ := strings.Cut(entry, "=")
		got[name] = append(got[name], value)
	}
	return got
}

func envReportServer(env, required map[string]string) ServerConfig {
	merged := map[string]string{envReportFlag: "1"}
	for name, value := range env {
		merged[name] = value
	}
	return ServerConfig{Name: "env-report", Command: os.Args[0], Args: []string{envReportArg}, Env: merged, EnvRequired: required}
}

func TestStdioServer_FindsTheShortListAndWhatItsConfigurationNames(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "made-up-key")
	t.Setenv("ORI_VAULT_PASSPHRASE", "made-up-passphrase")
	t.Setenv("DEMO_SHELL_ONLY", "shell")
	t.Setenv("DEMO_TOOL_TOKEN", "from-ori")
	t.Setenv("DEMO_BLANK", "from-ori")
	t.Setenv("DEMO_SET", "from-ori")
	t.Setenv("LC_ALL", "C")

	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(previous) })

	got := reportedEnviron(t, NewServer(envReportServer(
		map[string]string{"DEMO_CONFIGURED": "configured-value", "DEMO_SET": "configured-value", "DEMO_BLANK": "", "DEMO_EMPTY": ""},
		map[string]string{"DEMO_TOOL_TOKEN": "a token", "DEMO_BLANK": "configured, but blank", "DEMO_SET": "configured"},
	)))
	for name, want := range map[string]string{
		"PATH": os.Getenv("PATH"), "LC_ALL": "C",
		"DEMO_CONFIGURED": "configured-value",
		"DEMO_SET":        "configured-value", // the configuration wins over Ori
		"DEMO_TOOL_TOKEN": "from-ori",         // declared, no value given
		"DEMO_BLANK":      "from-ori",         // declared, blank value given
		"DEMO_EMPTY":      "",                 // set to empty and not declared: passed as set
	} {
		if values := got[name]; len(values) != 1 || values[0] != want {
			t.Errorf("%s = %q, want exactly one %q", name, values, want)
		}
	}
	for name := range got {
		if name == "ANTHROPIC_API_KEY" || name == "DEMO_SHELL_ONLY" || strings.HasPrefix(name, "ORI_") {
			t.Errorf("the server found %s", name)
		}
	}

	line := logged.String()
	if strings.Count(line, "Starting MCP server") != 1 || !strings.Contains(line, "env-report") ||
		!strings.Contains(line, "DEMO_BLANK DEMO_CONFIGURED DEMO_EMPTY DEMO_SET DEMO_TOOL_TOKEN") {
		t.Errorf("log does not name what was passed: %s", line)
	}
	for _, value := range []string{"configured-value", "from-ori", "made-up"} {
		if strings.Contains(line, value) {
			t.Errorf("log holds the value %q: %s", value, line)
		}
	}
}

// A provider key is passed when, and only when, the configuration names it.
func TestStdioServer_ANamedKeyIsPassed(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "made-up-key")
	t.Setenv("ANTHROPIC_API_KEY", "made-up-key")
	got := reportedEnviron(t, NewServer(envReportServer(nil, map[string]string{"OPENAI_API_KEY": "a key"})))
	if !slices.Equal(got["OPENAI_API_KEY"], []string{"made-up-key"}) || got["ANTHROPIC_API_KEY"] != nil {
		t.Fatalf("openai %v, anthropic %v", got["OPENAI_API_KEY"], got["ANTHROPIC_API_KEY"])
	}
}

func TestStdioServer_AMissingRequiredVariableRefusesTheStart(t *testing.T) {
	t.Setenv("DEMO_TOOL_TOKEN", "")
	server := NewServer(envReportServer(nil, map[string]string{"DEMO_TOOL_TOKEN": "a token"}))
	err := server.Start()
	if err == nil || err.Error() != "missing required environment variables: DEMO_TOOL_TOKEN (a token)" {
		t.Fatalf("err = %v", err)
	}
	if server.GetStatus() != StatusError {
		t.Fatalf("status = %s", server.GetStatus())
	}
}

// A built-in program is given the variables its resolver names, and nothing else
// of Ori's.
func TestRegistry_ABuiltinProgramGetsTheVariablesItsResolverNames(t *testing.T) {
	t.Setenv("DEMO_STAND_IN", "setting")
	t.Setenv("DEMO_SHELL_ONLY", "shell")
	reg := NewRegistry()
	reg.SetBuiltinCommand("ori:report", func() (string, []string, error) { return os.Args[0], []string{"DEMO_STAND_IN"}, nil })
	config := envReportServer(nil, nil)
	config.Command = "ori:report"
	if err := reg.AddServer(config); err != nil {
		t.Fatal(err)
	}
	server, err := reg.GetServer(config.Name)
	if err != nil {
		t.Fatal(err)
	}
	got := reportedEnviron(t, server)
	if !slices.Equal(got["DEMO_STAND_IN"], []string{"setting"}) || got["DEMO_SHELL_ONLY"] != nil {
		t.Fatalf("stand-in setting %v, shell %v", got["DEMO_STAND_IN"], got["DEMO_SHELL_ONLY"])
	}
}
