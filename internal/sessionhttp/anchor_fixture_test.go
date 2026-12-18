package sessionhttp

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

func anchorTestHandler(t *testing.T) (*Handler, *agentstore.CompositeStore, agentworkspace.Store, func()) {
	t.Helper()
	handler, cleanup := createTestHandler(t)
	base := t.TempDir()
	root := filepath.Join(base, "Ori Workspaces")
	data := filepath.Join(base, "data")
	if err := os.MkdirAll(root, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(data, 0o750); err != nil {
		t.Fatal(err)
	}
	system, err := agentstore.NewFileStore(filepath.Join(data, "agents.json"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	agents, err := agentstore.NewCompositeStore(system, root, filepath.Join(data, "agent_state"), types.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	handler.SetAgentStore(agents)

	folders, err := agentworkspace.NewFileStore(root)
	if err != nil {
		t.Fatal(err)
	}
	handler.SetWorkspaceStore(folders)
	workspaces := agentworkspace.NewSyncStore(session.NewWorkspaceStoreAdapter(handler.store), folders)
	handler.SetWorkspaceTaskStore(workspaces)
	templates := filepath.Join("..", "projecttemplates", "starter")
	handler.SetTemplatesRootResolver(func() string { return templates })
	return handler, agents, workspaces, cleanup
}
