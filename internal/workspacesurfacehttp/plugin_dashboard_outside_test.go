package workspacesurfacehttp

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// outsideRuntime stands in for a dashboard runtime whose outside.fetch is
// served by Ori's fetcher.
type outsideRuntime struct {
	calls  []string
	output json.RawMessage
	err    error
}

func (r *outsideRuntime) Status(context.Context, workspacesurface.WorkspaceContext) (workspacesurface.StationStatus, error) {
	return workspacesurface.StationStatus{State: workspacesurface.StationReady, Value: "Ready"}, nil
}

func (r *outsideRuntime) Invoke(_ context.Context, invocation workspacesurface.Invocation) (workspacesurface.Result, error) {
	r.calls = append(r.calls, invocation.Workspace.WorkspaceID+"/"+invocation.Operation)
	if r.err != nil {
		return workspacesurface.Result{}, r.err
	}
	return workspacesurface.Result{Output: r.output}, nil
}

// hostsDashboardFixture registers a plugin dashboard that declared outside
// hosts, so its binding carries outside.fetch with the host-built policy.
func hostsDashboardFixture(t *testing.T) (*prototypeHTTPFixture, *outsideRuntime) {
	t.Helper()
	fixture := newPrototypeHTTPFixture(t)
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	runtime := &outsideRuntime{}
	surface := workspacesurface.Surface{
		ID: "main", Label: "Releases", Icon: workspacesurface.Icon{Kind: "host", Value: "grid"},
		Placement: workspacesurface.PlacementWorkspaceView, Modal: workspacesurface.Modal{Width: 1200, Height: 800},
		Polling:      workspacesurface.Polling{MapSeconds: 60, OpenSeconds: 60},
		OperationIDs: []string{outsidefetch.OperationID},
	}
	err := fixture.registry.RegisterTrusted(workspacesurface.Registration{
		Owner: workspacesurface.Owner{Kind: workspacesurface.OwnerPlugin, ID: "dashboard-demo", Version: "0.1.0", Generation: 4, ProtocolMin: 1, ProtocolMax: 1},
		Capabilities: []workspacesurface.Capability{{
			ID: "dashboard", Version: 1, Display: workspacesurface.Display{Name: "Releases"},
			Surfaces: []workspacesurface.Surface{surface},
		}},
		Bindings: []workspacesurface.Binding{{
			CapabilityID: "dashboard", SurfaceID: "main", AssetRoot: root, AssetVersion: "plugin-v1",
			EntryAsset: "index.html",
			Operations: map[string]workspacesurface.Operation{outsidefetch.OperationID: outsidefetch.Operation()},
			Runtime:    runtime,
		}},
	})
	if err != nil {
		t.Fatalf("the host-built outside.fetch policy was refused by the registry: %v", err)
	}
	fixture.handler.attachments = attachmentSet{values: map[string]bool{fixture.workspaceID + "\x00" + pluginDashboardKey: true}}
	return fixture, runtime
}

// A page that declared no hosts gets host_not_declared, not a generic
// "unknown operation", and nothing runs.
func TestPluginDashboardWithoutHostsCannotFetch(t *testing.T) {
	fixture, runtime := readingDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	code, refusal, body := invokeDashboard(fixture, session.Session, outsidefetch.OperationID, `{"url":"https://api.example.com/"}`)
	if code != http.StatusForbidden || refusal.Code != outsidefetch.CodeHostNotDeclared || strings.Contains(body, "output") {
		t.Fatalf("fetch without hosts = %d %s", code, body)
	}
	if len(runtime.calls) != 0 {
		t.Fatalf("runtime saw %v", runtime.calls)
	}
}

// The fetcher's fixed codes reach the page unchanged, with no data.
func TestPluginDashboardOutsideRefusalsKeepTheirCodes(t *testing.T) {
	fixture, runtime := hostsDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	for _, code := range []string{
		outsidefetch.CodeHostNotDeclared, outsidefetch.CodeBlockedAddress, outsidefetch.CodeRedirectNotAllowed,
		outsidefetch.CodeTooLarge, outsidefetch.CodeTimedOut, outsidefetch.CodeRateLimited,
		outsidefetch.CodeUnsupportedContent, outsidefetch.CodeNetworkError,
		outsidefetch.CodeKeyMissing, outsidefetch.CodeVaultLocked, outsidefetch.CodeKeyNotDeclared,
	} {
		runtime.err = &workspacesurface.OperationRefusal{Code: code, Message: "Refused for the test."}
		status, refusal, body := invokeDashboard(fixture, session.Session, outsidefetch.OperationID, `{"url":"https://api.example.com/"}`)
		if status != http.StatusConflict || refusal.Code != code || strings.Contains(body, "output") {
			t.Fatalf("%s = %d %s", code, status, body)
		}
	}
	// The page names a URL, a reuse window and at most a key, nothing else:
	// not the header a key goes in, nor its host.
	for _, input := range []string{
		`{"url":"https://api.example.com/","workspace_id":"x"}`, `{}`,
		`{"url":"https://api.example.com/","key":"k","header":"X-Api-Key"}`,
		`{"url":"https://api.example.com/","key":"k","host":"evil.example.org"}`,
		`{"url":"https://api.example.com/","key":""}`,
	} {
		if status, refusal, _ := invokeDashboard(fixture, session.Session, outsidefetch.OperationID, input); status != http.StatusBadRequest || refusal.Code != "input_invalid" {
			t.Fatalf("%s = %d %+v", input, status, refusal)
		}
	}
}

// A full 1 MB response passes the broker's output checks: the host-built
// operation is allowed more than a plugin manifest's 256 KiB.
func TestPluginDashboardOutsideFetchPassesAOneMegabyteResponse(t *testing.T) {
	fixture, runtime := hostsDashboardFixture(t)
	session, _ := openFrame(t, fixture, pluginDashboardKey)
	output, err := outsidefetch.Encode(outsidefetch.Response{Status: 200, ContentType: "text/plain", Body: strings.Repeat("a", outsidefetch.MaxResponseBytes)})
	if err != nil {
		t.Fatal(err)
	}
	runtime.output = output
	status, _, body := invokeDashboard(fixture, session.Session, outsidefetch.OperationID, `{"url":"https://api.example.com/","reuse_seconds":60}`)
	if status != http.StatusOK || len(body) < outsidefetch.MaxResponseBytes {
		t.Fatalf("1 MB response = %d (%d bytes)", status, len(body))
	}
	if len(runtime.calls) != 1 || runtime.calls[0] != fixture.workspaceID+"/"+outsidefetch.OperationID {
		t.Fatalf("runtime saw %v", runtime.calls)
	}
}

// User dashboards are unchanged: outside.fetch is not an operation they have.
func TestUserDashboardHasNoOutsideFetch(t *testing.T) {
	fixture := pluginDashboardFixture(t)
	session, _ := openFrame(t, fixture, stubDashboardKey)
	if code, refusal, _ := invokeDashboard(fixture, session.Session, outsidefetch.OperationID, `{"url":"https://api.example.com/"}`); code != http.StatusNotFound || refusal.Code != "operation_unknown" {
		t.Fatalf("user dashboard fetch = %d %+v", code, refusal)
	}
}
