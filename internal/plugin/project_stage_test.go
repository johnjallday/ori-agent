package plugin

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// stageManifest is the demo plugin with an operation that asks for the stage.
func stageManifest(t *testing.T, mutate func(root map[string]any, operation func(string) map[string]any)) []byte {
	t.Helper()
	var root map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &root); err != nil {
		t.Fatal(err)
	}
	operation := func(id string) map[string]any {
		for _, declared := range root["services"].([]any)[0].(map[string]any)["operations"].([]any) {
			if declared := declared.(map[string]any); declared["id"] == id {
				return declared
			}
		}
		t.Fatalf("no operation %q", id)
		return nil
	}
	root["requires_host_features"] = []any{HostFeatureProjectStageV1}
	operation("setting.validate")["host_context"] = []any{HostContextProjectStage}
	if mutate != nil {
		mutate(root, operation)
	}
	encoded, err := json.Marshal(root)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func TestProjectStage_WhoMayAsk(t *testing.T) {
	if _, err := ParseSurfaceContribution(stageManifest(t, nil)); err != nil {
		t.Fatalf("a surface's operation asks: %v", err)
	}
	for name, test := range map[string]struct {
		mutate func(map[string]any, func(string) map[string]any)
		code   ContributionErrorCode
	}{
		"feature not required": {func(root map[string]any, _ func(string) map[string]any) {
			delete(root, "requires_host_features")
		}, CodeHostFeatureUnsupported},
		"another name": {func(_ map[string]any, operation func(string) map[string]any) {
			operation("setting.validate")["host_context"] = []any{"project_purpose"}
		}, CodeContributionInvalid},
		"the stage and more": {func(_ map[string]any, operation func(string) map[string]any) {
			operation("setting.validate")["host_context"] = []any{HostContextProjectStage, "project_name"}
		}, CodeContributionInvalid},
		"nothing named": {func(_ map[string]any, operation func(string) map[string]any) {
			operation("setting.validate")["host_context"] = []any{}
		}, CodeContributionInvalid},
		"an agent operation": {func(_ map[string]any, operation func(string) map[string]any) {
			operation("greeting.create")["host_context"] = []any{HostContextProjectStage}
		}, CodeOperationPolicyInvalid},
		"an operation on no surface": {func(_ map[string]any, operation func(string) map[string]any) {
			operation("runtime.readiness")["host_context"] = []any{HostContextProjectStage}
		}, CodeOperationPolicyInvalid},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(stageManifest(t, test.mutate)); !ContributionErrorIs(err, test.code) {
				t.Fatalf("error = %v, want %s", err, test.code)
			}
		})
	}
}

// An Ori from before this feature refuses the release by name, before it reads
// the key it does not know, so its resolver keeps an earlier release.
func TestProjectStage_IsRefusedByAnOlderHost(t *testing.T) {
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureProjectStageV1 })
	if err := requiredFeaturesKnown(stageManifest(t, nil), older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("older host error = %v", err)
	}
}

type contextProcess struct{ calls []map[string]any }

func (p *contextProcess) Start(context.Context) error { return nil }
func (p *contextProcess) Stop(context.Context) error  { return nil }
func (p *contextProcess) Healthy() bool               { return true }
func (p *contextProcess) Call(_ context.Context, _ string, arguments map[string]any) (json.RawMessage, error) {
	p.calls = append(p.calls, arguments["context"].(map[string]any))
	return json.RawMessage(`{"state":"ready","value":"Ready"}`), nil
}

