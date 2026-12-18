package workspace

import (
	"encoding/json"
	"reflect"
	"testing"
)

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
