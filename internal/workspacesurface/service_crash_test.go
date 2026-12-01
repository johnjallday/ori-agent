//go:build !windows

package workspacesurface

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"testing"
	"time"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

const crashServiceEnv = "ORI_TEST_CRASH_SERVICE"

// TestCrashServiceProcess is not a test: it is the plugin service the test below
// starts, kills and expects to be started again.
func TestCrashServiceProcess(t *testing.T) {
	if os.Getenv(crashServiceEnv) != "1" {
		t.Skip("only run as a child process")
	}
	server := sdkmcp.NewServer(&sdkmcp.Implementation{Name: "crash-service", Version: "1"}, nil)
	type answer struct {
		PID int `json:"pid"`
	}
	sdkmcp.AddTool(server, &sdkmcp.Tool{Name: "status.read", Description: "Its process."},
		func(context.Context, *sdkmcp.CallToolRequest, struct{}) (*sdkmcp.CallToolResult, answer, error) {
			return nil, answer{PID: os.Getpid()}, nil
		})
	_ = server.Run(context.Background(), &sdkmcp.StdioTransport{})
	os.Exit(0)
}

// A service that died, by a crash or a kill, is started again at the next call.
// Its exit status is not a sign that it might still be running.
func TestServiceManagerStartsARealServiceAgainAfterItDied(t *testing.T) {
	if testing.Short() {
		t.Skip("starts processes")
	}
	manager := NewServiceManager(nil)
	spec := ServiceSpec{PluginID: "crash-plugin", PluginGeneration: 1, ServiceID: "crash-service", Command: os.Args[0],
		Args: []string{"-test.run=^TestCrashServiceProcess$"}, Env: map[string]string{crashServiceEnv: "1"},
		MaxConcurrency: 1, StartupTimeout: 20 * time.Second, ShutdownTimeout: 5 * time.Second}
	call := func() (int, error) {
		output, err := manager.Call(context.Background(), spec, ServiceCall{Operation: "status.read", Timeout: 20 * time.Second})
		if err != nil {
			return 0, err
		}
		var answer struct {
			PID int `json:"pid"`
		}
		return answer.PID, json.Unmarshal(output, &answer)
	}
	first, err := call()
	if err != nil || first == 0 {
		t.Fatalf("first call = %d, %v", first, err)
	}
	last := first
	for round := range 3 {
		if err := syscall.Kill(last, syscall.SIGKILL); err != nil {
			t.Fatal(err)
		}
		next, err := call()
		if err != nil || next == last || next == 0 {
			t.Fatalf("round %d: after the service was killed: pid %d (was %d), %v", round, next, last, err)
		}
		last = next
	}
	t.Cleanup(func() { _ = syscall.Kill(last, syscall.SIGKILL) })
}

func TestStopOutcomeTreatsOnlyAnExitStatusAsStopped(t *testing.T) {
	exited := exec.Command("sh", "-c", "exit 2").Run()
	var status *exec.ExitError
	if !errors.As(exited, &status) {
		t.Fatalf("fixture = %v", exited)
	}
	if err := stopOutcome(fmt.Errorf("failed to close client session: %w", exited)); err != nil {
		t.Fatalf("an exited process = %v", err)
	}
	unknown := errors.New("broken pipe")
	if err := stopOutcome(unknown); !errors.Is(err, unknown) {
		t.Fatalf("an unknown close = %v", err)
	}
	if err := stopOutcome(nil); err != nil {
		t.Fatal(err)
	}
}
