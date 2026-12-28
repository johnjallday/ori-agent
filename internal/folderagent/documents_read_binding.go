package folderagent

import (
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// DocumentsReadBinding verifies a live, single-root content grant for the lead.
// A listing pin or an interview alone cannot authorize a one-time read.
func DocumentsReadBinding(ws *workspace.Workspace, instance, path, binding string) string {
	access, restricted := ws.GetAgentMCPAccess(instance)
	for _, grant := range ws.GetMCPBindings() {
		if (binding != "" && binding != grant.ID) || !grant.Enabled || grant.ID == "" || grant.ServerName != "filesystem" || !grant.ToolAllowed("list_directory") || (!grant.ToolAllowed("read_file") && !grant.ToolAllowed("read_text_file")) || (restricted && !slices.Contains(access.EnabledBindingIDs, grant.ID)) {
			continue
		}
		var root string
		switch roots := grant.Config["roots"].(type) {
		case []any:
			if len(roots) == 1 {
				root, _ = roots[0].(string)
			}
		case []string:
			if len(roots) == 1 {
				root = roots[0]
			}
		}
		if root != "" && filepath.Clean(root) == filepath.Clean(path) {
			return grant.ID
		}
	}
	return ""
}
