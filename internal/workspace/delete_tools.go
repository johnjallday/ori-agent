package workspace

import (
	"context"
	"errors"
	"slices"

	"github.com/johnjallday/ori-agent/internal/mcp"
)

type DeleteToolMode string

const (
	DeleteToolsOptIn       DeleteToolMode = "opt_in"
	DeleteToolsProvisioned DeleteToolMode = "provisioned"
)

func (b MCPBinding) deleteToolCandidate() bool {
	if b.DeleteToolMode == DeleteToolsProvisioned || b.DeleteToolMode == "" && b.ManagedFiles {
		return false
	}
	return b.IsRuntimeMCP()
}

// ResetImportedDeleteTools is used only when making new connections from an
// import. Source-device grants (including claims of exemption) are not local
// consent. Reopening a workspace never passes this boundary.
func ResetImportedDeleteTools(ws *Workspace) bool {
	changed := false
	for i := range ws.MCPBindings {
		b := &ws.MCPBindings[i]
		if b.IsRuntimeMCP() && (b.DeleteToolMode != DeleteToolsOptIn || len(b.EnabledDeleteTools) > 0) {
			b.DeleteToolMode = DeleteToolsOptIn
			b.EnabledDeleteTools = nil
			changed = true
		}
	}
	return changed
}

type bindingPolicySource struct {
	store                          Store
	workspaceID, bindingID, server string
}

func (s bindingPolicySource) CurrentDeletePolicy() (mcp.DeletePolicy, error) {
	if s.store == nil {
		return mcp.DeletePolicy{}, errors.New("workspace store unavailable")
	}
	ws, err := s.store.Get(s.workspaceID)
	if err != nil {
		return mcp.DeletePolicy{}, err
	}
	b, ok := ws.GetMCPBinding(s.bindingID)
	if !ok || !b.Enabled || b.ServerName != s.server {
		return mcp.DeletePolicy{}, errors.New("connection no longer available")
	}
	return mcp.DeletePolicy{Protected: b.deleteToolCandidate() && b.DeleteToolMode != "", Connection: firstNonEmpty(b.Alias, b.ServerName), Enabled: b.EnabledDeleteTools, ConnectionTools: b.AllowedTools}, nil
}

type deleteToolCatalog interface {
	DeleteToolNames(context.Context, *Workspace, MCPBinding) ([]string, error)
}

func (h *HTTPHandler) SetDeleteToolCatalog(c deleteToolCatalog) { h.deleteCatalog = c }
func (r *AgentRuntimeResolver) DeleteToolNames(ctx context.Context, ws *Workspace, b MCPBinding) ([]string, error) {
	reg, ok := r.mcpRegistry.(interface {
		GetServer(string) (*mcp.Server, error)
		StartServer(string) error
	})
	if !ok || !b.Enabled {
		return nil, errors.New("connection unavailable")
	}
	name, usable, err := r.materializeWorkspaceBinding(ws, b)
	if err != nil {
		return nil, err
	}
	if !usable {
		return nil, errors.New("connection unavailable")
	}
	s, err := reg.GetServer(name)
	if err != nil {
		return nil, err
	}
	if s.GetStatus() != mcp.StatusRunning {
		if err := reg.StartServer(name); err != nil && !isMCPServerAlreadyRunningError(err) {
			return nil, err
		}
	}
	return s.DeleteToolNames(ctx)
}

type WorkshopDeleteTool struct {
	Name        string   `json:"name"`
	On          bool     `json:"on"`
	MissingFrom []string `json:"missing_from,omitempty"`
}

func (h *HTTPHandler) addDeleteToolInventory(ctx context.Context, ws *Workspace, items []WorkshopItem) {
	for i := range items {
		item := &items[i]
		if item.Kind != WorkshopKindMCP {
			continue
		}
		b, ok := ws.GetMCPBinding(item.BindingID)
		if !ok || !b.deleteToolCandidate() {
			continue
		}
		item.LegacyDeleteTools = b.DeleteToolMode == ""
		if h.deleteCatalog == nil || !b.Enabled {
			item.DeleteToolsUnavailable = true
			continue
		}
		names, err := h.deleteCatalog.DeleteToolNames(ctx, ws, *b)
		if err != nil {
			item.DeleteToolsUnavailable = true
			continue
		}
		for _, name := range names {
			if b.ToolAllowed(name) {
				tool := WorkshopDeleteTool{Name: name, On: item.LegacyDeleteTools || slices.Contains(b.EnabledDeleteTools, name)}
				if tool.On && !item.LegacyDeleteTools {
					tool.MissingFrom = deleteToolMissingFrom(ws, b.ID, name)
				}
				item.DeleteTools = append(item.DeleteTools, tool)
			}
		}
	}
}
