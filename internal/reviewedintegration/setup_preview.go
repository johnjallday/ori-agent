package reviewedintegration

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/plugin"
)

type setupPreview struct {
	firstOri, purpose, service, transport, executable string
	artifact, platform, capability, label             string
	screens                                           []string
	digests                                           map[string]string
}

// SetupPreview supplies display hints, never installation authority. Only a
// familiar local service can start folded; always send the actual report too.
func (entry Entry) SetupPreview(version string, report *plugin.TrustReport) (firstOri, purpose string) {
	p := setupPreviews[entry.PluginID]
	digest := p.digests[version]
	if digest == "" || report == nil || report.Fingerprint == "" || report.Name != entry.PluginID || report.Version != version ||
		len(report.Services) != 1 || len(report.Artifacts) != 1 || report.Dashboard != nil ||
		len(report.MCPCommands)+len(report.SymbolicScopes)+len(report.Unsupported)+len(report.Warnings) != 0 {
		return "", ""
	}
	service, artifact := report.Services[0], report.Artifacts[0]
	if service.ID != p.service || service.Transport != p.transport || service.Executable != p.executable ||
		artifact.ID != p.artifact || artifact.Platform != p.platform || artifact.SHA256 != digest {
		return "", ""
	}
	for _, capability := range report.SurfaceCapabilities {
		if capability != p.capability+" — "+p.label {
			return "", ""
		}
	}
	for _, surface := range report.Surfaces {
		if surface.Capability != p.capability || !slices.Contains(p.screens, surface.Label) {
			return "", ""
		}
	}
	return p.firstOri, p.purpose
}
