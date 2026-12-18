package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

func TestRetiredFilingPartialAndCompleteMirrorsStayRevoked(t *testing.T) {
	for _, shape := range []string{"partial", "save before reconcile", "complete", "database only"} {
		t.Run(shape, func(t *testing.T) {
			ctx := t.Context()
			h, cleanup := createTestHandler(t)
			defer cleanup()
			disk, err := agentworkspace.NewFileStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = disk.Close() }()
			h.SetWorkspaceStore(disk)
			old := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Old"})
			removed, shared := t.TempDir(), t.TempDir()
			old.DirectoryReferences = []agentworkspace.DirectoryReference{{ID: "old", Path: removed}, {ID: "shared", Path: shared}}
			old.MCPBindings = []agentworkspace.MCPBinding{{ID: "grant", ServerName: "filesystem", Enabled: true}, {ID: "other", ServerName: "other", Enabled: true}}
			old.InstalledCapabilities = []agentworkspace.InstalledCapability{{ID: "file-janitor", Version: 1, OwnedResources: []agentworkspace.CapabilityResource{{Kind: agentworkspace.ResourceMCPBinding, ID: "grant"}, {Kind: agentworkspace.ResourceDirectoryReference, ID: "old"}}}, {ID: agentworkspace.CapabilitySampleLibrary, Version: 1}}
			old.Toolboxes = []agentworkspace.ToolboxDefinition{{ID: "box", Name: "Test", Version: 1, MCPBindings: []agentworkspace.ToolboxMCPRef{{BindingID: "grant", Required: true}, {BindingID: "other"}}}}
			row := session.ConvertAgentWorkspace(old)
			if shape == "partial" || shape == "save before reconcile" {
				row.InstalledCapabilitiesJSON = nil
			}
			if err := h.store.CreateWorkspace(ctx, row); err != nil {
				t.Fatal(err)
			}
			if shape != "database only" {
				if err := disk.Save(old); err != nil {
					t.Fatal(err)
				}
				if err := disk.Reload(); err != nil {
					t.Fatal(err)
				}
			}
			store := agentworkspace.NewSyncStore(session.NewWorkspaceStoreAdapter(h.store), disk)
			check := func(ws *agentworkspace.Workspace, err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
				if len(ws.MCPBindings) != 1 || ws.MCPBindings[0].ID != "other" || len(ws.DirectoryReferences) != 1 || ws.DirectoryReferences[0].ID != "shared" || !ws.HasInstalledCapability(agentworkspace.CapabilitySampleLibrary) || len(ws.Toolboxes) != 1 || len(ws.Toolboxes[0].MCPBindings) != 1 || ws.Toolboxes[0].MCPBindings[0].BindingID != "other" {
					t.Fatalf("incorrect retirement: %+v %+v %+v %+v", ws.MCPBindings, ws.DirectoryReferences, ws.Toolboxes, ws.InstalledCapabilities)
				}
			}
			check(store.Get(old.ID)) // before any save
			scheduled, err := store.ListActiveForScheduling()
			if err != nil || len(scheduled) != 1 {
				t.Fatalf("scheduler: %d, %v", len(scheduled), err)
			}
			check(scheduled[0], nil)
			if shape == "save before reconcile" {
				partial, err := session.NewWorkspaceStoreAdapter(h.store).Get(old.ID)
				if err != nil {
					t.Fatal(err)
				}
				partial.Description = "ordinary edit on a partial row"
				if err := store.Save(partial); err != nil {
					t.Fatal(err)
				}
				check(disk.Get(old.ID))
				check(session.NewWorkspaceStoreAdapter(h.store).Get(old.ID))
			}
			for range 2 {
				if shape != "database only" {
					if err := h.ReconcileWorkspacesFromDisk(ctx); err != nil {
						t.Fatal(err)
					}
				}
				got, err := h.store.GetWorkspace(ctx, old.ID)
				if err != nil {
					t.Fatal(err)
				}
				h.hydrateWorkspaceMetadataInto(got)
				if !bytes.Contains(got.DirectoryReferencesJSON, []byte(shared)) || bytes.Contains(got.DirectoryReferencesJSON, []byte(removed)) {
					t.Fatalf("detail: %s", got.DirectoryReferencesJSON)
				}
				for path, want := range map[string]bool{removed: false, shared: true} {
					normalized, err := normalizeImportPath(path)
					if err != nil {
						t.Fatal(err)
					}
					dup, err := h.findDuplicateImportedWorkspace(ctx, normalized)
					if err != nil || dup.Found != want {
						t.Fatalf("wrong duplicate refusal %v %v", dup, err)
					}
				}
				if shape == "database only" {
					continue
				}
				if err := store.Update(old.ID, func(ws *agentworkspace.Workspace) error { ws.Description = "unrelated"; return nil }); err != nil {
					t.Fatal(err)
				}
				if err := disk.Reload(); err != nil {
					t.Fatal(err)
				}
				check(disk.Get(old.ID))
				check(store.Get(old.ID))
			}
		})
	}
}

