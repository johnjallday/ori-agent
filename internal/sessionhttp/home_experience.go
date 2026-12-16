package sessionhttp

import (
	"errors"
	"net/http"
	"slices"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The native owner view is never a dashboard read. No source, prompt, grant,
// arbitrary URL or filesystem path is part of its response.
type homeExperienceView struct {
	WorkspaceID string                        `json:"workspace_id"`
	Artwork     string                        `json:"artwork"`
	Alt         string                        `json:"alt"`
	Overview    projecttemplates.HomeOverview `json:"overview"`
	Library     projectlibrary.HomeOverview   `json:"library"`
	Lead        *libraryLeadView              `json:"lead,omitempty"`
	ReadOnly    bool                          `json:"read_only"`
	Setup       string                        `json:"setup,omitempty"`
	Listed      *int                          `json:"listed,omitempty"`
	Partial     bool                          `json:"partial,omitempty"`
	DefaultGoal string                        `json:"default_goal"`
	Steps       []string                      `json:"steps"`
}

func (h *Handler) homeExperience(scope projectlibrary.Scope, home *workspace.Workspace) *projecttemplates.HomeExperience {
	if h.installedPluginLister == nil || home.Kind != "group" || home.GetAssistantProjectLink() != nil || home.GetStatus() != workspace.StatusActive {
		return nil
	}
	state := home.GetAssistantProgramState()
	if state == nil || state.Declaration == nil {
		return nil
	}
	owner := state.HomeProvider
	if owner == nil && state.GroupTemplate != nil {
		owner = state.GroupTemplate.ProgramHomeOwner
	}
	if owner == nil || owner.ProgramID != scope.ProgramID || owner.PluginID != scope.ProviderID {
		return nil
	}
	installed, err := h.installedPluginLister.List()
	if err != nil || !libraryInstallationMatches(home, state, owner, installed) {
		return nil
	}
	return plugin.InstalledHomeExperience(installed, owner)
}

// GetHomeExperience is the only route for a Base's private presentation.
// A missing or unverified contribution selects the usual workspace UI.
func (h *Handler) GetHomeExperience(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid Base request")
		return
	}
	e := h.homeExperience(scope, home)
	if e == nil {
		_ = orihttp.RespondSuccess(w, map[string]any{"experience": nil})
		return
	}
	state := home.GetAssistantProgramState()
	view := homeExperienceView{
		WorkspaceID: home.ID, Artwork: e.Artwork.VerifiedPNG, Alt: e.Artwork.Alt,
		Overview: e.Overview, Lead: h.libraryLead(home), ReadOnly: !state.PluginAvailable,
		DefaultGoal: e.ManagerActions.DefaultGoal, Steps: e.ManagerActions.Steps,
	}
	setup, err := h.baseSetupState(scope, home, time.Now())
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	view.Setup, view.Listed, view.Partial = setup.Stage, setup.Songs, setup.Partial
	// An unfinished setup has exactly one owner. Its existing recovery path
	// takes precedence over suggestions until the listing has a result.
	var suggestions []projecttemplates.HomeSuggestion
	details := false
	if !view.ReadOnly && (!setup.Open || setup.Stage == baseSetupResult) {
		suggestions = e.ManagerActions.Suggestions
		if state.SongDetailsOfferDismissedAt == nil && slices.ContainsFunc(suggestions, func(rule projecttemplates.HomeSuggestion) bool {
			return rule.Evidence == "details_available"
		}) {
			details = h.FillRunner().Offer(scope) != nil
		}
	}
	view.Library, err = h.assistantLibraryStore().HomeOverview(scope, suggestions, details)
	if err != nil && !errors.Is(err, projectlibrary.ErrNotInitialized) {
		respondLibraryReadError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"experience": view})
}
