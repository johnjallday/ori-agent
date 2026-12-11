package chathttp

import (
	"github.com/johnjallday/ori-agent/internal/workspace"
	"testing"
)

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
