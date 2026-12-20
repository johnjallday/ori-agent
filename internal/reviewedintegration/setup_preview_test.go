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
	patch := fresh()
	patch.Version = "0.14.2"
	if first, purpose := entry.SetupPreview(patch.Version, patch); first != "" || purpose != "" {
		t.Fatal("the previous release's digest must not cover the icon release")
	}
	patch.Artifacts[0].SHA256 = "7c00e14de41e12b9685cb213d69f8745d34fe0fa7350a4f02785579f1219e7a4"
	if first, purpose := entry.SetupPreview(patch.Version, patch); first != "0.0.138" || purpose == "" {
		t.Fatalf("missing icon release preview: %q %q", first, purpose)
	}
	patch.Version = "0.15.0"
	if first, purpose := entry.SetupPreview(patch.Version, patch); first != "" || purpose != "" {
		t.Fatal("the icon release's digest must not cover Studio v2")
	}
	patch.Artifacts[0].SHA256 = "1f0b5c67c196552cd9c1edf62faf5a367824f0a9cfc295a3a304d4b1dddae02c"
	if first, purpose := entry.SetupPreview(patch.Version, patch); first != "0.0.138" || purpose == "" {
		t.Fatalf("missing Studio v2 release preview: %q %q", first, purpose)
	}
	for name, change := range map[string]func(*plugin.TrustReport){
		"version":    func(r *plugin.TrustReport) { r.Version = "0.14.2" },
		"identity":   func(r *plugin.TrustReport) { r.Name = "other" },
		"command":    func(r *plugin.TrustReport) { r.Services[0].Executable += " --extra" },
		"transport":  func(r *plugin.TrustReport) { r.Services[0].Transport = "http" },
		"platform":   func(r *plugin.TrustReport) { r.Artifacts[0].Platform = "linux/amd64" },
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
