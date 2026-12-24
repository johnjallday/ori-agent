package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/pluginhttp"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecapability"
)

const catalogPopupKey = "plugin:reaper-plugin:resource-catalog:main"

// catalogPopupServer is the wired surface boundary with the stand-in REAPER
// plugin installed at its release with a pop-up, and one Studio in a Base.
type catalogPopupServer struct {
	t        *testing.T
	store    *workspace.FileStore
	programs *workspace.AssistantProgramStore
	plugins  *pluginhttp.Handler
	home     *workspace.Workspace
	studio   *workspace.Workspace
	mux      *http.ServeMux
	builder  *ServerBuilder
}

func editJSON(t *testing.T, path string, edit func(map[string]any)) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	document := map[string]any{}
	if err := json.Unmarshal(data, &document); err != nil {
		t.Fatal(err)
	}
	edit(document)
	if data, err = json.Marshal(document); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// stagePopupRelease copies the stand-in plugin and adds its pop-up, as
// tests/resource-studio-fixture.spec.ts does.
func stagePopupRelease(t *testing.T) string {
	t.Helper()
	fixtures := filepath.Join("..", "..", "tests", "fixtures", "resource-studio")
	source := t.TempDir()
	if err := os.CopyFS(source, os.DirFS(filepath.Join(fixtures, "reaper-studio"))); err != nil {
		t.Fatal(err)
	}
	if err := os.CopyFS(filepath.Join(source, "ui"), os.DirFS(filepath.Join(fixtures, "reaper-studio-popup", "ui"))); err != nil {
		t.Fatal(err)
	}
	sdk, err := os.ReadFile(filepath.Join("..", "web", "static", "js", "plugin", "workspace-surface-sdk.js"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "ui", "workspace-surface-sdk.js"), sdk, 0o600); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(fixtures, "reaper-studio-popup", "release.json"))
	if err != nil {
		t.Fatal(err)
	}
	release := map[string]any{}
	if err := json.Unmarshal(data, &release); err != nil {
		t.Fatal(err)
	}
	editJSON(t, filepath.Join(source, ".ori-plugin", "plugin.json"), func(manifest map[string]any) {
		manifest["version"] = release["version"]
		manifest["requires_host_features"] = append(manifest["requires_host_features"].([]any), release["host_feature"])
		service := manifest["services"].([]any)[0].(map[string]any)
		service["operations"] = append(service["operations"].([]any), release["operations"].([]any)...)
		manifest["resource_catalog_surface"] = release["resource_catalog_surface"]
	})
	editJSON(t, filepath.Join(source, ".claude-plugin", "plugin.json"), func(manifest map[string]any) {
		manifest["version"] = release["version"]
	})
	return source
}

func newCatalogPopupServer(t *testing.T) *catalogPopupServer {
	t.Helper()
	t.Setenv("ORI_DATA_DIR", t.TempDir())
	store, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	plugins := pluginhttp.NewHandler(nil, nil, t.TempDir())
	installed, err := plugins.Manager().Install(stagePopupRelease(t), "", func(plugin.TrustReport) bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if err := plugins.Manager().SetEnabled(installed.Name, true); err != nil {
		t.Fatal(err)
	}

	s := &catalogPopupServer{t: t, store: store, programs: workspace.NewAssistantProgramStore(store), plugins: plugins, mux: http.NewServeMux()}
	homeOwner := workspace.AssistantProgramHomeOwner{
		PluginID: "music-project-management", PluginVersion: "0.4.0", ProgramID: "music-producer-assistant", HomeSchemaVersion: 1, HomeVersion: 1,
		DeclarationDigest: strings.Repeat("a", 64), PluginGeneration: 3, ComponentFingerprint: strings.Repeat("b", 64),
	}
	s.home, _, err = s.programs.EnsureNamedIndependentStation(
		workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: homeOwner.PluginID, ProgramID: homeOwner.ProgramID},
		&workspace.AssistantProgramDeclaration{
			SchemaVersion: workspace.AssistantProgramSchemaVersion, ID: homeOwner.ProgramID, StationName: "Music Production Home",
			Roles: []workspace.AssistantProgramRoleSpec{{ID: "portfolio_manager", Label: "Portfolio Manager", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true, SystemPrompt: "Coordinate."}},
		}, "Music Production Home", homeOwner)
	if err != nil {
		t.Fatal(err)
	}
	s.linkStudio()

	handler := sessionhttp.New(nil)
	handler.SetWorkspaceTaskStore(store)
	handler.SetInstalledPluginLister(plugins.Manager())
	capabilities, err := workspacecapability.NewBuiltinRegistry()
	if err != nil {
		t.Fatal(err)
	}
	builder := &ServerBuilder{
		workspaceStore: store, workspaceFileStore: store, pluginHandler: plugins,
		workspaceCapabilityRegistry: capabilities, sessionHandler: handler,
	}
	builder.wireWorkspaceSurfaces()
	builder.workspaceSurfaceHandler.Register(s.mux)
	s.builder = builder
	return s
}

