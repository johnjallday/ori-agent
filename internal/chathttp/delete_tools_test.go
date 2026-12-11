package chathttp

import (
	"github.com/johnjallday/ori-agent/internal/workspace"
	"testing"
)

func TestRequestForNotebookDeleteDoesNotSaveAPreviousAnswer(t *testing.T) {
	for _, q := range []string{"Use the New Notebook delete_item tool once.", "Delete the new note using Notebook."} {
		if detectWorkspaceNoteFallbackMode(q, "Previous answer") != workspaceNoteFallbackNone {
			t.Errorf("%q started a local note write", q)
		}
	}
}

func TestEnabledDeleteAlwaysAsksEvenWithReadOverride(t *testing.T) {
	for _, name := range []string{"delete_item", "clear_page"} {
		b := &workspace.MCPBinding{DeleteToolMode: workspace.DeleteToolsOptIn, Alias: "Notebook", ToolOverrides: map[string]workspace.SideEffect{name: workspace.SideEffectRead}}
		tool := &changingHints{mockPluginTool: mockPluginTool{name: name}, destructive: name == "clear_page"}
		direct, mark, del, err := chatCallPolicy(t.Context(), b, tool)
		if err == nil || direct || mark || !del {
			t.Fatal(name, direct, mark, del, err)
		}
		b.EnabledDeleteTools = []string{name}
		direct, mark, del, err = chatCallPolicy(t.Context(), b, tool)
		if err != nil || direct || mark || !del {
			t.Fatal(name, direct, mark, del, err)
		}
	}
}