func TestReconcileWorkspacesFromDiskBackfillsOneGlobalSlugNamespace(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	fileStore, err := agentworkspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	disk := agentworkspace.NewWorkspace(agentworkspace.CreateWorkspaceParams{Name: "Reports"})
	if err := fileStore.Save(disk); err != nil {
		t.Fatalf("save disk workspace: %v", err)
	}
	now := time.Now()
	if err := handler.store.CreateWorkspace(context.Background(), &session.Workspace{
		ID:         disk.ID,
		Name:       disk.Name,
		Status:     session.WorkspaceStatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		FolderSlug: "",
	}); err != nil {
		t.Fatalf("seed disk mirror: %v", err)
	}
	if err := handler.store.CreateWorkspace(context.Background(), &session.Workspace{
		ID:         "db-only-reports",
		Name:       "Reports",
		Status:     session.WorkspaceStatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		FolderSlug: "",
	}); err != nil {
		t.Fatalf("seed DB-only workspace: %v", err)
	}

	if err := handler.ReconcileWorkspacesFromDisk(context.Background()); err != nil {
		t.Fatalf("ReconcileWorkspacesFromDisk: %v", err)
	}
	diskRow, err := handler.store.GetWorkspace(context.Background(), disk.ID)
	if err != nil {
		t.Fatalf("load disk row: %v", err)
	}
	if diskRow.FolderSlug != "reports" {
		t.Fatalf("disk row slug = %q, want reports", diskRow.FolderSlug)
	}
	dbOnly, err := handler.store.GetWorkspace(context.Background(), "db-only-reports")
	if err != nil {
		t.Fatalf("load DB-only row: %v", err)
	}
	if dbOnly.FolderSlug != "reports-2" {
		t.Fatalf("DB-only row slug = %q, want reports-2", dbOnly.FolderSlug)
	}
}

func TestReconcileWorkspaceSlugsWithoutDiskBackfillsDuringUnconfirmedStartup(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()
	now := time.Now()
	for _, ws := range []*session.Workspace{
		{ID: "a", Name: "Plans", Status: session.WorkspaceStatusActive, CreatedAt: now, UpdatedAt: now},
		{ID: "b", Name: "Plans", Status: session.WorkspaceStatusActive, CreatedAt: now, UpdatedAt: now},
	} {
		if err := handler.store.CreateWorkspace(context.Background(), ws); err != nil {
			t.Fatalf("seed %s: %v", ws.ID, err)
		}
	}
	if err := handler.ReconcileWorkspaceSlugsWithoutDisk(context.Background()); err != nil {
		t.Fatalf("ReconcileWorkspaceSlugsWithoutDisk: %v", err)
	}
	first, _ := handler.store.GetWorkspace(context.Background(), "a")
	second, _ := handler.store.GetWorkspace(context.Background(), "b")
	if first.FolderSlug != "plans" || second.FolderSlug != "plans-2" {
		t.Fatalf("DB-only slugs = %q, %q; want plans, plans-2", first.FolderSlug, second.FolderSlug)
	}
}

