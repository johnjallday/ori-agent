package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
)

// stageStandIn copies the example plugin, whose status then answers what it was
// told of the stage. asks is whether its manifest asks for it.
func stageStandIn(t *testing.T, asks bool) string {
	t.Helper()
	source := t.TempDir()
	if err := os.CopyFS(source, os.DirFS(filepath.Join("..", "..", "examples", "plugins", "workspace-surface-demo"))); err != nil {
		t.Fatal(err)
	}
	service := filepath.Join(source, "artifacts", "demo-service.py")
	data, err := os.ReadFile(service)
	if err != nil {
		t.Fatal(err)
	}
	const says = `"The copyable MCP stdio example is responding."`
	told := strings.Replace(string(data), says, `json.dumps([arguments["context"].get("project_stage"), sorted(arguments["context"])])`, 1)
	if told == string(data) {
		t.Fatal("the example's status changed: find its description again")
	}
	if err := os.WriteFile(service, []byte(told), 0o700); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte(told))
	editJSON(t, filepath.Join(source, ".ori-plugin", "plugin.json"), func(manifest map[string]any) {
		service := manifest["services"].([]any)[0].(map[string]any)
		for _, artifact := range service["artifacts"].([]any) {
			artifact.(map[string]any)["sha256"], artifact.(map[string]any)["size"] = hex.EncodeToString(digest[:]), len(told)
		}
		if !asks {
			return
		}
		manifest["requires_host_features"] = []any{plugin.HostFeatureProjectStageV1}
		for _, operation := range service["operations"].([]any) {
			if operation := operation.(map[string]any); operation["id"] == "status.read" {
				operation["host_context"] = []any{plugin.HostContextProjectStage}
			}
		}
	})
	return source
}

func (s *catalogPopupServer) post(path, body string) (int, string) {
	s.t.Helper()
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	request.Header.Set("Origin", "http://"+request.Host)
	request.Header.Set("Content-Type", "application/json")
	s.mux.ServeHTTP(response, request)
	return response.Code, response.Body.String()
}

// The whole way, as a browser goes it: the owner's word in the Base, the route, the
// plugin's own process. The stand-in is one Ori restored at its start.
func TestProjectStage_ReachesThePluginThatAsks(t *testing.T) {
	for name, asks := range map[string]bool{"asks": true, "does not ask": false} {
		t.Run(name, func(t *testing.T) {
			s := newCatalogPopupServer(t)
			installed, err := s.plugins.Manager().Install(stageStandIn(t, asks), "", func(plugin.TrustReport) bool { return true })
			if err != nil {
				t.Fatal(err)
			}
			if err := s.plugins.Manager().SetEnabled(installed.Name, true); err != nil {
				t.Fatal(err)
			}
			s.mux = http.NewServeMux()
			if s.builder.workspaceCapabilityRegistry, err = workspacecapability.NewBuiltinRegistry(); err != nil {
				t.Fatal(err)
			}
			s.builder.wireWorkspaceSurfaces()
			t.Cleanup(func() { _ = s.builder.workspaceSurfaceServices.Shutdown() })
			s.builder.workspaceSurfaceHandler.Register(s.mux)

			s.linkSong("song-a")
			s.linkSong("song-b")
			for _, id := range []string{"song-a", "song-b"} {
				song, err := s.store.Get(id)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := song.AddInstalledCapability(workspace.InstalledCapability{ID: "demo-tools", Version: 1, InstalledAt: time.Now().UTC(), Source: workspace.InstallSourceBlueprint,
					Owner: &workspace.CapabilityOwner{Kind: workspace.CapabilityOwnerPlugin, PluginID: installed.Name, PluginVersion: installed.Version}}); err != nil {
					t.Fatal(err)
				}
				if err := s.store.Save(song); err != nil {
					t.Fatal(err)
				}
			}
			library := projectlibrary.NewStore(s.store)
			scope := projectlibrary.Scope{OwnerUserID: "local", HomeID: s.home.ID, ProviderID: "music-project-management", ProgramID: "music-producer-assistant"}
			review, err := library.ReviewInitialize(scope)
			if err != nil {
				t.Fatal(err)
			}
			doc, _, err := library.CommitInitialize(scope, review.Token, "init")
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range doc.Entries {
				if entry.Link == nil || entry.Link.WorkspaceID != "song-a" {
					continue
				}
				stage := "mixing"
				patch := projectlibrary.FieldsPatch{Stage: &stage}
				review, err := library.ReviewFields(scope, entry.ID, entry.Fields.Revision, patch, "local")
				if err != nil {
					t.Fatal(err)
				}
				if _, _, err := library.CommitFields(scope, entry.ID, review.Token, "stage", entry.Fields.Revision, patch, "local"); err != nil {
					t.Fatal(err)
				}
			}

			session := func(id string) string {
				t.Helper()
				code, body := s.call(http.MethodPost, "/api/workspaces/"+id+"/surfaces/plugin:workspace-surface-demo:demo-tools:main/sessions")
				var opened struct{ Session string }
				if err := json.Unmarshal([]byte(body), &opened); err != nil || code != http.StatusCreated {
					t.Fatalf("open in %s = %d %s", id, code, body)
				}
				return opened.Session
			}
			told := func(id string) string {
				t.Helper()
				code, body := s.post("/api/workspace-surfaces/operations", `{"session":"`+session(id)+`","operation_id":"status.read","input":{}}`)
				var answer struct {
					Output struct{ Description string }
				}
				if err := json.Unmarshal([]byte(body), &answer); err != nil || code != http.StatusOK {
					t.Fatalf("status in %s = %d %s", id, code, body)
				}
				return answer.Output.Description
			}
			const without = `[null, ["plugin_data_root", "project_entry", "scopes", "workspace_id", "workspace_root"]]`
			want := without
			if asks {
				want = `["mixing", ["plugin_data_root", "project_entry", "project_stage", "scopes", "workspace_id", "workspace_root"]]`
			}
			if got := told("song-a"); got != want {
				t.Errorf("song-a: the plugin was told %s, want %s", got, want)
			}
			if got := told("song-b"); got != without {
				t.Errorf("song-b has no stage: the plugin was told %s", got)
			}
			// The browser has no way to say a stage of its own.
			open := session("song-b")
			for _, body := range []string{
				`{"session":"` + open + `","operation_id":"status.read","input":{"project_stage":"mastering"}}`,
				`{"session":"` + open + `","operation_id":"status.read","input":{},"context":{"project_stage":"mastering"}}`,
			} {
				if code, answer := s.post("/api/workspace-surfaces/operations", body); code != http.StatusBadRequest {
					t.Errorf("%s = %d %s", body, code, answer)
				}
			}
		})
	}
}
