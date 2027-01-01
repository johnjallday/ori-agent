package server

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// Keep production intent separate from the broad Music recognition rule.
func (s *Server) musicIdea(scope string, d homecategories.Document, goal bool) *localIdea {
	idea := localIdea{ID: digestOf([]string{scope, "music-base"}), Kind: "music"}
	for _, name := range d.Review.Categories {
		if strings.EqualFold(strings.Join(strings.Fields(name), " "), "Music Production") && d.Confirmed(name) {
			idea.Category, idea.Confirmed = name, true
			break
		}
	}
	if !idea.Confirmed && !goal {
		return nil
	}
	idea.Music = "unavailable"
	if s.Handlers != nil && s.Handlers.Plugin != nil {
		idea.Music = localMusicState(s.Handlers.Plugin.Manager())
	}
	return &idea
}

// Preview has no release resolver. An enabled record on its own cannot attest
// to a working Home. Require the active template from the same reviewed pin.
func localMusicState(source installedPluginLister) string {
	provider, ok := reviewedintegration.HomeProviderFor("music-project-management")
	if !ok || source == nil {
		return "unavailable"
	}
	list, err := source.List()
	if err != nil {
		return "unavailable"
	}
	state := "install"
	for _, p := range list {
		if p.Name != provider.PluginID {
			continue
		}
		if state != "install" || p.Format != provider.SourceFormat || !provider.ReleaseEntry().IsPinnedSource(p.Source) {
			return "unavailable"
		}
		order, ok := reviewedintegration.CompareVersions(p.Version, provider.MinimumVersion)
		if !ok {
			return "unavailable"
		}
		if order < 0 {
			state = "update"
			continue
		}
		home := providerHome(p.WorkspaceSurfaces, provider)
		if home == nil {
			return "unavailable"
		}
		if !p.Enabled {
			state = "enable"
			continue
		}
		state = "unavailable"
		for _, t := range activePluginProgramHomeTemplates(list) {
			pin := t.ProgramHomeOwner
			if pin != nil && pin.PluginID == p.Name && pin.ProgramID == provider.ProgramID && pin.PluginVersion == p.Version && pin.DeclarationDigest == projecttemplates.AssistantProgramHomeDigest(*home) {
				state = "ready"
			}
		}
	}
	return state
}
