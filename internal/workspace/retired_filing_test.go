package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestRetireFilingLegacyGrantRequiresConfirmedMatchingSettings(t *testing.T) {
	for _, scenario := range []string{"confirmed", "missing", "different reference", "different policy", "shared", "unrelated install"} {
		t.Run(scenario, func(t *testing.T) {
			disk, err := NewFileStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = disk.Close() }()
			ws := NewWorkspace(CreateWorkspaceParams{Name: "Legacy"})
			root := filepath.Join(t.TempDir(), "offline") // no probe of the personal folder
			ws.DirectoryReferences = []DirectoryReference{{WorkspaceID: ws.ID, ID: "ref", Path: root}}
			ws.MCPBindings = []MCPBinding{{ID: "listing", Enabled: true, Alias: "downloads_janitor_root", ServerName: "filesystem", Config: map[string]any{"roots": []string{root}}, DefaultSideEffect: SideEffectRead, AllowedTools: []string{"list_directory", "list_directory_with_sizes", "search_files", "get_file_info"}}}
			ws.InstalledCapabilities = []InstalledCapability{{ID: CapabilityFileJanitor, Version: 1, Source: InstallSourceLegacyMigration}}
			switch scenario {
			case "different policy":
				ws.MCPBindings[0].AllowedTools = []string{"read_file"}
			case "shared":
				ws.InstalledCapabilities = append(ws.InstalledCapabilities, InstalledCapability{ID: CapabilityBackupRecovery, Version: 1, OwnedResources: []CapabilityResource{{Kind: ResourceMCPBinding, ID: "listing"}}})
			case "unrelated install":
				ws.InstalledCapabilities = nil
			}
			if err := disk.Save(ws); err != nil {
				t.Fatal(err)
			}
			folder, err := disk.GetFolderPath(ws.ID)
			if err != nil {
				t.Fatal(err)
			}
			if scenario != "missing" {
				ref := "ref"
				if scenario == "different reference" {
					ref = "other"
				}
				data, err := json.Marshal(map[string]any{"workspace_id": ws.ID, "directory_reference_id": ref, "root_id": "generation", "root_path": root, "setup_completed_at": "2025-01-02T00:00:00Z"})
				if err != nil {
					t.Fatal(err)
				}
				state := filepath.Join(folder, "downloads-janitor")
				if err := os.MkdirAll(state, 0750); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(state, "settings.json"), data, 0600); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				if err := disk.Reload(); err != nil {
					t.Fatal(err)
				}
				cached := disk.CachedWorkspaces()[ws.ID]
				loaded, err := disk.Get(ws.ID)
				if err != nil {
					t.Fatal(err)
				}
				for _, got := range []*Workspace{cached, loaded} {
					if len(got.DirectoryReferences) != 1 || (len(got.MCPBindings) == 0) != (scenario == "confirmed") || (scenario == "confirmed" && got.allowsImplicitFilesystem()) {
						t.Fatalf("wrong access: %+v %+v", got.MCPBindings, got.InstalledCapabilities)
					}
				}
				if err := disk.Save(loaded); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func TestRetireFilingRemovesRequiredAndPinnedToolboxAccess(t *testing.T) {
	ws := newToolboxRuntimeWorkspace()
	box := assignToolbox(t, ws, "inst-1", "Work", nil, []ToolboxMCPRef{{BindingID: "mb-1", AllowedTools: []string{"read_note"}}, {BindingID: "mb-2", Required: true, AllowedTools: []string{"list_directory"}}})
	ws.Toolboxes[0].History = []ToolboxRecipe{box.CurrentRecipe()}
	ws.Toolboxes[0].Version++
	ws.InstalledCapabilities = []InstalledCapability{{ID: CapabilityFileJanitor, Version: 1, OwnedResources: []CapabilityResource{{Kind: ResourceMCPBinding, ID: "MB-2"}}}}
	ws.RetireFiling()
	for _, issue := range previewFor(t, ws, "inst-1", box.ID).Issues {
		if issue.Blocking && issue.Action == "connect" {
			t.Fatalf("goal still blocked: %+v", issue)
		}
	}
	if len(ws.Toolboxes[0].MCPBindings) != 1 || len(ws.Toolboxes[0].History[0].MCPBindings) != 1 {
		t.Fatal("current or pinned recipe lost unrelated access or retained retired access")
	}
	if err := ws.UpsertMCPBinding(MCPBinding{ID: "mb-2", Enabled: true, ServerName: "filesystem", Config: map[string]any{"roots": []string{t.TempDir()}}}); err != nil {
		t.Fatal(err)
	}
	resolved, err := newToolboxRuntimeResolver(t, ws).ResolveAgentForWorkspace("Coder", ws.ID, "coder-1")
	if err != nil {
		t.Fatal(err)
	}
	assertStringsEqual(t, "replacement did not inherit the pin", resolved.MCPServers, []string{RuntimeMCPServerName(ws.ID, "notes", "mb-1")})
}

func TestRetireFilingOnEveryDecode(t *testing.T) {
	original := &Workspace{ID: "old", AgentInstances: []AgentInstance{{ID: "agent", Name: "File Curator"}},
		DirectoryReferences: []DirectoryReference{{ID: "owned"}, {ID: "shared", Path: t.TempDir()}, {ID: "library", Purpose: "sample_library"}},
		MCPBindings:         []MCPBinding{{ID: "narrow", Alias: "renamed", ServerName: "filesystem", Enabled: true}, {ID: "other", Alias: "downloads_janitor_root", ServerName: "other", Enabled: true}},
		AgentMCPAccess:      []AgentMCPAccess{{AgentInstanceID: "agent", EnabledBindingIDs: []string{"narrow", "other"}}},
		InstalledCapabilities: []InstalledCapability{{ID: " File-Janitor ", Version: 1, OwnedResources: []CapabilityResource{
			{Kind: ResourceDirectoryReference, ID: "owned"}, {Kind: ResourceDirectoryReference, ID: "shared", Shared: true},
			{Kind: ResourceDirectoryReference, ID: "library"}, {Kind: ResourceMCPBinding, ID: "narrow"}, {Kind: ResourceCompanionAgent, ID: "agent"},
		}}, {ID: CapabilitySampleLibrary, Version: 1}},
	}
	for _, interrupted := range []bool{false, true} {
		if interrupted {
			original.MCPBindings = original.MCPBindings[1:]
		}
		for _, decode := range []func([]byte) (*Workspace, error){FromJSONMetadata, FromJSON} {
			data, err := json.Marshal(original)
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 3; i++ {
				ws, err := decode(data)
				if err != nil {
					t.Fatal(err)
				}
				if ws.HasInstalledCapability("file-janitor") || !ws.HasInstalledCapability(CapabilitySampleLibrary) || len(ws.AgentInstances) != 1 || len(ws.MCPBindings) != 1 || ws.MCPBindings[0].ID != "other" || len(ws.AgentMCPAccess) != 1 || !reflect.DeepEqual(ws.AgentMCPAccess[0].EnabledBindingIDs, []string{"other"}) || !reflect.DeepEqual(ws.DirectoryReferences, original.DirectoryReferences[1:]) {
					t.Fatalf("wrong retirement: %s", data)
				}
				if synthesizeFilesystemBinding(ws.MCPBindings, ws) != nil {
					t.Fatal("shared folder became writable")
				}
				if c, _ := ws.linkedFolderConnection(); len(c.carried) > 0 {
					t.Fatal("relink would widen access")
				}
				data, err = ws.ToJSON()
				if err != nil {
					t.Fatal(err)
				}
			}
		}
	}
}

func TestRetireFilingChecksAllOwnershipBeforeNormalizingDuplicates(t *testing.T) {
	original := &Workspace{
		DirectoryReferences: []DirectoryReference{{ID: "retained", Path: t.TempDir()}},
		MCPBindings: []MCPBinding{
			{ID: "shared", ServerName: "other", Enabled: true},
			{ID: "Narrow", ServerName: "filesystem", Enabled: true},
		},
		InstalledCapabilities: []InstalledCapability{
			{ID: "file-janitor", Version: 1, OwnedResources: []CapabilityResource{{Kind: ResourceMCPBinding, ID: "shared", Shared: true}}},
			{ID: "FILE-JANITOR", Version: 1, OwnedResources: []CapabilityResource{
				{Kind: ResourceMCPBinding, ID: "shared"}, {Kind: ResourceMCPBinding, ID: "narrow"},
			}},
		},
	}
	for range 2 {
		data, err := original.ToJSON()
		if err != nil {
			t.Fatal(err)
		}
		original, err = FromJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		if len(original.MCPBindings) != 1 || original.MCPBindings[0].ID != "shared" || original.allowsImplicitFilesystem() {
			t.Fatalf("shared grant or no-write guard lost: %+v, %+v", original.MCPBindings, original.InstalledCapabilities)
		}
	}
}

func TestRetireFilingPreservesOtherOwnersAndAmbiguousGrants(t *testing.T) {
	ws := &Workspace{SharedData: map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}, DirectoryReferences: []DirectoryReference{{ID: "anchor"}},
		MCPBindings: []MCPBinding{{ID: "also-owned", Enabled: true}, {ID: "shared", Enabled: true}, {ID: "alias-only", Alias: "downloads_janitor_root", Enabled: true}},
		InstalledCapabilities: []InstalledCapability{{ID: "file-janitor", Version: 1, OwnedResources: []CapabilityResource{
			{Kind: ResourceDirectoryReference, ID: "anchor"}, {Kind: ResourceMCPBinding, ID: "also-owned"}, {Kind: ResourceMCPBinding, ID: "shared"}, {Kind: ResourceMCPBinding, ID: "shared", Shared: true},
		}}, {ID: CapabilityBackupRecovery, Version: 1, OwnedResources: []CapabilityResource{{Kind: ResourceMCPBinding, ID: "also-owned"}}}}}
	before := ws.GetMCPBindings()
	ws.RetireFiling()
	if len(ws.DirectoryReferences) != 1 || !reflect.DeepEqual(ws.MCPBindings, before) || !ws.HasInstalledCapability(CapabilityBackupRecovery) {
		t.Fatal("removed unrelated or shared access")
	}
}
