package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) buildPreparationOwner(ctx context.Context) (string, error) {
	resolve := h.currentUserID
	if h.workspaceBuild != nil && h.workspaceBuild.CurrentUserID != nil {
		resolve = h.workspaceBuild.CurrentUserID
	}
	if resolve == nil {
		return userprofile.LocalUserID, nil
	}
	owner, err := resolve(ctx)
	if err != nil || strings.TrimSpace(owner) == "" {
		return "", errors.New("owner unavailable")
	}
	return strings.TrimSpace(owner), nil
}

func respondBuildPreparationError(w http.ResponseWriter, code, message string, status int, details map[string]any) {
	w.Header().Set("Cache-Control", "no-store")
	_ = orihttp.RespondAPIError(w, status, &orihttp.APIError{Code: code, Message: message, Details: details})
}

// An ordinary create naming an accepted build may not race/recreate its exact
// operation. Unknown/ordinary settled builds retain their legacy behavior.
func (h *Handler) refuseClaimedBuildCreate(ctx context.Context, id string) error {
	owner, err := h.buildPreparationOwner(ctx)
	if err != nil {
		return err
	}
	accepted, err := h.acceptedCreationForBuild(ctx, owner, id)
	if err != nil || accepted != "" {
		return errors.New("creation belongs to an accepted attached-source operation")
	}
	if h.workspaceBuild == nil {
		return nil
	}
	doc, err := h.workspaceBuild.Store.Read(ctx, owner)
	if err != nil {
		return err
	}
	if build := doc.Session(id); build != nil {
		if isReviewedJanitorBlueprint(build.Draft.TemplateID) {
			return errFilingRetired
		}
		op := creationOperationFrom(ctx)
		if build.Preparation != nil || (build.PlacementSource != nil && (op == nil || op.manager == nil)) {
			return errors.New("creation belongs to the reviewed folder draft")
		}
		if build.Folder != nil || build.Link != nil || build.SelectedStaffing != nil {
			var request createWorkspaceRequest
			if op == nil || json.Unmarshal([]byte(op.Request), &request) != nil || request.BuildReviewVersion < 1 {
				return errCreationBuildReviewRequired
			}
		}
	}
	return nil
}

func isReviewedJanitorBlueprint(id string) bool {
	return id == "file-janitor" || id == "downloads-janitor"
}

type buildPreparationMember struct {
	Name     string `json:"name"`
	Action   string `json:"action"`
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
}

type buildPreparationSummary struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Mission     string   `json:"mission"`
	ParentID    string   `json:"parent_id"`
	Color       string   `json:"color"`
	Tags        []string `json:"tags"`
}

func reviewedBuildProfileDigest(profile *agent.Agent) (string, error) {
	if profile == nil {
		return "", errors.New("profile unavailable")
	}
	return digestJSON([]any{profile.Settings, profile.Role, profile.Capabilities, profile.Appearance})
}

// Hash the actual attached roles and their effective definitions, excluding
// volatile runtime statistics/messages. No configuration text leaves this call.
func (h *Handler) preparedWorkspaceTeamDigest(ws *workspace.Workspace) (string, error) {
	profiles := map[string]any{}
	for _, instance := range ws.AgentInstances {
		profile, found := h.agentStore.GetAgent(instance.Name)
		if !found || profile == nil {
			return "", errors.New("team profile unavailable")
		}
		profiles[instance.Name] = []any{profile.Settings, profile.Role, profile.Capabilities, profile.Appearance}
	}
	instances := append([]workspace.AgentInstance(nil), ws.AgentInstances...)
	for i := range instances {
		// The folder mirror canonicalizes canvas node IDs during normal
		// creation. Layout identity is not a change to the reviewed team.
		instances[i].NodeID = ""
	}
	return digestJSON([]any{instances, profiles})
}