// stageCaller registers a stand-in plugin and calls its operations as the
// surface's boundary does.
func stageCaller(t *testing.T, manifest []byte, reader ProjectStageReader) func(operation, workspaceID string) map[string]any {
	t.Helper()
	contribution, err := ParseSurfaceContribution(manifest)
	if err != nil {
		t.Fatal(err)
	}
	process := &contextProcess{}
	services := workspacesurface.NewServiceManager(func(workspacesurface.ServiceSpec) workspacesurface.ServiceProcess { return process })
	t.Cleanup(func() { _ = services.Shutdown() })
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, services)
	lifecycle.SetProjectStageReader(reader)
	installed := installedSurfacePlugin(t, true, true)
	installed.WorkspaceSurfaces = contribution
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	binding, ok := registry.Binding("plugin:workspace-surface-demo:demo-tools:main")
	if !ok {
		t.Fatal("the stand-in's surface is not registered")
	}
	return func(operation, workspaceID string) map[string]any {
		t.Helper()
		before := len(process.calls)
		where := workspacesurface.WorkspaceContext{WorkspaceID: workspaceID, WorkspaceRoot: "/song", ProjectEntry: "/song/a.rpp", PluginDataRoot: "/data"}
		if operation == "" {
			_, err = binding.Runtime.Status(context.Background(), where)
		} else {
			_, err = binding.Runtime.Invoke(context.Background(), workspacesurface.Invocation{Workspace: where, Operation: operation, Input: json.RawMessage(`{}`)})
		}
		if err != nil || len(process.calls) != before+1 {
			t.Fatalf("%q in %s: %v after %d calls", operation, workspaceID, err, len(process.calls)-before)
		}
		return process.calls[before]
	}
}

func contextNames(sent map[string]any) []string { return slices.Sorted(maps.Keys(sent)) }

var plainContext = []string{"plugin_data_root", "project_entry", "scopes", "workspace_id", "workspace_root"}

func TestProjectStage_IsSentOnlyToTheOperationThatAsks(t *testing.T) {
	stages := map[string]string{"song-a": "mixing", "song-b": "writing", "odd": "released"}
	var read []string
	call := stageCaller(t, stageManifest(t, nil), func(workspaceID string) string {
		read = append(read, workspaceID)
		return stages[workspaceID]
	})
	for workspaceID, want := range map[string]string{"song-a": "mixing", "song-b": "writing"} {
		sent := call("setting.validate", workspaceID)
		if sent[HostContextProjectStage] != want || len(sent) != len(plainContext)+1 {
			t.Fatalf("%s was sent %v", workspaceID, sent)
		}
	}
	// No stage, and a word that is none of the six.
	for _, workspaceID := range []string{"no-stage", "odd"} {
		if sent := call("setting.validate", workspaceID); !slices.Equal(contextNames(sent), plainContext) {
			t.Fatalf("%s was sent %v", workspaceID, sent)
		}
	}
	// The next call has the stage as it is then.
	stages["song-a"] = "mastering"
	if sent := call("setting.validate", "song-a"); sent[HostContextProjectStage] != "mastering" {
		t.Fatalf("after the change: %v", sent)
	}
	// The plugin's other operations are sent what they always were, and no
	// library is read for them.
	read = nil
	for _, operation := range []string{"", "status.read", "greeting.create"} {
		if sent := call(operation, "song-a"); !slices.Equal(contextNames(sent), plainContext) {
			t.Fatalf("%q was sent %v", operation, sent)
		}
	}
	if len(read) != 0 {
		t.Fatalf("a stage was read for an operation that does not ask: %v", read)
	}
}

// A Base that cannot be read in time costs the call its stage, not its answer,
// and the calls after it wait for the same read.
func TestProjectStage_ASlowReadIsLeftOut(t *testing.T) {
	release := make(chan struct{})
	var reads atomic.Int32
	call := stageCaller(t, stageManifest(t, nil), func(string) string {
		reads.Add(1)
		<-release
		return "mixing"
	})
	for range 2 {
		started := time.Now()
		if sent := call("setting.validate", "song-a"); !slices.Equal(contextNames(sent), plainContext) {
			t.Fatalf("sent %v", sent)
		}
		if waited := time.Since(started); waited > 3*time.Second {
			t.Fatalf("the call waited %s", waited)
		}
	}
	if reads.Load() != 1 {
		t.Fatalf("%d reads for two waiting calls", reads.Load())
	}
	close(release)
	if sent := call("setting.validate", "song-a"); sent[HostContextProjectStage] != "mixing" {
		t.Fatalf("once it can be read: %v", sent)
	}
}

func TestProjectStage_IsNotSentToAReleaseThatDoesNotAsk(t *testing.T) {
	call := stageCaller(t, canonicalSurfaceFixture(t), func(string) string {
		t.Error("a stage was read for a plugin that does not ask")
		return "mixing"
	})
	for _, operation := range []string{"", "status.read", "greeting.create", "setting.validate"} {
		if sent := call(operation, "song-a"); !slices.Equal(contextNames(sent), plainContext) {
			t.Fatalf("%q was sent %v", operation, sent)
		}
	}
}
