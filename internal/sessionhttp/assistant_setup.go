package sessionhttp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/store"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

// ReviewedTemplateRole is a bounded projection of the current effective role
// plan. It contains no prompt; ConfigDigest binds the complete effective
// definition that the strict creator will re-resolve at commit.
type ReviewedTemplateRole struct {
	RoleID          string
	Name            string
	Action          string
	Provider        string
	Model           string
	ReasoningEffort string
	ModelConfigured bool
	ConfigDigest    string
	Warning         string
}

type ReviewedTemplateCreationPlan struct {
	BlueprintID      string
	BlueprintVersion int
	BlueprintDigest  string
	PlanRevision     string
	Roles            []ReviewedTemplateRole
}

type AssistantSetupCreationDescriptor struct {
	OwnerUserID         string
	RunID               string
	OperationID         string
	ReviewDigest        string
	WorkspaceID         string
	ProfileProvenanceID string
	ConfigDigest        string
	// Exact edited build plans may create more than one profile. A per-name
	// digest keeps every marker bound to that profile's effective configuration.
	ProfileConfigDigests   map[string]string
	AssignedProfileDigests map[string]string
}

type ReviewedTemplateCreationRequest struct {
	// AnchorPath is a server-held, reviewed inbox folder, never a guessed root.
	// Empty preserves setup flows that have not selected a folder yet.
	AnchorPath string
	Name       string
	// FolderSlug is optional server-owned placement, never identity evidence.
	FolderSlug string
	Plan       ReviewedTemplateCreationPlan
	Descriptor AssistantSetupCreationDescriptor
	// Mission, when set, is the goal the user gave the hire. It is created as
	// the workspace goal through the same goal-at-create path as the Create
	// Workspace modal, in place of the blueprint's own. Empty keeps the
	// blueprint's goal.
	Mission string
}

type ReviewedTemplateCreationResult struct {
	WorkspaceID         string
	AgentInstanceID     string
	ProfileProvenanceID string
	ProfileStoreOrigin  string
	ProfileCreated      bool
	ConfigurationDigest string
}

// Typed refusals the reviewed creator returns before it writes anything. The
// assistant setup coordinator relies on them to call a refusal Failed rather
// than unproven, so they must never be returned after a write.
var (
	// ErrReviewedPlanUnsupported: the current built-in no longer resolves into a
	// supported one-role reviewed plan.
	ErrReviewedPlanUnsupported = errors.New("team plan is unavailable or unsupported")
)

type assistantSetupCreationContextKey struct{}

func withAssistantSetupCreation(ctx context.Context, descriptor AssistantSetupCreationDescriptor) context.Context {
	return context.WithValue(ctx, assistantSetupCreationContextKey{}, descriptor)
}

func assistantSetupCreationFromContext(ctx context.Context) (AssistantSetupCreationDescriptor, bool) {
	if ctx == nil {
		return AssistantSetupCreationDescriptor{}, false
	}
	descriptor, ok := ctx.Value(assistantSetupCreationContextKey{}).(AssistantSetupCreationDescriptor)
	if !ok || strings.TrimSpace(descriptor.RunID) == "" || strings.TrimSpace(descriptor.OperationID) == "" {
		return AssistantSetupCreationDescriptor{}, false
	}
	return descriptor, true
}

func (h *Handler) reviewSingleRole(tpl projecttemplates.Template) (ReviewedTemplateCreationPlan, error) {
	plan := h.buildTemplateAgentPlan(tpl)
	if plan.Revision == "" || len(plan.Agents) != 1 {
		return ReviewedTemplateCreationPlan{}, ErrReviewedPlanUnsupported
	}
	roleIDs := projecttemplates.AgentRoleIDs(tpl.Agents)
	item := plan.Agents[0]
	if item.Action != "create" && item.Action != "reuse" {
		return ReviewedTemplateCreationPlan{}, fmt.Errorf("%w: unsupported role action", ErrReviewedPlanUnsupported)
	}
	if item.Action == "create" {
		if statusReader, ok := h.agentStore.(interface{ RootStatus() store.AgentRootStatus }); ok && !statusReader.RootStatus().Available {
			return ReviewedTemplateCreationPlan{}, store.ErrAgentRootUnavailable
		}
	} else if originReader, ok := h.agentStore.(interface {
		AgentOrigin(string) (store.AgentOrigin, bool)
	}); ok {
		origin, found := originReader.AgentOrigin(item.Name)
		if !found || origin.Source != store.SourceRoster {
			return ReviewedTemplateCreationPlan{}, fmt.Errorf("agent %q is not an owned root profile", item.Name)
		}
	}
	blueprintDigest, err := digestJSON(tpl)
	if err != nil {
		return ReviewedTemplateCreationPlan{}, err
	}
	configDigest, err := digestTemplateAgent(tpl.Agents[0], item)
	if err != nil {
		return ReviewedTemplateCreationPlan{}, err
	}
	return ReviewedTemplateCreationPlan{
		BlueprintID: tpl.ID, BlueprintVersion: tpl.BuiltinVersion,
		BlueprintDigest: blueprintDigest, PlanRevision: plan.Revision,
		Roles: []ReviewedTemplateRole{{
			RoleID: roleIDs[0], Name: item.Name, Action: item.Action,
			Provider: item.Provider, Model: item.Model, ReasoningEffort: item.ReasoningEffort,
			ModelConfigured: strings.TrimSpace(item.Model) != "", ConfigDigest: configDigest,
			Warning: item.Warning,
		}},
	}, nil
}

func digestJSON(value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:]), nil
}

func digestTemplateAgent(spec projecttemplates.AgentSpec, item templateAgentPlanItem) (string, error) {
	return digestJSON(struct {
		Spec                                          projecttemplates.AgentSpec
		Provider, Model, ReasoningEffort, ModelSource string
	}{spec, item.Provider, item.Model, item.ReasoningEffort, item.ModelSource})
}

func (h *Handler) readReviewedWorkspace(id string) (*agentworkspace.Workspace, error) {
	if folders, ok := h.workspaceTaskStore.(interface {
		GetFolderWorkspace(string) (*agentworkspace.Workspace, error)
	}); ok {
		return folders.GetFolderWorkspace(id)
	}
	return h.workspaceTaskStore.Get(id)
}

func assistantSetupAgentProvenance(ctx context.Context, name string) *agent.AssistantSetupProvenance {
	descriptor, ok := assistantSetupCreationFromContext(ctx)
	if !ok {
		return nil
	}
	configDigest := descriptor.ConfigDigest
	if descriptor.ProfileConfigDigests != nil {
		var found bool
		configDigest, found = descriptor.ProfileConfigDigests[name]
		if !found {
			return nil
		}
	}
	return &agent.AssistantSetupProvenance{
		ID: descriptor.ProfileProvenanceID, RunID: descriptor.RunID,
		OperationID: descriptor.OperationID, ReviewDigest: descriptor.ReviewDigest,
		ConfigDigest: configDigest,
	}
}
