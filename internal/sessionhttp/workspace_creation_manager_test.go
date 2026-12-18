package sessionhttp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/store"
)

func TestFolderManagerBindingRechecksReviewedDefinitionUnderGuard(t *testing.T) {
	h, cleanup := createTestHandler(t)
	defer cleanup()
	if err := h.agentStore.CreateAgent("Saved", nil); err != nil {
		t.Fatal(err)
	}
	profile, _ := h.agentStore.GetAgent("Saved")
	digest, err := reviewedBuildProfileDigest(profile)
	if err != nil {
		t.Fatal(err)
	}
	op := &workspaceCreationOperation{manager: &folderManagerReview{savedDigest: digest, member: buildPreparationMember{Name: "Saved"}}}
	ctx := context.WithValue(t.Context(), creationOperationContextKey{}, op)
	if _, err := store.MutateDefinition(h.agentStore, "Saved", func(a *agent.Agent) error {
		a.Settings.SystemPrompt = "Different from the reviewed definition"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ws := &session.Workspace{Name: "Review", AgentInstances: []session.AgentInstance{{Name: "Saved"}}}
	if err := h.createWorkspaceWithStaffing(ctx, ws, nil, "", nil); !errors.Is(err, errStaffingReviewChanged) {
		t.Fatalf("assigned changed definition: %v", err)
	}
	if rows, err := h.store.ListWorkspaces(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("created workspace with stale consent: %v %v", rows, err)
	}
}

func TestFolderManagerAnchorRefusesMetadataWithoutReadingIdentity(t *testing.T) {
	h, _, _, cleanup := templateTestEnv(t)
	defer cleanup()
	root := canonicalAnchorTestDir(t)
	name := filepath.Join(root, "workspace.json")
	if err := os.WriteFile(name, []byte(`{"id":"private","name":"Not consented"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(t.Context(), creationOperationContextKey{}, &workspaceCreationOperation{manager: &folderManagerReview{}})
	if _, err := h.validateCreationAnchor(ctx, root, ""); err == nil || err.Code != "anchor_contains_workspace" || err.Duplicate != nil {
		t.Fatalf("link-only validation read identity: %v", err)
	}
	if _, err := h.validateAnchorPath(root, ""); err == nil || err.Duplicate == nil {
		t.Fatal("ordinary anchor lost its existing workspace warning")
	}
	external := filepath.Join(canonicalAnchorTestDir(t), "private.json")
	if err := os.Rename(name, external); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(external, name); err != nil {
		t.Fatal(err)
	}
	if _, err := h.validateAnchorPath(root, ""); err == nil || err.Duplicate != nil {
		t.Fatal("anchor followed a metadata symlink")
	}
}
