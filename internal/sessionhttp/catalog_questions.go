package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/resourcecatalog"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Studio and the executing child must both belong to this installation.
// An unrelated resource, or another project's primary role, is not authority.
func (h *Handler) catalogLookupEvidence(home, executing, studio *workspace.Workspace) bool {
	state := home.GetAssistantProgramState()
	if state == nil || state.HomeProvider == nil || h.installedPluginLister == nil {
		return false
	}
	catalog := studio.GetAssistantProjectLink()
	if !workspace.AssistantProjectLinkIsResource(catalog) {
		return false
	}
	provider := catalog.ProjectProvider.PluginID
	installed, err := h.installedPluginLister.List()
	if err != nil {
		return false
	}
	spec, shared := folderdigest.SharedAssistantForReader(provider)
	var pair assistantPair
	var paired bool
	if shared {
		if spec.HomePluginID != state.HomeProvider.PluginID || spec.ProgramID != state.HomeProvider.ProgramID {
			return false
		}
		pair, paired = installedAssistantPair(installed, state.HomeProvider)
		// A broken current pair cannot fall back to the legacy policy.
		if !paired && catalog.ProjectProvider.BlueprintVersion != spec.Legacy.CatalogVersion {
			return false
		}
	}
	if !paired && uniqueAssistantApp(installed, state.HomeProvider.PluginID, provider) == nil {
		return false
	}
	check := func(ws *workspace.Workspace, seat folderdigest.AssistantSeat) bool {
		link := ws.GetAssistantProjectLink()
		if link == nil || link.ID != workspace.AssistantProjectLinkID(home.ID, ws.ID) || link.StationWorkspaceID != home.ID ||
			link.Key.Normalize() != state.Key.Normalize() || !reflect.DeepEqual(link.HomeProvider, state.HomeProvider) {
			return false
		}
		p := link.ProjectProvider
		if p == nil || p.PluginID != provider || p.IsResource() != (ws.ID == studio.ID) {
			return false
		}
		if shared && (p.BlueprintID != seat.BlueprintID || p.ProjectTeamID != seat.TeamID) {
			return false
		}
		if paired {
			if ws.ID == studio.ID {
				return h.compatibleCatalogChild(ws, pair.studio, pair.studioRole)
			}
			return h.compatibleCatalogChild(ws, pair.song, pair.songRole)
		}
		roles, ok := plugin.ExactIndependentProjectRoles(installed, state.HomeProvider, p)
		if !ok || !reflect.DeepEqual(roles, link.ProjectRoles) {
			return false
		}
		// Independent teams retain their own declared roles, never a
		// shared binding or an exception for a superseded provider pin.
		if !shared {
			for _, binding := range link.ProjectBindings.Bindings {
				if binding.CatalogHireID != "" {
					return false
				}
			}
			return true
		}
		return len(roles) == 1 && roles[0].ID == seat.RoleID && roles[0].Primary
	}
	if !check(studio, spec.Catalog) {
		return false
	}
	if executing.ID != studio.ID {
		return check(executing, spec.Project)
	}
	if !shared {
		return true
	}
	if len(catalog.ProjectBindings.Bindings) != 1 {
		return false
	}
	binding := catalog.ProjectBindings.Bindings[0]
	if binding.CatalogHireID == "" {
		// Keep an existing v1 assignment usable until its owner switches.
		return catalog.ProjectProvider.BlueprintVersion == spec.Legacy.CatalogVersion
	}
	if !paired || h.projectStaffing == nil {
		return false
	}
	name, err := h.projectStaffing.VerifiedHire(home.ID, pair.team())
	return err == nil && name == binding.AgentName && binding.CatalogHireID == h.catalogIdentity(home.ID, pair.songRole.ID, name)
}

// Only the question is sent to the model. It can propose search filters, not
// answers, citations, paths, callers, operations or workspaces. Ori renders
// the actual fresh rows; even malicious entry names never enter a prompt.
func catalogFilter(text string) (resourcecatalog.LookupQuery, bool) {
	var filter struct {
		Category  string `json:"category"`
		Query     string `json:"query"`
		Favorites bool   `json:"favorites"`
		Kind      string `json:"kind"`
	}
	text = strings.TrimSpace(text)
	if strings.HasPrefix(text, "```") && strings.HasSuffix(text, "```") && len(text) >= 6 {
		text = strings.TrimPrefix(text[3:len(text)-3], "json")
	}
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&filter) != nil || decoder.Decode(new(any)) != io.EOF || len(filter.Query) > 120 {
		return resourcecatalog.LookupQuery{}, false
	}
	switch filter.Category {
	case "all", "templates", "scripts", "audio_plugins":
	default:
		return resourcecatalog.LookupQuery{}, false
	}
	if filter.Category == "all" {
		filter.Category = ""
	}
	switch filter.Kind {
	case "", "project_template", "track_template", "script", "effect", "instrument":
	default:
		return resourcecatalog.LookupQuery{}, false
	}
	return resourcecatalog.LookupQuery{Category: filter.Category, Query: filter.Query, Kind: filter.Kind, FavoritesOnly: filter.Favorites}, true
}

func (h *Handler) answerCatalog(w http.ResponseWriter, r *http.Request, scope projectlibrary.Scope, plan catalogAssignment, question string) {
	service := h.ResourceCatalogs()
	if service == nil {
		_ = orihttp.RespondConflict(w, "The catalog is unavailable.")
		return
	}
	if err := service.LookupReady(plan.caller); err != nil {
		var lookup *resourcecatalog.LookupError
		if errors.As(err, &lookup) && lookup.Reason == resourcecatalog.LookupNothingApproved {
			_ = orihttp.RespondSuccess(w, map[string]string{"answer": "No approved catalog sources are available here. Review a source on this page to include it."})
			return
		}
		_ = orihttp.RespondConflict(w, "Catalog access changed. Review the assignment and sources again.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	const instructions = `
Current context: Studio. The approved lookup is available. This is its filter selection step, NOT a chat response. Ori will run the search and show the dates, coverage and citations.
Return exactly one JSON object without markdown. Keys: category (templates, scripts, audio_plugins or all), optional kind (project_template, track_template, script, effect or instrument), query (literal name or tag fragment only, empty string for lists), favorites (boolean). Example for "which templates are listed?": {"category":"templates","query":""}. Return {} for actions or unrelated questions. No other text.`
	reply, err := plan.chat(ctx, llm.ChatRequest{Isolated: true, Model: plan.Model, MaxTokens: 200, SystemPrompt: plan.pair.studioRole.SystemPrompt + instructions, Messages: []llm.Message{llm.NewUserMessage(question)}})
	if err != nil || reply == nil || len(reply.ToolCalls) > 0 {
		_ = orihttp.RespondConflict(w, "The assistant could not interpret that question. Try again.")
		return
	}
	query, ok := catalogFilter(reply.Content)
	if !ok {
		_ = orihttp.RespondSuccess(w, map[string]string{"answer": "I can only look up approved catalog entries. Ask which templates, scripts or audio plugins are listed."})
		return
	}
	current, err := h.reviewCatalog(ctx, scope, plan.caller.WorkspaceID)
	if err != nil || current.Review != plan.Review {
		_ = orihttp.RespondConflict(w, "The assignment changed. Ask again.")
		return
	}
	answer, err := service.Search(plan.caller, query)
	if err != nil {
		_ = orihttp.RespondConflict(w, "Catalog access changed. Review sources and ask again.")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"catalog": answer, "name": plan.Name})
}
