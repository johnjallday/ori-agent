package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type buildPreparationFixture struct {
	h          *Handler
	agents     *agentstore.CompositeStore
	workspaces workspace.Store
	builds     *memoryBuildStore
	janitor    *filejanitor.Service
	folders    *fakeBuildFolders
	build      personalassistant.WorkspaceBuildSession
	root       string
}

func newBuildPreparationFixture(t *testing.T) *buildPreparationFixture {
	t.Helper()
	h, agents, workspaces, cleanup := reviewedFileJanitorHandler(t)
	t.Cleanup(cleanup)
	root := t.TempDir()
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "invoice.pdf")
	if err := os.WriteFile(file, []byte("unchanged synthetic source"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(file, old, old); err != nil {
		t.Fatal(err)
	}
	tpl, err := h.resolveProjectTemplate("file-janitor", "")
	if err != nil {
		t.Fatal(err)
	}
	plan := h.buildTemplateAgentPlan(tpl)
	intent, err := json.Marshal(workspaceTeamIntent{Version: workspaceTeamIntentVersion, Mode: workspaceTeamModeStaffed, PlanRevision: plan.Revision})
	if err != nil {
		t.Fatal(err)
	}
	staffing, err := json.Marshal([]roleStaffingInput{{RoleID: projecttemplates.AgentRoleIDs(tpl.Agents)[0], Mode: roleStaffingModeCreate,
		Name: "Reviewed Curator", Provider: "ollama", Model: "reviewed-model", SystemPrompt: "Keep this exact edited prompt."}})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	build := personalassistant.WorkspaceBuildSession{ID: uuid.NewString(), Status: personalassistant.WorkspaceBuildOpen,
		Version: 1, CreatedAt: now, UpdatedAt: now, EntryPoint: "home_cockpit_create",
		Draft: personalassistant.BuildDraft{TemplateID: "file-janitor", Name: "My reviewed inbox", Description: "Edited description", Mission: "My explicit goal",
			Color: "#557766", Tags: []string{"reviewed"}, TeamIntent: intent, RoleStaffing: staffing, ExistingAgentNames: []string{}},
		Folder: &personalassistant.BuildFolder{Observation: *testObservation()},
	}
	builds := &memoryBuildStore{now: now, doc: personalassistant.WorkspaceBuildDocument{SchemaVersion: personalassistant.WorkspaceBuildSchemaVersion, Version: 1, Sessions: []personalassistant.WorkspaceBuildSession{build}}}
	janitor := filejanitor.NewService(filejanitor.NewStore(h.workspaceStore), workspaces)
	folders := &fakeBuildFolders{root: root}
	h.workspaceBuild = &WorkspaceBuildDeps{Store: builds, Folders: folders,
		Assistant: func(context.Context, string) (*personalassistant.Projection, error) {
			return &personalassistant.Projection{HQWorkspaceID: "synthetic-hq"}, nil
		},
		FileJanitor: func() (*filejanitor.Service, filejanitor.PreparationAutomation) { return janitor, nil },
	}
	return &buildPreparationFixture{h, agents, workspaces, builds, janitor, folders, build, root}
}

func (f *buildPreparationFixture) call(action string, body any) *httptest.ResponseRecorder {
	data, _ := json.Marshal(body)
	request := httptest.NewRequest(http.MethodPost, "/api/workspaces/build-sessions/"+f.build.ID+"/"+action, bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	f.h.HandleWorkspaces(recorder, request)
	return recorder
}

func (f *buildPreparationFixture) review(t *testing.T) buildPreparationRequest {
	t.Helper()
	request := buildPreparationRequest{Version: f.build.Version}
	response := f.call("janitor-review", request)
	if response.Code != http.StatusOK {
		t.Fatalf("review: %d %s", response.Code, response.Body.String())
	}
	var body struct {
		Review struct {
			Revision string                   `json:"review_revision"`
			Team     []buildPreparationMember `json:"team"`
		} `json:"review"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Review.Team) != 1 || body.Review.Team[0].Name != "Reviewed Curator" || body.Review.Team[0].Model != "reviewed-model" {
		t.Fatalf("review substituted the default team: %+v", body)
	}
	request.ReviewRevision = body.Review.Revision
	return request
}

func TestWorkspaceBuildPreparation_ExactEditedDraftAndOneInitialResult(t *testing.T) {
	f := newBuildPreparationFixture(t)
	parentID := uuid.NewString()
	parent := &session.Workspace{ID: parentID, Name: "Reviewed Group", Kind: session.WorkspaceKindGroup, FolderSlug: "reviewed-group", OwnerUserID: "local"}
	if err := f.h.store.CreateWorkspace(context.Background(), parent); err != nil {
		t.Fatal(err)
	}
	if err := f.h.workspaceStore.Save(&workspace.Workspace{ID: parentID, Name: parent.Name, Kind: "group", FolderSlug: parent.FolderSlug, OwnerUserID: "local", Status: workspace.StatusActive}); err != nil {
		t.Fatal(err)
	}
	f.build.Draft.ParentID = parentID
	if _, err := f.builds.Mutate(context.Background(), "local", func(doc *personalassistant.WorkspaceBuildDocument) error {
		doc.Session(f.build.ID).Draft.ParentID = parentID
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	request := f.review(t)
	if _, err := os.Stat(filepath.Join(f.root, "Filed")); !os.IsNotExist(err) {
		t.Fatal("review created Filed")
	}
	if ids, _ := f.workspaces.List(); len(ids) != 1 {
		t.Fatal("review created a workspace")
	}
	if _, exists := f.agents.GetAgent("Reviewed Curator"); exists {
		t.Fatal("review created a profile")
	}
	response := f.call("janitor-prepare", request)
	if response.Code != http.StatusOK {
		t.Fatalf("prepare: %d %s", response.Code, response.Body.String())
	}
	var body struct {
		WorkspaceID string                             `json:"workspace_id"`
		Preparation filejanitor.SetupPreparationResult `json:"preparation"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	var routeBody map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &routeBody); err != nil {
		t.Fatal(err)
	}
	folder, err := f.h.workspaceStore.GetFolderPath(body.WorkspaceID)
	if err != nil || routeBody["folder_slug"] != filepath.Base(folder) || routeBody["folder_slug"] == body.WorkspaceID {
		t.Fatalf("non-canonical route: %+v, %v", routeBody, err)
	}
	accepted := f.call("janitor-review", map[string]any{"version": f.build.Version, "monitoring": false})
	var acceptedBody struct {
		Review struct {
			FolderSlug string `json:"folder_slug"`
		} `json:"review"`
	}
	if err := json.Unmarshal(accepted.Body.Bytes(), &acceptedBody); err != nil || acceptedBody.Review.FolderSlug != routeBody["folder_slug"] {
		t.Fatalf("recovery route: %s, %v", accepted.Body.String(), err)
	}
	ws, err := f.h.readReviewedWorkspace(body.WorkspaceID)
	if err != nil || ws.Name != f.build.Draft.Name || ws.Description != f.build.Draft.Description || ws.Mission != f.build.Draft.Mission || ws.ParentID != parentID {
		t.Fatalf("edited draft changed: %+v, %v", ws, err)
	}
	assertAnchoredJanitorWorkspace(t, ws, f.root)
	for _, dir := range []string{workspace.FilesDir, workspace.NotesDir} {
		if _, err := os.Stat(filepath.Join(folder, dir)); !os.IsNotExist(err) {
			t.Fatalf("anchored hire scaffolded %s: %v", dir, err)
		}
	}
	row, err := f.h.store.GetWorkspace(context.Background(), body.WorkspaceID)
	if err != nil || row.Color != f.build.Draft.Color || !strings.Contains(strings.Join(ws.Tags, ","), "reviewed") {
		t.Fatalf("color/tags changed: %+v, %v", row, err)
	}
	profile, found := f.agents.GetAgent("Reviewed Curator")
	if !found || profile.Settings.Model != "reviewed-model" || profile.Settings.SystemPrompt != "Keep this exact edited prompt." || profile.AssistantSetup == nil {
		t.Fatalf("edited team changed: %+v", profile)
	}
	if _, found := f.agents.GetAgent("File Curator"); found {
		t.Fatal("default curator substituted for reviewed team")
	}
	if body.Preparation.Status == nil || !body.Preparation.Status.Settings.ManualScansOnly() || body.Preparation.Result == nil || body.Preparation.Result.EligibleCount != 1 {
		t.Fatalf("not manual-ready with initial result: %+v", body)
	}
	for range 2 {
		replay := f.call("janitor-prepare", request)
		if replay.Code != http.StatusOK {
			t.Fatalf("replay: %d %s", replay.Code, replay.Body.String())
		}
		var got struct {
			WorkspaceID string                             `json:"workspace_id"`
			Preparation filejanitor.SetupPreparationResult `json:"preparation"`
		}
		if err := json.Unmarshal(replay.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got.WorkspaceID != body.WorkspaceID || got.Preparation.Result.BatchID != body.Preparation.Result.BatchID {
			t.Fatal("response-loss replay duplicated result")
		}
	}
	if ids, _ := f.workspaces.List(); len(ids) != 2 {
		t.Fatalf("duplicate workspace: %v", ids)
	}
	if source, err := os.ReadFile(filepath.Join(f.root, "invoice.pdf")); err != nil || string(source) != "unchanged synthetic source" {
		t.Fatal("source changed")
	}
}

func TestWorkspaceBuildPreparation_ReviewIsObservationalAndNeedsNoModel(t *testing.T) {
	f := newBuildPreparationFixture(t)
	// Neither admission nor inference is being exercised here: the existing
	// canonical edited draft's domain review must not resolve a provider.
	f.h.workspaceBuild.ResolveModel = func(context.Context, string) (WorkspaceBuildModel, error) {
		t.Fatal("permission review called the model resolver")
		return WorkspaceBuildModel{}, nil
	}
	first := f.review(t)
	second := f.review(t)
	if first != second {
		t.Fatal("unchanged review is not stable")
	}
	doc, err := f.builds.Read(context.Background(), "local")
	if err != nil || doc.Session(f.build.ID).Preparation != nil || doc.Session(f.build.ID).Version != 1 {
		t.Fatalf("review changed the draft or accepted an operation: %+v, %v", doc, err)
	}
	if ids, err := f.workspaces.List(); err != nil || len(ids) != 0 {
		t.Fatalf("review created resources: %v, %v", ids, err)
	}
	if _, found := f.agents.GetAgent("Reviewed Curator"); found {
		t.Fatal("review persisted a draft agent")
	}
	if _, err := os.Stat(filepath.Join(f.root, "Filed")); !os.IsNotExist(err) {
		t.Fatal("review created Filed")
	}
}

func TestWorkspaceBuildPreparation_AssignedProfileKeepsItsEffectiveSettingsAndOwnership(t *testing.T) {
	f := newBuildPreparationFixture(t)
	if err := f.agents.CreateAgent("Saved Curator", &agentstore.CreateAgentConfig{Model: "saved-model", LLMProvider: "ollama", SystemPrompt: "Saved prompt", Role: types.RoleSpecialist}); err != nil {
		t.Fatal(err)
	}
	staffing, err := json.Marshal([]roleStaffingInput{{RoleID: "file-curator", Mode: roleStaffingModeAssign, Name: "Saved Curator"}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.builds.Mutate(context.Background(), "local", func(doc *personalassistant.WorkspaceBuildDocument) error {
		doc.Session(f.build.ID).Draft.RoleStaffing = staffing
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	preview := f.call("janitor-review", buildPreparationRequest{Version: 1})
	if preview.Code != http.StatusOK {
		t.Fatalf("assign preview: %s", preview.Body.String())
	}
	var body struct {
		Review struct {
			Revision string                   `json:"review_revision"`
			Team     []buildPreparationMember `json:"team"`
		} `json:"review"`
	}
	if err := json.Unmarshal(preview.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Review.Team) != 1 || body.Review.Team[0].Name != "Saved Curator" || body.Review.Team[0].Model != "saved-model" {
		t.Fatalf("assign review changed saved configuration: %+v", body)
	}
	result := f.call("janitor-prepare", buildPreparationRequest{Version: 1, ReviewRevision: body.Review.Revision})
	if result.Code != http.StatusOK {
		t.Fatalf("assign preparation: %s", result.Body.String())
	}
	profile, _ := f.agents.GetAgent("Saved Curator")
	if profile.AssistantSetup != nil || profile.Settings.SystemPrompt != "Saved prompt" {
		t.Fatal("assigned profile was overwritten/claimed")
	}
	if _, found := f.agents.GetAgent("Reviewed Curator"); found {
		t.Fatal("default draft team was created")
	}
}

func TestWorkspaceBuildPreparation_StaleReviewAndExpiredSelectionWriteNothing(t *testing.T) {
	for _, changed := range []string{"draft", "team", "folder", "selection", "mode", "owner_unavailable"} {
		t.Run(changed, func(t *testing.T) {
			f := newBuildPreparationFixture(t)
			request := f.review(t)
			switch changed {
			case "draft":
				_, _ = f.builds.Mutate(context.Background(), "local", func(doc *personalassistant.WorkspaceBuildDocument) error {
					doc.Session(f.build.ID).Draft.Name = "Another name"
					doc.Session(f.build.ID).Touch(time.Now())
					return nil
				})
			case "team":
				_, _ = f.builds.Mutate(context.Background(), "local", func(doc *personalassistant.WorkspaceBuildDocument) error {
					doc.Session(f.build.ID).Draft.RoleStaffing = bytes.ReplaceAll(doc.Session(f.build.ID).Draft.RoleStaffing, []byte("reviewed-model"), []byte("changed-model"))
					return nil
				})
			case "folder":
				f.folders.root = t.TempDir()
			case "selection":
				f.folders.rootErr = personalassistant.ErrFolderSelection
			case "mode":
				request.Monitoring = true
			case "owner_unavailable":
				f.h.workspaceBuild.CurrentUserID = func(context.Context) (string, error) { return "", errors.New("identity unavailable") }
			}
			response := f.call("janitor-prepare", request)
			if response.Code < 400 {
				t.Fatalf("stale preparation accepted: %s", response.Body.String())
			}
			if ids, _ := f.workspaces.List(); len(ids) != 0 {
				t.Fatalf("rejection created workspaces: %v", ids)
			}
			if _, found := f.agents.GetAgent("Reviewed Curator"); found {
				t.Fatal("rejection created an agent")
			}
			if _, err := os.Stat(filepath.Join(f.root, "Filed")); !os.IsNotExist(err) {
				t.Fatal("rejection created Filed")
			}
		})
	}
}

func TestWorkspaceBuildPreparation_ChangedPermissionTermsRequireAnotherReview(t *testing.T) {
	f := newBuildPreparationFixture(t)
	request := f.review(t)
	tpl, err := f.h.resolveProjectTemplate("file-janitor", "")
	if err != nil {
		t.Fatal(err)
	}
	tpl.AutomationRecipes = append([]workspace.AutomationRecipe(nil), tpl.AutomationRecipes...)
	if len(tpl.AutomationRecipes) == 0 || tpl.AutomationRecipes[0].Watch == nil {
		t.Fatal("fixture has no watch terms")
	}
	watch := *tpl.AutomationRecipes[0].Watch
	watch.DebounceSeconds = 777
	tpl.AutomationRecipes[0].Watch = &watch
	f.h.SetProjectTemplateResolver(func(string, string) (projecttemplates.Template, error) { return tpl, nil })
	changed := f.call("janitor-review", buildPreparationRequest{Version: request.Version})
	if changed.Code != http.StatusOK || !strings.Contains(changed.Body.String(), `"debounce_seconds":777`) {
		t.Fatalf("new permission terms not shown: %d %s", changed.Code, changed.Body.String())
	}
	refused := f.call("janitor-prepare", request)
	if refused.Code != http.StatusConflict || !strings.Contains(refused.Body.String(), "review_changed") {
		t.Fatalf("old permission terms accepted: %d %s", refused.Code, refused.Body.String())
	}
	if ids, _ := f.workspaces.List(); len(ids) != 0 {
		t.Fatalf("created workspaces: %v", ids)
	}
	if _, found := f.agents.GetAgent("Reviewed Curator"); found {
		t.Fatal("created an agent")
	}
	if _, err := os.Stat(filepath.Join(f.root, "Filed")); !os.IsNotExist(err) {
		t.Fatal("created Filed")
	}
}

func TestWorkspaceBuildPreparation_ConcurrentTabsShareTheAcceptedIdentity(t *testing.T) {
	f := newBuildPreparationFixture(t)
	request := f.review(t)
	responses := make([]*httptest.ResponseRecorder, 4)
	var wg sync.WaitGroup
	for i := range responses {
		wg.Add(1)
		go func() { defer wg.Done(); responses[i] = f.call("janitor-prepare", request) }()
	}
	wg.Wait()
	for _, response := range responses {
		if response.Code != http.StatusOK {
			t.Fatalf("concurrent: %d %s", response.Code, response.Body.String())
		}
	}
	ids, err := f.workspaces.List()
	if err != nil || len(ids) != 1 {
		t.Fatalf("workspace count = %v, %v", ids, err)
	}
	batches, err := f.janitor.ListBatches(ids[0])
	if err != nil || len(batches) != 1 {
		t.Fatalf("batch count = %+v, %v", batches, err)
	}
}

type failBuildCreationStore struct {
	session.HybridStore
	calls int
}

func (s *failBuildCreationStore) CreateWorkspace(context.Context, *session.Workspace) error {
	s.calls++
	return errors.New("injected create failure")
}

func TestWorkspaceBuildPreparation_UncertainCreateNeverAllocatesAnotherWorkspace(t *testing.T) {
	f := newBuildPreparationFixture(t)
	request := f.review(t)
	store := &failBuildCreationStore{HybridStore: f.h.store}
	f.h.store = store
	first := f.call("janitor-prepare", request)
	if first.Code < 400 {
		t.Fatal("create failure claimed success")
	}
	doc, _ := f.builds.Read(context.Background(), "local")
	claim := doc.Session(f.build.ID).Preparation
	if claim == nil || doc.Open().Status != personalassistant.WorkspaceBuildPreparing {
		t.Fatal("accepted identity was lost")
	}
	for range 2 {
		response := f.call("janitor-prepare", request)
		if response.Code < 400 || !strings.Contains(response.Body.String(), "creation_unconfirmed") {
			t.Fatalf("uncertain create = %d %s", response.Code, response.Body.String())
		}
	}
	if store.calls != 1 {
		t.Fatal("uncertain create was attempted again")
	}
	payload, err := buildPreparationCreatePayload(f.build)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/workspaces", bytes.NewReader(payload))
	w := httptest.NewRecorder()
	f.h.HandleWorkspaces(w, r)
	if w.Code != http.StatusConflict || store.calls != 1 {
		t.Fatal("ordinary create bypassed the accepted claim")
	}
}

func TestWorkspaceBuildPreparation_AcceptedResultReadsAreObservational(t *testing.T) {
	f := newBuildPreparationFixture(t)
	request := f.review(t)
	if response := f.call("janitor-prepare", request); response.Code != http.StatusOK {
		t.Fatalf("prepare: %s", response.Body.String())
	}
	doc, _ := f.builds.Read(context.Background(), "local")
	build := doc.Session(f.build.ID)
	id := build.Preparation.WorkspaceID
	settings, err := filejanitor.NewStore(f.h.workspaceStore).LoadSettings(id)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := json.Marshal(settings)
	var operation string
	for range 3 {
		response := f.call("janitor-review", buildPreparationRequest{Version: request.Version})
		var body struct {
			Review struct {
				Outcome WorkspaceBuildPreparationObservation `json:"outcome"`
			} `json:"review"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		outcome := body.Review.Outcome
		if response.Code != http.StatusOK || outcome.State != "prepared" || outcome.WorkspaceID != id || outcome.FolderSlug == "" || outcome.Name != f.build.Draft.Name ||
			len(outcome.Members) != 1 || outcome.Members[0] != "Reviewed Curator" || outcome.Preparation == nil || outcome.Preparation.Result == nil {
			t.Fatalf("unverified result: %d %s", response.Code, response.Body.String())
		}
		terms, err := digestJSON(outcome.Terms)
		if err != nil || outcome.Terms == nil || terms != build.Preparation.TermsRevision || outcome.Goal != f.build.Draft.Mission || outcome.FolderPath != f.root {
			t.Fatalf("observed choices differ from the verified workspace/scope: %+v", outcome)
		}
		if operation == "" {
			operation = outcome.Preparation.Result.OperationID
		}
		if operation == "" || outcome.Preparation.Result.OperationID != operation || outcome.Preparation.Result.EligibleCount != 1 {
			t.Fatalf("changed first result: %+v", outcome)
		}
	}
	afterSettings, err := filejanitor.NewStore(f.h.workspaceStore).LoadSettings(id)
	if err != nil {
		t.Fatal(err)
	}
	after, _ := json.Marshal(afterSettings)
	if string(before) != string(after) {
		t.Fatal("status reads changed grant/monitoring/preparation settings")
	}
	batches, err := f.janitor.ListBatches(id)
	if err != nil || len(batches) != 1 {
		t.Fatalf("status reads scanned: %v %v", batches, err)
	}
}

// An accepted pre-station inbox used the same template creator and saved
// scan receipt as an ordinary reviewed template. The source discriminator
// alone must never reinterpret that receipt as a new hire or rescan on read.
func TestInboxStation_ObserveHistoricalInboxKeepsTheAcceptedScan(t *testing.T) {
	f := newBuildPreparationFixture(t)
	req := f.review(t)
	response := f.call("janitor-prepare", req)
	if response.Code != http.StatusOK {
		t.Fatal(response.Body.String())
	}
	doc, err := f.builds.Read(t.Context(), "local")
	if err != nil {
		t.Fatal(err)
	}
	historic := *doc.Session(f.build.ID)
	historic.PlacementSource = &personalassistant.InboxPlacementSource{OfferID: uuid.NewString()}
	if historic.Preparation.InboxHireOnly {
		t.Fatal("legacy fixture unexpectedly used hire-only terms")
	}
	first := f.h.ObserveWorkspaceBuildPreparation("local", historic)
	if first.State != "prepared" || first.Preparation == nil || first.Preparation.Result == nil || first.Preparation.Result.EligibleCount != 1 {
		t.Fatalf("historical scan missing: %+v", first)
	}
	if err := os.WriteFile(filepath.Join(f.root, "later.txt"), []byte("must not be scanned"), 0600); err != nil {
		t.Fatal(err)
	}
	again := f.h.ObserveWorkspaceBuildPreparation("local", historic)
	if again.State != "prepared" || again.Preparation.Result.OperationID != first.Preparation.Result.OperationID || again.Preparation.Result.BatchID != first.Preparation.Result.BatchID || again.Preparation.Result.EligibleCount != 1 {
		t.Fatalf("history changed: %+v", again)
	}
	if bs, err := f.janitor.ListBatches(historic.Preparation.WorkspaceID); err != nil || len(bs) != 1 {
		t.Fatalf("history created another batch: %v %v", bs, err)
	}
}

func TestWorkspaceBuildPreparation_LaterRevocationOrLifecycleChangeStopsReplay(t *testing.T) {
	for _, change := range []string{"revoke", "pause", "remove", "reinstall", "owner", "archive", "team"} {
		t.Run(change, func(t *testing.T) {
			f := newBuildPreparationFixture(t)
			request := f.review(t)
			first := f.call("janitor-prepare", request)
			if first.Code != http.StatusOK {
				t.Fatalf("prepare: %s", first.Body.String())
			}
			doc, _ := f.builds.Read(context.Background(), "local")
			id := doc.Session(f.build.ID).Preparation.WorkspaceID
			var err error
			switch change {
			case "revoke":
				_, err = f.janitor.RevokeAccess(nil, id)
			case "pause":
				_, err = f.janitor.SetPaused(id, true)
			case "owner":
				err = f.h.workspaceStore.Update(id, func(ws *workspace.Workspace) error { ws.OwnerUserID = "another-owner"; return nil })
			case "team":
				err = f.h.workspaceStore.Update(id, func(ws *workspace.Workspace) error {
					ws.AgentInstances[0].CustomInstructions = "Later edit"
					return nil
				})
			default:
				err = f.workspaces.Update(id, func(ws *workspace.Workspace) error {
					switch change {
					case "remove":
						ws.RemoveInstalledCapability(workspace.CapabilityFileJanitor)
					case "reinstall":
						install, _ := ws.GetInstalledCapability(workspace.CapabilityFileJanitor)
						install.InstalledAt = install.InstalledAt.Add(time.Second)
						ws.SetInstalledCapabilities([]workspace.InstalledCapability{install})
					case "archive":
						ws.Status = workspace.StatusTrashed
					}
					return nil
				})
			}
			if err != nil {
				t.Fatal(err)
			}
			// Simulate restart/loss of the ephemeral build-folder hold. A completed
			// accepted operation must not need or revive that earlier selection.
			f.folders.rootErr = personalassistant.ErrFolderSelection
			f.janitor = filejanitor.NewService(filejanitor.NewStore(f.h.workspaceStore), f.workspaces)
			f.h.workspaceBuild.FileJanitor = func() (*filejanitor.Service, filejanitor.PreparationAutomation) { return f.janitor, nil }
			observed := f.h.ObserveWorkspaceBuildPreparation("local", *doc.Session(f.build.ID))
			if observed.State != "reconciliation_required" || observed.Preparation != nil {
				t.Fatalf("status read trusted changed %s: %+v", change, observed)
			}
			replay := f.call("janitor-prepare", request)
			if replay.Code < 400 {
				t.Fatalf("replay undid %s: %s", change, replay.Body.String())
			}
			if ids, _ := f.workspaces.List(); len(ids) != 1 {
				t.Fatalf("retry recreated a workspace: %v", ids)
			}
			batches, err := f.janitor.ListBatches(id)
			if err != nil || len(batches) != 1 {
				t.Fatalf("retry scanned again: %+v, %v", batches, err)
			}
		})
	}
}

func TestRetiredAcceptedBuildReleasesSlotWithoutReplayingCreation(t *testing.T) {
	legacy := newBuildPreparationFixture(t)
	request := legacy.review(t)
	store := &failBuildCreationStore{HybridStore: legacy.h.store}
	legacy.h.store = store
	if response := legacy.call("janitor-prepare", request); response.Code < 400 {
		t.Fatal("expected interrupted creation")
	}
	old, _ := legacy.builds.Read(t.Context(), "local")
	claim := old.Open().Preparation
	if claim == nil {
		t.Fatal("no accepted identity")
	}
	current := newBuildFixture(t, true)
	current.store.doc = old
	fresh := current.start(t)
	archived := current.store.doc.Session(legacy.build.ID)
	if fresh.ID == legacy.build.ID || archived.Status != personalassistant.WorkspaceBuildAbandoned || archived.Preparation == nil || archived.Preparation.WorkspaceID != claim.WorkspaceID || archived.Draft.Mission != legacy.build.Draft.Mission {
		t.Fatal("lost the interrupted receipt, draft or build slot")
	}
	if code, _ := current.do(t, http.MethodPost, "/api/workspaces/build-sessions/"+legacy.build.ID+"/janitor-prepare", request); code != http.StatusGone || store.calls != 1 {
		t.Fatalf("replay: %d, calls %d", code, store.calls)
	}
}

func TestWorkspaceBuildPreparation_DeferRetainsUncertainIdentityWithoutRetryingCreation(t *testing.T) {
	f := newBuildPreparationFixture(t)
	request := f.review(t)
	store := &failBuildCreationStore{HybridStore: f.h.store}
	f.h.store = store
	if response := f.call("janitor-prepare", request); response.Code < 400 {
		t.Fatal("expected uncertain creation")
	}
	doc, _ := f.builds.Read(context.Background(), "local")
	claim := doc.Session(f.build.ID).Preparation
	for range 2 {
		response := f.call("janitor-defer", request)
		if response.Code != http.StatusOK {
			t.Fatalf("defer = %d %s", response.Code, response.Body.String())
		}
	}
	doc, _ = f.builds.Read(context.Background(), "local")
	if doc.Open() != nil || doc.Session(f.build.ID).Status != personalassistant.WorkspaceBuildAbandoned || doc.Session(f.build.ID).Preparation.WorkspaceID != claim.WorkspaceID {
		t.Fatal("defer dropped the accepted identity or left the build locked open")
	}
	response := f.call("janitor-prepare", request)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "preparation_deferred") || store.calls != 1 {
		t.Fatal("deferred confirmation retried creation")
	}
}

func TestWorkspaceBuildPreparation_DeferKeepsCreatedResourcesAndPreservesLaterChoices(t *testing.T) {
	for _, laterChange := range []bool{false, true} {
		t.Run(fmt.Sprint(laterChange), func(t *testing.T) {
			f := newBuildPreparationFixture(t)
			request := f.review(t)
			if response := f.call("janitor-prepare", request); response.Code != http.StatusOK {
				t.Fatalf("prepare: %s", response.Body.String())
			}
			doc, _ := f.builds.Read(context.Background(), "local")
			id := doc.Session(f.build.ID).Preparation.WorkspaceID
			if laterChange {
				if _, err := f.janitor.ApproveAutomation(id); err != nil {
					t.Fatal(err)
				}
			}
			response := f.call("janitor-defer", request)
			if response.Code != http.StatusOK {
				t.Fatalf("defer: %s", response.Body.String())
			}
			status, err := f.janitor.Status(id)
			if err != nil || !status.Settings.IsSetUp() || status.Settings.SetupPreparation != nil {
				t.Fatalf("defer lost setup: %+v, %v", status, err)
			}
			if laterChange && (status.Settings.Paused || status.Settings.AutomationApprovedAt.IsZero()) {
				t.Fatal("old defer undid a later monitoring decision")
			}
			batches, err := f.janitor.ListBatches(id)
			if err != nil || len(batches) != 1 {
				t.Fatal("defer lost result")
			}
			if _, found := f.agents.GetAgent("Reviewed Curator"); !found {
				t.Fatal("defer deleted a created profile")
			}
			if response := f.call("janitor-prepare", request); response.Code != http.StatusConflict {
				t.Fatal("deferred operation resumed")
			}
		})
	}
}

func TestWorkspaceBuildPreparation_SeedBoundaryRefusesLateEffectiveConfigurationDrift(t *testing.T) {
	f := newBuildPreparationFixture(t)
	tpl, err := f.h.resolveProjectTemplate("file-janitor", "")
	if err != nil {
		t.Fatal(err)
	}
	var choices []roleStaffingInput
	if err := json.Unmarshal(f.build.Draft.RoleStaffing, &choices); err != nil {
		t.Fatal(err)
	}
	staffing, err := normalizeRoleStaffing(choices)
	if err != nil {
		t.Fatal(err)
	}
	ctx := withAssistantSetupCreation(context.Background(), AssistantSetupCreationDescriptor{RunID: f.build.ID, OperationID: uuid.NewString(), ProfileConfigDigests: map[string]string{"Reviewed Curator": strings.Repeat("0", 64)}})
	seed, err := f.h.seedRoleStaffedAgents(ctx, &session.Workspace{ID: uuid.NewString()}, tpl, staffing)
	if err == nil || len(seed.OwnedNames) != 0 {
		t.Fatalf("late drift seeded profiles: %+v, %v", seed, err)
	}
	if _, found := f.agents.GetAgent("Reviewed Curator"); found {
		t.Fatal("late drift created an agent")
	}
	if err := f.agents.CreateAgent("Saved Curator", &agentstore.CreateAgentConfig{Model: "saved-model", LLMProvider: "ollama"}); err != nil {
		t.Fatal(err)
	}
	ctx = withAssistantSetupCreation(context.Background(), AssistantSetupCreationDescriptor{RunID: f.build.ID, OperationID: uuid.NewString(), AssignedProfileDigests: map[string]string{"Saved Curator": strings.Repeat("0", 64)}})
	if err := f.h.validateBuildPreparationSavedProfiles(ctx); err == nil {
		t.Fatal("late saved-profile drift reached workspace creation")
	}
}

func TestWorkspaceBuildPreparation_ModelPromptNamesTheHostReviewNotPermission(t *testing.T) {
	prompt := buildSystemPrompt(buildPromptInput{Session: &personalassistant.WorkspaceBuildSession{}})
	for _, required := range []string{"Ready to create", "Linking a folder", "never supplies consent"} {
		if !strings.Contains(prompt, required) {
			t.Fatalf("missing reviewed-create copy %q", required)
		}
	}
	if strings.Contains(prompt, "on the left") || strings.Contains(prompt, "Create & scan folder") || strings.Contains(prompt, "Filing") {
		t.Fatal("obsolete creation direction survived")
	}
}

func TestWorkspaceBuildPreparation_OrdinaryCreateStillGrantsNothing(t *testing.T) {
	f := newBuildPreparationFixture(t)
	payload, err := buildPreparationCreatePayload(f.build)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	f.h.HandleWorkspaces(w, httptest.NewRequest(http.MethodPost, "/api/workspaces", bytes.NewReader(payload)))
	// An attached-source build is created only through its reviewed
	// operation; the legacy request is refused before any effect.
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "creation_build_review_required") {
		t.Fatalf("ordinary create: %d %s", w.Code, w.Body.String())
	}
	workspaces, err := f.h.store.ListWorkspaces(context.Background())
	if err != nil || len(workspaces) != 0 {
		t.Fatalf("refused ordinary create left workspaces: %d, %v", len(workspaces), err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "Filed")); !os.IsNotExist(err) {
		t.Fatal("ordinary create granted File Janitor permission")
	}
	doc, _ := f.builds.Read(context.Background(), "local")
	if doc.Session(f.build.ID).Preparation != nil {
		t.Fatal("ordinary create manufactured consent")
	}
}
