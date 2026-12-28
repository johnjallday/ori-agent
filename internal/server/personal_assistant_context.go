package server

import (
	"context"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/sensitive"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// personalAssistantContextAdapter is the only bridge that supplies PAF-owned
// context to the work handler. Ori Guide is built elsewhere and never receives
// this adapter or any of its stores.
type personalAssistantContextAdapter struct {
	relationship *personalassistant.Service
	profiles     userprofile.UserStore
	workspaces   workspace.Store
	knowledge    *personalassistant.KnowledgeContextReader
	// external renders the block of what the user's other coding agents
	// remember; nil leaves it out. Only the Home ask handler sets it.
	external interface {
		ContextBlock(budget int) string
	}
}

// ResolvePersonalAssistantRelationship loads no profile, memory or source body.
// Metadata-only drawer context refreshes must not use the full model context.
func (a personalAssistantContextAdapter) ResolvePersonalAssistantRelationship(ctx context.Context, userID string) (*agenthttp.PersonalAssistantWorkContext, error) {
	if a.relationship == nil {
		return nil, errors.New("personal assistant relationship service is unavailable")
	}
	projection, err := a.relationship.Get(ctx, strings.TrimSpace(userID))
	if err != nil {
		return nil, err
	}
	out := &agenthttp.PersonalAssistantWorkContext{
		State:        string(projection.State),
		StateVersion: projection.StateVersion,
		Role:         "Personal Assistant",
		Sources:      map[string]agenthttp.PersonalAssistantContextSource{},
	}
	out.Sources["relationship"] = agenthttp.PersonalAssistantContextSource{Status: "available"}
	if projection.State != personalassistant.APIStateActive && projection.State != personalassistant.APIStatePaused {
		return out, nil
	}

	out.DisplayName = projection.DisplayName
	out.AssistantID = projection.AssistantID
	out.ScanInstance = projection.HQAgentInstanceID
	out.HQWorkspaceID = projection.HQWorkspaceID
	if projection.DailyBrief != nil {
		out.SnoozeTimezone = projection.DailyBrief.Timezone
	}
	out.ConversationAgent = projection.GlobalAgentProfile
	out.Mandate = projection.Mandate
	out.FocusAreas = make([]string, 0, len(projection.FocusAreas))
	for _, area := range projection.FocusAreas {
		out.FocusAreas = append(out.FocusAreas, string(area))
	}
	if sensitive.ContainsSecretLikeText(out.Mandate) {
		out.Mandate = ""
		out.Sources["working_agreement"] = agenthttp.PersonalAssistantContextSource{Status: "rejected", Reason: "secret_like_text"}
	} else if strings.TrimSpace(out.Mandate) == "" && len(out.FocusAreas) == 0 {
		out.Sources["working_agreement"] = agenthttp.PersonalAssistantContextSource{Status: "healthy_empty"}
	} else {
		out.Sources["working_agreement"] = agenthttp.PersonalAssistantContextSource{Status: "available"}
	}

	return out, nil
}

func (a personalAssistantContextAdapter) ResolvePersonalAssistantContext(ctx context.Context, userID string) (*agenthttp.PersonalAssistantWorkContext, error) {
	out, err := a.ResolvePersonalAssistantRelationship(ctx, userID)
	if err != nil || out == nil || !out.ReadyForWork() {
		return out, err
	}
	a.loadProfile(ctx, userID, out)
	a.loadMemory(ctx, userID, out)
	a.loadExternalMemory(out)
	return out, nil
}

// loadExternalMemory adds the profile-grade entries of the external memory
// mirror for the hired assistant, which this context only ever describes. A
// paused assistant reads none of it, as with reviewed global memory.
func (a personalAssistantContextAdapter) loadExternalMemory(out *agenthttp.PersonalAssistantWorkContext) {
	if a.external == nil {
		return
	}
	if out.State == string(personalassistant.APIStatePaused) {
		out.Sources["external_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "assistant_paused"}
		return
	}
	block := a.external.ContextBlock(workspace.MemoryPromptTokenBudget * 4)
	if strings.TrimSpace(block) == "" {
		out.Sources["external_memory"] = agenthttp.PersonalAssistantContextSource{Status: "healthy_empty"}
		return
	}
	if sensitive.ContainsSecretLikeText(block) {
		out.Sources["external_memory"] = agenthttp.PersonalAssistantContextSource{Status: "rejected", Reason: "secret_like_text"}
		return
	}
	out.ExternalMemory = block
	out.Sources["external_memory"] = agenthttp.PersonalAssistantContextSource{Status: "available"}
}

func (a personalAssistantContextAdapter) loadProfile(ctx context.Context, userID string, out *agenthttp.PersonalAssistantWorkContext) {
	if a.profiles == nil {
		out.Sources["user_profile"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "store_unavailable"}
		return
	}
	profile, err := a.profiles.Get(ctx, strings.TrimSpace(userID))
	if errors.Is(err, userprofile.ErrNotFound) {
		out.Sources["user_profile"] = agenthttp.PersonalAssistantContextSource{Status: "healthy_empty"}
		return
	}
	if err != nil {
		out.Sources["user_profile"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "read_failed"}
		return
	}
	rendered := userprofile.RenderUserProfileSection(profile)
	if sensitive.ContainsSecretLikeText(rendered) {
		out.Sources["user_profile"] = agenthttp.PersonalAssistantContextSource{Status: "rejected", Reason: "secret_like_text"}
		return
	}
	out.UserProfile = rendered
	status := "available"
	if strings.TrimSpace(rendered) == "" {
		status = "healthy_empty"
	}
	out.Sources["user_profile"] = agenthttp.PersonalAssistantContextSource{Status: status}
}

func (a personalAssistantContextAdapter) loadMemory(ctx context.Context, userID string, out *agenthttp.PersonalAssistantWorkContext) *personalassistant.MemoryProjection {
	resolver, ok := a.workspaces.(workspace.FolderResolver)
	if !ok || resolver == nil {
		out.Sources["personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "store_unavailable"}
		return nil
	}
	doc, err := workspace.NewMemoryStore(resolver).Read(out.HQWorkspaceID)
	if err != nil {
		out.Sources["personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "read_failed"}
		return nil
	}
	rendered := workspace.RenderMemoryPromptSection(doc, false)
	if sensitive.ContainsSecretLikeText(rendered) {
		out.Sources["personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "rejected", Reason: "secret_like_text"}
		return nil
	}
	// The generic renderer omits every managed marker. Only the relationship-
	// bound reader below may add a currently eligible, exact canonical revision.
	// Its failure never turns a suspended or forgotten sidecar revision into
	// ordinary memory or leaks raw source errors into the prompt.
	out.HQMemory = rendered
	status := "available"
	if strings.TrimSpace(rendered) == "" {
		status = "healthy_empty"
	}
	out.Sources["personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: status}
	if out.State == string(personalassistant.APIStatePaused) {
		out.Sources["reviewed_personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "assistant_paused"}
		return nil
	}
	if a.knowledge == nil {
		out.Sources["reviewed_personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "review_store_unavailable"}
		return nil
	}
	projection, err := a.knowledge.HomeProjection(ctx, userID, out.HQWorkspaceID, rendered)
	if err != nil || projection == nil {
		out.Sources["reviewed_personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "unavailable", Reason: "review_read_failed"}
		return nil
	}
	if projection.Section == "" {
		out.Sources["reviewed_personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "healthy_empty"}
		return projection
	}
	out.Sources["reviewed_personal_hq_memory"] = agenthttp.PersonalAssistantContextSource{Status: "available"}
	out.ApprovedMemory = projection.Section
	out.AllowsMemory = func(sendCtx context.Context, provider string) bool {
		if !a.knowledge.AllowsMemory(provider) {
			return false
		}
		// A multi-round request or an approval can outlive a fact. Withhold
		// the prepared section when its current projection has changed.
		current, err := a.knowledge.HomeProjection(sendCtx, userID, out.HQWorkspaceID, rendered)
		return err == nil && current != nil && current.Section == projection.Section && a.knowledge.AllowsMemory(provider)
	}
	return projection
}