func TestHandleWorkspaceSyncStatusAndLocateMissingWorkspaceFolder(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	baseDir := t.TempDir()
	fileStore, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	workspaceID := createTestWorkspace(t, handler, "Sync Recover")

	originalPath, err := fileStore.GetFolderPath(workspaceID)
	if err != nil {
		t.Fatalf("GetFolderPath: %v", err)
	}

	relocatedRoot := t.TempDir()
	relocatedPath := filepath.Join(relocatedRoot, filepath.Base(originalPath))
	if err := os.Rename(originalPath, relocatedPath); err != nil {
		t.Fatalf("Rename workspace folder: %v", err)
	}
	expectedRelocatedPath, err := normalizeImportPath(relocatedPath)
	if err != nil {
		t.Fatalf("normalize relocated path: %v", err)
	}

	statusReq := httptest.NewRequest(http.MethodGet, "/api/workspaces/sync-status", nil)
	statusW := httptest.NewRecorder()
	handler.HandleWorkspaces(statusW, statusReq)
	if statusW.Code != http.StatusOK {
		t.Fatalf("expected 200 for sync status, got %d: %s", statusW.Code, statusW.Body.String())
	}

	var status agentworkspace.SyncStatus
	if err := json.Unmarshal(statusW.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode sync status: %v", err)
	}
	if status.InSync {
		t.Fatalf("expected sync mismatch after moving workspace folder")
	}
	if len(status.Orphaned) != 1 {
		t.Fatalf("expected 1 missing workspace, got %#v", status.Orphaned)
	}
	if status.Orphaned[0].ID != workspaceID {
		t.Fatalf("expected missing workspace %q, got %#v", workspaceID, status.Orphaned[0])
	}
	if status.Orphaned[0].Path != originalPath {
		t.Fatalf("expected last known path %q, got %q", originalPath, status.Orphaned[0].Path)
	}

	payload, err := json.Marshal(map[string]any{
		"locate": []map[string]string{
			{
				"id":   workspaceID,
				"path": relocatedPath,
			},
		},
	})
	if err != nil {
		t.Fatalf("marshal sync request: %v", err)
	}

	syncReq := httptest.NewRequest(http.MethodPost, "/api/workspaces/sync", bytes.NewBuffer(payload))
	syncReq.Header.Set("Content-Type", "application/json")
	syncW := httptest.NewRecorder()
	handler.HandleWorkspaces(syncW, syncReq)
	if syncW.Code != http.StatusOK {
		t.Fatalf("expected 200 for sync apply, got %d: %s", syncW.Code, syncW.Body.String())
	}

	var syncResp map[string]any
	if err := json.Unmarshal(syncW.Body.Bytes(), &syncResp); err != nil {
		t.Fatalf("decode sync response: %v", err)
	}
	if got := int(syncResp["located"].(float64)); got != 1 {
		t.Fatalf("expected located=1, got %d", got)
	}

	updatedPath, err := fileStore.GetFolderPath(workspaceID)
	if err != nil {
		t.Fatalf("GetFolderPath after locate: %v", err)
	}
	normalizedUpdatedPath, err := normalizeImportPath(updatedPath)
	if err != nil {
		t.Fatalf("normalize updated path: %v", err)
	}
	if normalizedUpdatedPath != expectedRelocatedPath {
		t.Fatalf("expected rebound path %q, got %q", expectedRelocatedPath, updatedPath)
	}

	workspace, err := handler.store.GetWorkspace(context.Background(), workspaceID)
	if err != nil {
		t.Fatalf("GetWorkspace: %v", err)
	}

	refs, err := decodeDirectoryReferences(workspace.DirectoryReferencesJSON)
	if err != nil {
		t.Fatalf("decode directory references: %v", err)
	}
	if len(refs) == 0 {
		t.Fatalf("expected directory references after locate")
	}
	foundRef := false
	for _, ref := range refs {
		if cleanWorkspaceSyncPath(ref.Path) == expectedRelocatedPath {
			foundRef = true
			break
		}
	}
	if !foundRef {
		t.Fatalf("expected a directory reference path %q, got %#v", expectedRelocatedPath, refs)
	}

	bindings, err := decodeWorkspaceMCPBindings(workspace.MCPBindingsJSON)
	if err != nil {
		t.Fatalf("decode mcp bindings: %v", err)
	}
	if len(bindings) == 0 {
		t.Fatalf("expected workspace-files binding after locate")
	}
	foundBinding := false
	for _, binding := range bindings {
		if workspaceBindingHasRoot(binding.Config, expectedRelocatedPath) {
			foundBinding = true
			break
		}
	}
	if !foundBinding {
		t.Fatalf("expected workspace-files binding roots to include %q, got %#v", expectedRelocatedPath, bindings)
	}
}