func (s *catalogPopupServer) linkStudio() {
	s.t.Helper()
	const templateID = "plugin:reaper-plugin:reaper-studio"
	state := s.home.GetAssistantProgramState()
	key := state.Key.Normalize()
	studio := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "REAPER Studio"})
	studio.ID, studio.OwnerUserID = "studio-one", "local"
	studio.SetTemplateProvenance(&workspace.TemplateProvenance{
		TemplateID: templateID, AssistantProgram: state.Declaration,
		AssistantProjectRoles: []workspace.AssistantProgramRoleSpec{{ID: "reaper-studio-assistant", Label: "REAPER Studio Assistant",
			Scope: workspace.AssistantRoleScopeProject, Required: true, Primary: true, SystemPrompt: "Explain the catalog."}},
		GroupRequirement: &workspace.GroupRequirementSnapshot{
			SchemaVersion: workspace.GroupRequirementSnapshotSchemaVersion, Policy: "required", SelectedComposition: workspace.GroupRequirementCompositionGrouped,
			TemplateID: templateID, DefinitionDigest: strings.Repeat("e", 64), ReviewDigest: strings.Repeat("f", 64),
			OperationDigest: strings.Repeat("1", 64), AppliedAt: time.Now().UTC(), ProgramKey: &key,
			HomeWorkspaceID: s.home.ID, ProjectLinkID: workspace.AssistantProjectLinkID(s.home.ID, studio.ID),
			HomeProvider: state.HomeProvider, ProjectProvider: &workspace.AssistantProjectProviderOwner{
				PluginID: "reaper-plugin", PluginVersion: "0.11.0", BlueprintID: "reaper-studio", BlueprintVersion: 1,
				ProjectTeamID: "reaper-studio-team", ProjectTeamSchema: 1, ProjectTeamVersion: 1, ProjectTeamDigest: strings.Repeat("c", 64),
				PluginGeneration: 5, ComponentFingerprint: strings.Repeat("d", 64), WorkspaceKind: workspace.AssistantWorkspaceKindResource,
			},
		},
	})
	if err := s.store.Save(studio); err != nil {
		s.t.Fatal(err)
	}
	if _, _, err := s.programs.EnsureProjectStation(studio.ID); err != nil {
		s.t.Fatalf("link the Studio: %v", err)
	}
	s.studio = studio
}

func (s *catalogPopupServer) call(method, path string) (int, string) {
	s.t.Helper()
	response := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, nil)
	request.Header.Set("Origin", "http://"+request.Host)
	s.mux.ServeHTTP(response, request)
	return response.Code, response.Body.String()
}

func (s *catalogPopupServer) offered(workspaceID string) bool {
	s.t.Helper()
	_, body := s.call(http.MethodGet, "/api/workspaces/"+workspaceID+"/surfaces")
	return strings.Contains(body, `"key":"`+catalogPopupKey+`"`)
}

// open returns the answer's status and the address of the pop-up's page.
func (s *catalogPopupServer) open(workspaceID string) (int, string) {
	s.t.Helper()
	code, body := s.call(http.MethodPost, "/api/workspaces/"+workspaceID+"/surfaces/"+catalogPopupKey+"/sessions")
	var opened struct {
		FrameURL string `json:"frame_url"`
	}
	if err := json.Unmarshal([]byte(body), &opened); err != nil {
		s.t.Fatalf("open answered %d %s", code, body)
	}
	return code, opened.FrameURL
}

func TestCatalogPopup_OpensInItsStudioAndNowhereElse(t *testing.T) {
	s := newCatalogPopupServer(t)
	plain := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Plain"})
	plain.OwnerUserID = "local"
	if err := s.store.Save(plain); err != nil {
		t.Fatal(err)
	}
	if !s.offered(s.studio.ID) {
		t.Fatal("the Studio is not offered its plugin's pop-up")
	}
	code, frame := s.open(s.studio.ID)
	if code != http.StatusCreated || frame == "" {
		t.Fatalf("open = %d %q", code, frame)
	}
	if code, body := s.call(http.MethodGet, frame); code != http.StatusOK {
		t.Fatalf("the open pop-up's page = %d %s", code, body)
	}
	for _, id := range []string{s.home.ID, plain.ID} {
		if s.offered(id) {
			t.Fatalf("workspace %s is offered the pop-up", id)
		}
		if code, _ := s.open(id); code != http.StatusNotFound {
			t.Fatalf("workspace %s opened the pop-up: %d", id, code)
		}
	}
}

// Each of these ends what the Studio offers: a new pop-up, and one already open.
func TestCatalogPopup_EndsWithItsPluginItsBaseAndItsStudio(t *testing.T) {
	for name, end := range map[string]func(*testing.T, *catalogPopupServer){
		"plugin off": func(t *testing.T, s *catalogPopupServer) {
			if err := s.plugins.Manager().SetEnabled("reaper-plugin", false); err != nil {
				t.Fatal(err)
			}
		},
		"detached": func(t *testing.T, s *catalogPopupServer) {
			home, err := s.store.Get(s.home.ID)
			if err != nil {
				t.Fatal(err)
			}
			review, err := s.programs.ReviewDisconnect(home.ID, s.studio.ID, home.GetAssistantProgramState().StateRevision)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := s.programs.CommitDisconnect(home.ID, review.Token, "once"); err != nil {
				t.Fatal(err)
			}
		},
		"in the Trash": func(t *testing.T, s *catalogPopupServer) {
			studio, err := s.store.Get(s.studio.ID)
			if err != nil {
				t.Fatal(err)
			}
			studio.Status = workspace.StatusTrashed
			if err := s.store.Save(studio); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			s := newCatalogPopupServer(t)
			code, frame := s.open(s.studio.ID)
			if code != http.StatusCreated {
				t.Fatalf("open = %d", code)
			}
			end(t, s)
			if s.offered(s.studio.ID) {
				t.Fatal("the pop-up is still offered")
			}
			if code, _ := s.open(s.studio.ID); code != http.StatusNotFound {
				t.Fatalf("a new pop-up opened: %d", code)
			}
			if code, _ := s.call(http.MethodGet, frame); code == http.StatusOK {
				t.Fatal("the open pop-up is still served")
			}
		})
	}
}
