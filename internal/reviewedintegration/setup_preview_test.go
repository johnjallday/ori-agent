package reviewedintegration

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
)

func TestSetupPreviewRequiresReviewedLocalService(t *testing.T) {
	entry := Entry{PluginID: "reaper-plugin"}
	const version = "0.14.1"
	fresh := func() *plugin.TrustReport {
		return &plugin.TrustReport{
			Name: entry.PluginID, Version: version, Fingerprint: "candidate",
			Services:            []plugin.ServiceDisclosure{{ID: "reaper-service", Transport: "mcp_stdio", Executable: "reaper-plugin-darwin-arm64 serve"}},
			Artifacts:           []plugin.ArtifactDisclosure{{ID: "reaper-plugin-darwin-arm64", Platform: "darwin/arm64", SHA256: "96c8a9e2b89df058071f6af94091c8dc952627a5ad61099edcd3967404be035a"}},
			SurfaceCapabilities: []string{"reaper-live-control — REAPER Live Control"},
			Surfaces:            []plugin.SurfaceDisclosure{{Capability: "reaper-live-control", Label: "Tidy up project"}},
		}
	}
	if first, purpose := entry.SetupPreview(version, fresh()); first != "0.0.138" || purpose == "" {
		t.Fatalf("missing preview: %q %q", first, purpose)
	}
	for name, change := range map[string]func(*plugin.TrustReport){
		"version":    func(r *plugin.TrustReport) { r.Version = "0.14.2" },
		"identity":   func(r *plugin.TrustReport) { r.Name = "other" },
		"command":    func(r *plugin.TrustReport) { r.Services[0].Executable += " --extra" },
		"digest":     func(r *plugin.TrustReport) { r.Artifacts[0].SHA256 = "changed" },
		"artifact":   func(r *plugin.TrustReport) { r.Artifacts[0].ID = "other" },
		"screen":     func(r *plugin.TrustReport) { r.Surfaces[0].Label = "New screen" },
		"capability": func(r *plugin.TrustReport) { r.SurfaceCapabilities = []string{"new"} },
		"permission": func(r *plugin.TrustReport) { r.SymbolicScopes = []string{"files.read"} },
		"warning":    func(r *plugin.TrustReport) { r.Warnings = []string{"Review access"} },
	} {
		r := fresh()
		change(r)
		if first, purpose := entry.SetupPreview(version, r); first != "" || purpose != "" {
			t.Errorf("changed %s got a compact preview", name)
		}
	}
}
