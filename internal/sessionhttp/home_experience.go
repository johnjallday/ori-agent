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
	Shared      []string                      `json:"shared,omitempty"`
	Filling     bool                          `json:"filling,omitempty"`
	LastFill    *projectlibrary.FillCounts    `json:"last_fill,omitempty"`
	Manual      map[string]string             `json:"manual,omitempty"`
	Words       projectlibrary.Words          `json:"words"`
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

// HasHomeExperience lets the setup receipt use the same checked destination
// as the owner view. It does not override the workspace's saved view.
func (h *Handler) HasHomeExperience(home *workspace.Workspace) bool {
	if h == nil || home == nil {
		return false
	}
	state := home.GetAssistantProgramState()
	if state == nil || !state.PluginAvailable {
		return false
	}
	key := state.Key.Normalize()
	return key.OwnerUserID == home.OwnerUserID && h.homeExperience(projectlibrary.Scope{
		OwnerUserID: key.OwnerUserID, HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID,
	}, home) != nil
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

func studioGoal(state *workspace.AssistantProgramState, fallback string) string {
	if profile := state.GetHomeProfile(); profile != nil && profile.Studio != nil && profile.Studio.Goal.Text != "" {
		return profile.Studio.Goal.Text
	}
	return fallback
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
		Words: h.projectCardWords(home), WorkspaceID: home.ID, Artwork: e.Artwork.VerifiedPNG, Alt: e.Artwork.Alt,
		Overview: e.Overview, Lead: h.libraryLead(home), ReadOnly: !state.PluginAvailable,
		DefaultGoal: studioGoal(state, e.ManagerActions.DefaultGoal), Steps: e.ManagerActions.Steps,
	}
	for _, team := range h.sharingTeams(scope, home) {
		if assistant := h.librarySharingFor(home, team); assistant.Hired && assistant.AgentName != "" {
			view.Shared = append(view.Shared, assistant.AgentName)
		}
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
			runner := h.FillRunner()
			if fill := runner.Status(scope); fill == nil {
				details = h.libraryFillQuestion(r.Context(), home, runner.Offer(scope)) != nil
			} else if req := fill.Request; req != nil {
				view.Filling = !req.Ended()
				if req.State == projectlibrary.FillCompleted {
					view.LastFill = &req.Counts
				}
			}
		}
	}
	view.Library, err = h.assistantLibraryStore().HomeOverview(scope, suggestions, details)
	if err != nil && !errors.Is(err, projectlibrary.ErrNotInitialized) {
		respondLibraryReadError(w, err)
		return
	}
	// Keep manual entry points even when no project is recommended. They
	// have no evidence, ranking or preselected project of their own.
	if view.Library.Total > 0 {
		view.Manual = make(map[string]string)
		for _, rule := range suggestions {
			if (rule.Action == "choose_active" || rule.Action == "plan_session") && view.Manual[rule.Action] == "" {
				view.Manual[rule.Action] = rule.Label
			}
		}
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"experience": view})
}
