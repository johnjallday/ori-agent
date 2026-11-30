package plugin

import (
	"encoding/json"
	"runtime"
	"slices"
	"strings"
	"testing"
)

const recentService = "reaper-service" // the companion's wire contract, not a host default

func recentPlugin(t *testing.T) InstalledPlugin {
	t.Helper()
	var op ContributedOperation
	if err := json.Unmarshal(recentContract, &op); err != nil {
		t.Fatal(err)
	}
	hash := strings.Repeat("1", 64)
	artifact := ContributedArtifact{ID: "reader", OS: runtime.GOOS, Arch: runtime.GOARCH, SHA256: hash, Size: 42}
	service := ContributedService{ID: recentService, Transport: "mcp_stdio", ProtocolVersion: 1, Entrypoint: ServiceEntrypoint{ArtifactID: "reader"}, Artifacts: []ContributedArtifact{artifact}, Operations: []ContributedOperation{op}}
	return InstalledPlugin{Name: "reaper-plugin", Version: "0.13.0", Generation: 1, ComponentFingerprint: "receipt", Enabled: true, WorkspaceSurfaces: &SurfaceContribution{Name: "reaper-plugin", Version: "0.13.0", Protocol: ProtocolRange{Min: 1, Max: 1}, SchemaVersion: 1, Services: []ContributedService{service}}, ResolvedArtifacts: []ResolvedArtifact{{ServiceID: recentService, ArtifactID: "reader", OS: artifact.OS, Arch: artifact.Arch, SHA256: hash, Size: 42, ManagedPath: t.TempDir(), Available: true}}}
}
func TestRecentReaderRequiresPrivateClosedContract(t *testing.T) {
	if !DeclaresProjectRecents(recentPlugin(t)) {
		t.Fatal("canonical reader unavailable")
	}
	for name, change := range map[string]func(*InstalledPlugin){"unreviewed plugin, exact operation": func(p *InstalledPlugin) { p.Name = "other-plugin"; p.WorkspaceSurfaces.Name = p.Name }, "wrong service": func(p *InstalledPlugin) {
		p.WorkspaceSurfaces.Services[0].ID = "other-service"
		p.ResolvedArtifacts[0].ServiceID = "other-service"
	}, "disabled": func(p *InstalledPlugin) { p.Enabled = false }, "old operation": func(p *InstalledPlugin) { p.WorkspaceSurfaces.Services[0].Operations[0].ID = "profile.read" }, "scope": func(p *InstalledPlugin) {
		p.WorkspaceSurfaces.Services[0].Operations[0].Scopes = []string{"project_read"}
	}, "loose schema": func(p *InstalledPlugin) { p.WorkspaceSurfaces.Services[0].Operations[0].InputSchema = []byte(`{}`) }, "agent": func(p *InstalledPlugin) {
		p.WorkspaceSurfaces.Capabilities = []ContributedCapability{{AgentOperations: []string{recentOperation}}}
	}, "frame": func(p *InstalledPlugin) {
		p.WorkspaceSurfaces.Capabilities = []ContributedCapability{{Surfaces: []ContributedSurface{{StatusOperation: recentOperation}}}}
	}, "profile binding": func(p *InstalledPlugin) {
		p.WorkspaceSurfaces.HomeProfileFacts = &HomeProfileFactsRef{ServiceID: recentService, Operation: recentOperation}
	}, "public MCP": func(p *InstalledPlugin) { p.MCPServers = []string{"reader"} }, "different artifact": func(p *InstalledPlugin) { p.ResolvedArtifacts[0].SHA256 = strings.Repeat("2", 64) }, "duplicate artifact": func(p *InstalledPlugin) { p.ResolvedArtifacts = append(p.ResolvedArtifacts, p.ResolvedArtifacts[0]) }} {
		t.Run(name, func(t *testing.T) {
			p := recentPlugin(t)
			change(&p)
			if DeclaresProjectRecents(p) {
				t.Fatal("accepted mismatched reader")
			}
		})
	}
}
func TestRecentReaderOutputIsNotJustAnArray(t *testing.T) {
	for _, data := range []string{`{"complete":true,"indices":[2,0]}`, `{"complete":true,"indices":[]}`} {
		indices, err := checkedRecentIndices([]byte(data), 3)
		if err != nil || indices == nil || (len(indices) > 0 && !slices.Equal(indices, []int{2, 0})) {
			t.Fatal(indices, err)
		}
	}
	for _, data := range []string{`null`, `{}`, `{"complete":false,"indices":[]}`, `{"complete":false,"indices":[1]}`, `{"complete":true}`, `{"complete":true,"indices":null}`, `{"complete":true,"indices":[null]}`, `{"complete":true,"indices":[1,1]}`, `{"complete":true,"indices":[3]}`, `{"complete":true,"indices":[-1]}`, `{"complete":true,"indices":[1.0]}`, `{"complete":true,"indices":[],"path":"unexpected"}`, `{"complete":false,"complete":true,"indices":[]}`, `{"Complete":true,"indices":[]}`} {
		if _, err := checkedRecentIndices([]byte(data), 3); err == nil {
			t.Errorf("accepted %s", data)
		}
	}
}
