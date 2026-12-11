package workspace

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/mcp"
)

// ChatBindingConfig uses the global template store, never the runtime registry.
// The result includes environment/configuration used for equality at the press;
// it is not display data and must not be logged or serialized to the browser.
func (r *AgentRuntimeResolver) ChatBindingConfig(ws *Workspace, b MCPBinding) (mcp.ServerConfig, error) {
	if !b.Enabled || !b.IsRuntimeMCP() || strings.Contains(b.ServerName, ":") || r.mcpConfigManager == nil {
		return mcp.ServerConfig{}, errors.New("not an available server template")
	}
	t, err := r.mcpConfigManager.GetServer(b.ServerName)
	if err != nil || t == nil || t.Name != b.ServerName {
		return mcp.ServerConfig{}, errors.New("that server is not set up in Ori")
	}
	return r.bindingConfig(ws.ID, b, liveLinkedFolderRoots(ws.DirectoryReferences, b), *t)
}

type CheckedConnection struct {
	Server string   `json:"server"`
	Tools  []string `json:"tools"`
	Off    []string `json:"delete_tools_off"`
}

// ProbeChatConnection starts exactly the reviewed workspace runtime and reads
// live metadata without issuing any tool call or giving an agent access. The
// caller owns undo even on error; it may remove only a runtime this probe made.
func (r *AgentRuntimeResolver) ProbeChatConnection(ctx context.Context, ws *Workspace, b MCPBinding, pinned mcp.ServerConfig) (CheckedConnection, func() error, error) {
	out := CheckedConnection{Server: b.ServerName}
	cfg, err := r.ChatBindingConfig(ws, b)
	if err != nil || !reflect.DeepEqual(cfg, pinned) {
		return out, nil, errors.New("server configuration changed; ask for a new card")
	}
	reg, ok := r.mcpRegistry.(interface {
		AddServer(mcp.ServerConfig) error
		GetServer(string) (*mcp.Server, error)
		RemoveServer(string) error
	})
	if !ok {
		return out, nil, errors.New("runtime registry unavailable")
	}
	s, err := reg.GetServer(cfg.Name)
	var undo func() error
	if err != nil {
		if err = reg.AddServer(cfg); err != nil {
			return out, nil, err
		}
		undo = func() error { return reg.RemoveServer(cfg.Name) }
		s, err = reg.GetServer(cfg.Name)
		if err != nil {
			return out, undo, err
		}
	} else if !reflect.DeepEqual(s.GetConfig(), cfg) {
		return out, nil, errors.New("runtime configuration changed; ask for a new card")
	}
	if s.GetStatus() != mcp.StatusRunning {
		if undo == nil {
			undo = s.Stop
		}
		if err = s.StartContext(ctx); err != nil {
			return out, undo, err
		}
	}
	names, deletes, err := s.LiveToolNames(ctx)
	if err != nil {
		return out, undo, err
	}
	if len(names) == 0 {
		return out, undo, errors.New("server returned no tools")
	}
	for _, name := range names {
		if b.ToolAllowed(name) {
			if b.DeleteToolMode == DeleteToolsOptIn && slices.Contains(deletes, name) && !slices.Contains(b.EnabledDeleteTools, name) {
				out.Off = append(out.Off, name)
			} else {
				out.Tools = append(out.Tools, name)
			}
		}
	}
	return out, undo, nil
}