func TestUpdateManagedWorkspaceReferencesCompactsStaleImportedPath(t *testing.T) {
	localPath := filepath.Join(t.TempDir(), "instagram-posts")
	stalePath := filepath.Join("/Users", "johnj", "Ori Workspaces", "instagram-posts")

	refs, err := json.Marshal([]workspaceDirectoryReference{
		{
			ID:          "stale-ref",
			WorkspaceID: "workspace-instagram",
			Name:        "instagram-posts",
			Path:        stalePath,
			X:           400,
			Y:           300,
		},
		{
			ID:          "local-ref",
			WorkspaceID: "workspace-instagram",
			Name:        "",
			Path:        localPath,
			X:           400,
			Y:           300,
		},
	})
	if err != nil {
		t.Fatalf("marshal refs: %v", err)
	}

	bindings, err := json.Marshal([]agentworkspace.MCPBinding{
		{
			ID:         "binding",
			ServerName: "filesystem",
			Alias:      "workspace-files",
			Enabled:    true,
			Config: map[string]any{
				"roots": []string{stalePath},
			},
		},
	})
	if err != nil {
		t.Fatalf("marshal bindings: %v", err)
	}

	workspace := &session.Workspace{
		ID:                      "workspace-instagram",
		Name:                    "instagram-posts",
		DirectoryReferencesJSON: refs,
		MCPBindingsJSON:         bindings,
	}

	if err := updateManagedWorkspaceReferences(workspace, localPath, localPath); err != nil {
		t.Fatalf("updateManagedWorkspaceReferences: %v", err)
	}

	gotRefs, err := decodeDirectoryReferences(workspace.DirectoryReferencesJSON)
	if err != nil {
		t.Fatalf("decode refs: %v", err)
	}
	if len(gotRefs) != 1 {
		t.Fatalf("expected stale and duplicate refs to compact to one ref, got %#v", gotRefs)
	}
	if cleanWorkspaceSyncPath(gotRefs[0].Path) != cleanWorkspaceSyncPath(localPath) {
		t.Fatalf("expected local path %q, got %#v", localPath, gotRefs)
	}
	if gotRefs[0].Name != "instagram-posts" {
		t.Fatalf("expected reference name to be preserved, got %#v", gotRefs[0])
	}

	gotBindings, err := decodeWorkspaceMCPBindings(workspace.MCPBindingsJSON)
	if err != nil {
		t.Fatalf("decode bindings: %v", err)
	}
	if len(gotBindings) != 1 || !workspaceBindingHasRoot(gotBindings[0].Config, localPath) {
		t.Fatalf("expected workspace-files root %q, got %#v", localPath, gotBindings)
	}
	if workspaceBindingHasRoot(gotBindings[0].Config, stalePath) {
		t.Fatalf("expected stale path %q to be removed, got %#v", stalePath, gotBindings)
	}
}

func TestHandleWorkspaceSyncStatusSkipsImportedWorkspaceFolders(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	baseDir := t.TempDir()
	fileStore, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	importDir := filepath.Join(t.TempDir(), "import-target")
	if err := os.MkdirAll(importDir, 0755); err != nil {
		t.Fatalf("create import dir: %v", err)
	}

	payload, err := json.Marshal(map[string]any{
		"path": importDir,
	})
	if err != nil {
		t.Fatalf("marshal import payload: %v", err)
	}

	importReq := httptest.NewRequest(http.MethodPost, "/api/workspaces/import", bytes.NewBuffer(payload))
	importReq.Header.Set("Content-Type", "application/json")
	importW := httptest.NewRecorder()
	handler.HandleWorkspaces(importW, importReq)
	if importW.Code != http.StatusCreated {
		t.Fatalf("expected 201 for workspace import, got %d: %s", importW.Code, importW.Body.String())
	}

	statusReq := httptest.NewRequest(http.MethodGet, "/api/workspaces/sync-status", nil)
	statusW := httptest.NewRecorder()
	handler.HandleWorkspaces(statusW, statusReq)
	if statusW.Code != http.StatusOK {
		t.Fatalf("expected 200 for sync status, got %d: %s", statusW.Code, statusW.Body.String())
	}

	var status agentworkspace.SyncStatus
	if err := json.Unmarshal(statusW.Body.Bytes(), &status); err != nil {
		t.Fatalf("decode sync status: %v", err)
	}
	if len(status.Orphaned) != 0 {
		t.Fatalf("expected imported workspace to be skipped, got %#v", status.Orphaned)
	}
}

