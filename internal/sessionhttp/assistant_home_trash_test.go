package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// TestReviewedHomeRemovalIsUndoneByRestore covers the round trip the delete
// dialog relies on: a reviewed Home removal moves the Home to the system Trash
// (folder and row), and POST /api/workspaces/{id}/restore brings it back as a
// Home again, empty, with the retained project still standalone. Rooted under
// $HOME so the trash move stays on one volume, like the group trash tests.
func TestReviewedHomeRemovalIsUndoneByRestore(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skipf("path-based trash round trip not supported on %s", runtime.GOOS)
	}

	t.Setenv("HOME", t.TempDir())
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatalf("home dir: %v", err)
	}
	baseDir, err := os.MkdirTemp(home, ".ws-home-trash-test-*")
	if err != nil {
		t.Fatalf("mkdir temp: %v", err)
	}
	defer func() { _ = os.RemoveAll(baseDir) }()

	fs, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	handler.SetWorkspaceStore(fs)
	store := agentworkspace.NewSyncStore(session.NewWorkspaceStoreAdapter(handler.store), fs)
	handler.SetWorkspaceTaskStore(store)

	declaration := &agentworkspace.AssistantProgramDeclaration{
		SchemaVersion: agentworkspace.AssistantProgramSchemaVersion,
		ID:            "trash-guide", StationName: "Trash Home", DefaultPrimaryName: "Guide", HireTitle: "Staff guide",
		Roles: []agentworkspace.AssistantProgramRoleSpec{
			{ID: "guide", Label: "Guide", Scope: agentworkspace.AssistantRoleScopeHome, Required: true, Primary: true, Role: "orchestrator", SystemPrompt: "Coordinate."},
			{ID: "lead", Label: "Lead", Scope: agentworkspace.AssistantRoleScopeProject, Required: true, Primary: true, Role: "orchestrator", SystemPrompt: "Lead."},
		},
		Stages:     []agentworkspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
		Reflection: agentworkspace.AssistantReflectionConfig{MinimumProjects: 3, CadenceHours: 24, MaxProjects: 8, MaxEventsPerProject: 8, MaxCandidates: 4, MaxEvidence: 4, Rubric: "Find stable preferences."},
	}
	project := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Trash Project"})
	project.OwnerUserID = "local"
	project.SetTemplateProvenance(&agentworkspace.TemplateProvenance{
		TemplateID:       "plugin:test:project",
		PluginOwner:      &agentworkspace.PluginTemplateOwner{PluginID: "test", PluginVersion: "1.0.0", BlueprintID: "project", BlueprintVersion: 1},
		AssistantProgram: declaration,
	})
	if err := store.Save(project); err != nil {
		t.Fatal(err)
	}
	programs := agentworkspace.NewAssistantProgramStore(store)
	station, _, err := programs.EnsureProjectStation(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	station, _ = store.Get(station.ID)
	key := station.GetAssistantProgramState().Key
	originalPath, err := fs.GetFolderPath(station.ID)
	if err != nil {
		t.Fatalf("Home folder path: %v", err)
	}

	// A folder fed into a Home is nested without being a linked project.
	anchor := t.TempDir()
	marker := filepath.Join(anchor, "song.rpp")
	if err := os.WriteFile(marker, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	child := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Nested folder"})
	child.Kind, child.FolderSlug, child.OwnerUserID = "group", "nested-folder", "local"
	if err := child.AddDirectoryReference(agentworkspace.DirectoryReference{ID: "anchor", Name: "Songs", Path: anchor}); err != nil {
		t.Fatal(err)
	}
	if err := store.Save(child); err != nil {
		t.Fatal(err)
	}
	if _, err := store.MoveWorkspaceFolder(child.ID, station.ID); err != nil {
		t.Fatal(err)
	}
	addChild := func(name string) *agentworkspace.Workspace {
		t.Helper()
		w := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: name})
		w.OwnerUserID = "local"
		if err := store.Save(w); err != nil {
			t.Fatal(err)
		}
		if _, err := store.MoveWorkspaceFolder(w.ID, child.ID); err != nil {
			t.Fatal(err)
		}
		return w
	}
	previous := addChild("Already trashed")
	if err := store.Trash(previous.ID); err != nil {
		t.Fatal(err)
	}
	stale, err := programs.ReviewHomeRemoval(station.ID, station.GetAssistantProgramState().StateRevision)
	if err != nil {
		t.Fatal(err)
	}
	grandchild := addChild("Nested member")
	if _, err := programs.CommitHomeRemoval(station.ID, stale.Token); err != agentworkspace.ErrAssistantTopologyConflict {
		t.Fatalf("changed subtree accepted: %v", err)
	}

	// Review and commit exactly as the delete dialog does.
	reviewRecorder := httptest.NewRecorder()
	handler.ReviewAssistantHomeRemoval(reviewRecorder, assistantProgramRequest(http.MethodPost, "/remove-home/review", station.ID,
		`{"state_revision":`+strconv.FormatInt(station.GetAssistantProgramState().StateRevision, 10)+`}`))
	if reviewRecorder.Code != http.StatusOK {
		t.Fatalf("Home removal review = %d: %s", reviewRecorder.Code, reviewRecorder.Body.String())
	}
	var review agentworkspace.AssistantHomeRemovalReview
	if err := json.Unmarshal(reviewRecorder.Body.Bytes(), &review); err != nil || review.Token == "" {
		t.Fatalf("Home removal review body = %#v, %v", review, err)
	}
	if review.NestedCount != 2 || !strings.Contains(strings.Join(review.Impact, " "), child.Name) {
		t.Fatalf("missing nested impact: %+v", review)
	}
	commitRecorder := httptest.NewRecorder()
	handler.CommitAssistantHomeRemoval(commitRecorder, assistantProgramRequest(http.MethodPost, "/remove-home/commit", station.ID, `{"token":"`+review.Token+`"}`))
	if commitRecorder.Code != http.StatusOK {
		t.Fatalf("Home removal commit = %d: %s", commitRecorder.Code, commitRecorder.Body.String())
	}
	var receipt agentworkspace.AssistantHomeRemovalReceipt
	if err := json.Unmarshal(commitRecorder.Body.Bytes(), &receipt); err != nil || !receipt.Trashed || receipt.RetainedProjects != 1 {
		t.Fatalf("Home removal receipt = %#v, %v", receipt, err)
	}

	ctx := context.Background()
	row, err := handler.store.GetWorkspace(ctx, station.ID)
	if err != nil {
		t.Fatalf("Home row should survive trashing, got err=%v", err)
	}
	if row.Status != session.WorkspaceStatusTrashed {
		t.Fatalf("Home status = %q, want trashed", row.Status)
	}
	if _, trashedPath := workspaceTrashPaths(row); trashedPath != "" {
		defer func() { _ = os.RemoveAll(trashedPath) }()
	} else {
		t.Fatal("trashed Home carries no trash path")
	}
	if _, err := os.Stat(originalPath); !os.IsNotExist(err) {
		t.Fatalf("Home folder should have moved to the Trash, stat err=%v", err)
	}
	if _, err := programs.FindStation(key); err == nil {
		t.Fatal("a trashed Home must not answer as the program's station")
	}
	retained, err := store.Get(project.ID)
	if err != nil || retained.GetAssistantProjectLink() != nil || retained.ParentID != "" {
		t.Fatalf("retained project = %#v, %v", retained, err)
	}

	for _, id := range []string{child.ID, grandchild.ID} {
		w, err := handler.store.GetWorkspace(ctx, id)
		if err != nil || w.Status != session.WorkspaceStatusTrashed {
			t.Fatalf("nested row after Trash: %v, %v", w, err)
		}
	}
	if _, err := store.ResolveSlug(child.FolderSlug); err == nil {
		t.Fatal("nested slug still opens after Home removal")
	}
	checkListings := func(want bool) {
		t.Helper()
		for _, path := range []string{"/api/workspaces", "/api/workspaces?tree=true"} {
			rr := httptest.NewRecorder()
			handler.HandleWorkspaces(rr, httptest.NewRequest(http.MethodGet, path, nil))
			if rr.Code != http.StatusOK || strings.Contains(rr.Body.String(), `"id":"`+child.ID+`"`) != want {
				t.Fatalf("%s: status %d, want nested workspace visible=%t", path, rr.Code, want)
			}
		}
	}
	checkListings(false)

	// Undo: the generic restore endpoint the dialog's Undo already calls.
	restoreRecorder := httptest.NewRecorder()
	handler.HandleWorkspaces(restoreRecorder, httptest.NewRequest(http.MethodPost, "/api/workspaces/"+station.ID+"/restore", nil))
	if restoreRecorder.Code != http.StatusOK {
		t.Fatalf("restore = %d: %s", restoreRecorder.Code, restoreRecorder.Body.String())
	}
	var restoreResponse map[string]any
	if err := json.Unmarshal(restoreRecorder.Body.Bytes(), &restoreResponse); err != nil {
		t.Fatalf("decode restore response: %v", err)
	}
	if restored, _ := restoreResponse["home_restored"].(bool); !restored {
		t.Fatalf("restore should report the Home came back as a Home: %v", restoreResponse)
	}
	if _, err := os.Stat(originalPath); err != nil {
		t.Fatalf("Home folder should be back at %s: %v", originalPath, err)
	}
	restoredHome, err := programs.FindStation(key)
	if err != nil || restoredHome == nil || restoredHome.ID != station.ID {
		t.Fatalf("restored Home lookup = %#v, %v", restoredHome, err)
	}
	if restoredHome.Status != agentworkspace.StatusActive {
		t.Fatalf("restored Home status = %q, want active", restoredHome.Status)
	}
	state := restoredHome.GetAssistantProgramState()
	if state == nil || len(state.LinkedProjectIDs) != 0 || state.Declaration == nil || state.Declaration.ID != declaration.ID {
		t.Fatalf("restored Home state = %#v", state)
	}
	if _, stashed := restoredHome.GetSharedData(agentworkspace.RemovedAssistantProgramStateKey); stashed {
		t.Fatal("restore left the program-state stash behind")
	}
	if _, trashMeta := restoredHome.GetSharedData(agentworkspace.TrashSharedDataKey); trashMeta {
		t.Fatal("restore left the trash metadata behind")
	}
	checkListings(true)
	if reopened, err := store.ResolveSlug(child.FolderSlug); err != nil || reopened.ID != child.ID || reopened.ParentID != station.ID {
		t.Fatalf("nested workspace not restored: %v %v", reopened, err)
	}
	if w, err := store.Get(grandchild.ID); err != nil || w.Status != agentworkspace.StatusActive || w.ParentID != child.ID {
		t.Fatalf("nested member not restored: %v %v", w, err)
	}
	if w, err := store.Get(previous.ID); err != nil || w.Status != agentworkspace.StatusTrashed {
		t.Fatal("Undo revived a separately trashed workspace")
	}
	if b, err := os.ReadFile(marker); err != nil || string(b) != "untouched" {
		t.Fatal("external song changed")
	}

	// The retained project is still standalone; Undo does not re-link it.
	retained, err = store.Get(project.ID)
	if err != nil || retained.GetAssistantProjectLink() != nil || retained.ParentID != "" {
		t.Fatalf("retained project after restore = %#v, %v", retained, err)
	}
}