func TestHandleWorkspaceSyncImportPreservesDiskWorkspaceMetadata(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	baseDir := t.TempDir()
	fileStore, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	now := time.Now().UTC().Round(time.Second)
	folderPath := filepath.Join(baseDir, "disk-workspace")
	diskWorkspace := &agentworkspace.Workspace{
		ID:          "disk-ws-1",
		Name:        "Disk Workspace",
		Kind:        "workspace",
		Description: "Loaded from workspace.json",
		FolderSlug:  "disk-workspace",
		SharedData: map[string]any{
			"source": "disk",
		},
		DirectoryReferences: []agentworkspace.DirectoryReference{
			{
				ID:          "dir-1",
				WorkspaceID: "disk-ws-1",
				Name:        "disk-workspace",
				Path:        folderPath,
				CreatedAt:   now,
				UpdatedAt:   now,
			},
		},
		MCPBindings: []agentworkspace.MCPBinding{
			{
				ID:         "binding-1",
				ServerName: "filesystem",
				Alias:      "workspace-files",
				Enabled:    true,
				Config: map[string]any{
					"roots": []string{folderPath},
				},
				CreatedAt: now,
				UpdatedAt: now,
			},
		},
		Status:    agentworkspace.StatusActive,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := fileStore.Save(diskWorkspace); err != nil {
		t.Fatalf("Save disk workspace: %v", err)
	}

	payload, err := json.Marshal(map[string]any{
		"import": []string{"disk-ws-1"},
	})
	if err != nil {
		t.Fatalf("marshal sync request: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/workspaces/sync", bytes.NewBuffer(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.HandleWorkspaces(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for sync import, got %d: %s", w.Code, w.Body.String())
	}

	workspace, err := handler.store.GetWorkspace(context.Background(), "disk-ws-1")
	if err != nil {
		t.Fatalf("GetWorkspace: %v", err)
	}

	if workspace.SharedData == nil || workspace.SharedData["source"] != "disk" {
		t.Fatalf("expected shared_data from disk workspace, got %#v", workspace.SharedData)
	}

	refs, err := decodeDirectoryReferences(workspace.DirectoryReferencesJSON)
	if err != nil {
		t.Fatalf("decode directory references: %v", err)
	}
	if len(refs) != 1 || cleanWorkspaceSyncPath(refs[0].Path) != cleanWorkspaceSyncPath(folderPath) {
		t.Fatalf("expected imported directory reference %q, got %#v", folderPath, refs)
	}

	bindings, err := decodeWorkspaceMCPBindings(workspace.MCPBindingsJSON)
	if err != nil {
		t.Fatalf("decode mcp bindings: %v", err)
	}
	if len(bindings) != 1 || !workspaceBindingHasRoot(bindings[0].Config, folderPath) {
		t.Fatalf("expected imported workspace-files binding for %q, got %#v", folderPath, bindings)
	}
}

func TestListWorkspacesHydratesDirectoryReferencesFromDiskWorkspace(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	baseDir := t.TempDir()
	fileStore, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	now := time.Now().UTC().Round(time.Second)
	folderPath := filepath.Join(baseDir, "hydrated-workspace")
	diskWorkspace := &agentworkspace.Workspace{
		ID:          "hydrated-ws-1",
		Name:        "Hydrated Workspace",
		Kind:        "workspace",
		Description: "Hydrate list response",
		FolderSlug:  "hydrated-workspace",
		DirectoryReferences: []agentworkspace.DirectoryReference{
			{
				ID:          "dir-1",
				WorkspaceID: "hydrated-ws-1",
				Name:        "hydrated-workspace",
				Path:        folderPath,
				CreatedAt:   now,
				UpdatedAt:   now,
			},
		},
		Status:    agentworkspace.StatusActive,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := fileStore.Save(diskWorkspace); err != nil {
		t.Fatalf("Save disk workspace: %v", err)
	}

	if err := handler.store.CreateWorkspace(context.Background(), &session.Workspace{
		ID:          "hydrated-ws-1",
		Name:        "Hydrated Workspace",
		FolderSlug:  "hydrated-workspace",
		Description: "Hydrate list response",
	}); err != nil {
		t.Fatalf("CreateWorkspace: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/workspaces?tree=true", nil)
	w := httptest.NewRecorder()
	handler.HandleWorkspaces(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for workspace tree, got %d: %s", w.Code, w.Body.String())
	}

	var resp struct {
		Workspaces []struct {
			ID                  string `json:"id"`
			FolderSlug          string `json:"folder_slug"`
			DirectoryReferences []struct {
				Path string `json:"path"`
			} `json:"directory_references"`
		} `json:"workspaces"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode workspace tree: %v", err)
	}

	if len(resp.Workspaces) != 1 {
		t.Fatalf("expected 1 workspace, got %#v", resp.Workspaces)
	}
	if resp.Workspaces[0].FolderSlug != "hydrated-workspace" {
		t.Fatalf("expected hydrated folder_slug, got %#v", resp.Workspaces[0].FolderSlug)
	}
	if len(resp.Workspaces[0].DirectoryReferences) != 1 {
		t.Fatalf("expected hydrated directory references, got %#v", resp.Workspaces[0].DirectoryReferences)
	}
	if cleanWorkspaceSyncPath(resp.Workspaces[0].DirectoryReferences[0].Path) != cleanWorkspaceSyncPath(folderPath) {
		t.Fatalf("expected hydrated directory path %q, got %#v", folderPath, resp.Workspaces[0].DirectoryReferences)
	}
}

func TestHandleWorkspaceSyncRecreateMissingWorkspaceFolder(t *testing.T) {
	handler, cleanup := createTestHandler(t)
	defer cleanup()

	baseDir := t.TempDir()
	fileStore, err := agentworkspace.NewFileStore(baseDir)
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	defer func() { _ = fileStore.Close() }()
	handler.SetWorkspaceStore(fileStore)

	workspaceID := createTestWorkspace(t, handler, "Recreate Recover")

	note := &session.WorkspaceNote{
		ID:          "note-recreate-1",
		WorkspaceID: workspaceID,
		Name:        "Recovery Plan",
		Content:     "restore from database",
		CreatedAt:   time.Now(),
		UpdatedAt:   time.Now(),
	}
	if err := handler.store.CreateNote(context.Background(), note); err != nil {
		t.Fatalf("CreateNote: %v", err)
	}

	originalPath, err := fileStore.GetFolderPath(workspaceID)
	if err != nil {
		t.Fatalf("GetFolderPath: %v", err)
	}
	if err := os.RemoveAll(originalPath); err != nil {
		t.Fatalf("RemoveAll workspace folder: %v", err)
	}

	payload, err := json.Marshal(map[string]any{
		"recreate": []string{workspaceID},
	})
	if err != nil {
		t.Fatalf("marshal recreate payload: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/workspaces/sync", bytes.NewBuffer(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.HandleWorkspaces(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for sync recreate, got %d: %s", w.Code, w.Body.String())
	}

	var resp map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode recreate response: %v", err)
	}
	if got := int(resp["recreated"].(float64)); got != 1 {
		t.Fatalf("expected recreated=1, got %d", got)
	}

	if _, err := os.Stat(filepath.Join(originalPath, agentworkspace.WorkspaceConfigFile)); err != nil {
		t.Fatalf("expected recreated workspace.json, got error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(originalPath, agentworkspace.FilesDir)); err != nil {
		t.Fatalf("expected recreated files directory, got error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(originalPath, agentworkspace.NotesDir)); err != nil {
		t.Fatalf("expected recreated notes directory, got error: %v", err)
	}

	notePath := filepath.Join(originalPath, agentworkspace.NotesDir, agentworkspace.NoteFilename(note.Name, note.ID))
	noteBytes, err := os.ReadFile(notePath)
	if err != nil {
		t.Fatalf("expected recreated note file, got error: %v", err)
	}
	if !bytes.Contains(noteBytes, []byte(note.Content)) {
		t.Fatalf("expected recreated note file to contain note content, got %q", string(noteBytes))
	}
}
