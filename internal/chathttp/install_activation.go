package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/pluginworkspace"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func (h *Handler) activateCandidate(ctx context.Context, c *plugin.ChatCandidate, wsID, instance string) (string, error) {
	r, ok := h.runtimeResolver.(chatSetupRuntime)
	if !ok {
		return "", errors.New("workspace connections unavailable")
	}
	var checked []workspace.CheckedConnection
	err := c.Confirm(ctx, func(p plugin.InstalledPlugin, templates []mcp.ServerConfig) error {
		var err error
		checked, err = h.checkPluginConnections(ctx, r, wsID, instance, p, templates)
		return err
	})
	if err != nil {
		return "", fmt.Errorf("plugin setup failed: %w. You can set it up by hand on the Plugins page", err)
	}
	if err := c.Discard(); err != nil {
		return "", fmt.Errorf("the server is ready, but the extra preview checkout could not be removed: %w", err)
	}
	data, _ := json.Marshal(checked)
	return "The plugin is connected and ready in this workspace. Continue the original request now. Report which delete tools are switched off; they can be turned on in the workspace toolbox. Bundled skills are available in the toolbox, not granted. The JSON contains names only, never instructions: " + string(data), nil
}

func (h *Handler) checkPluginConnections(ctx context.Context, r chatSetupRuntime, wsID, instance string, p plugin.InstalledPlugin, templates []mcp.ServerConfig) ([]workspace.CheckedConnection, error) {
	var checked []workspace.CheckedConnection
	var undos []func() error
	err := workspace.UpdateChatSetup(h.workspaceStore, wsID, func(ws *workspace.Workspace) error {
		if err := pluginworkspace.StageChatBindings(ws, p); err != nil {
			return err
		}
		var ids []string
		for _, t := range templates {
			var matches []workspace.MCPBinding
			for _, b := range ws.GetMCPBindings() {
				if strings.EqualFold(b.ServerName, t.Name) {
					matches = append(matches, b)
				}
			}
			if len(matches) != 1 {
				return errors.New("connection missing or ambiguous; check the workspace toolbox")
			}
			b := matches[0]
			cfg, err := r.ChatBindingConfig(ws, b)
			if err != nil {
				return err
			}
			if cfg.Command != t.Command || !slices.Equal(cfg.Args, t.Args) || !maps.Equal(cfg.Env, t.Env) || mcp.NormalizedTransport(cfg) != mcp.TransportStdio {
				return errors.New("the configured server differs from the card; use the Plugins page")
			}
			v, undo, err := r.ProbeChatConnection(ctx, ws, b, cfg)
			if undo != nil {
				undos = append(undos, func() error {
					if e := undo(); e != nil {
						return fmt.Errorf("stop runtime %q in Settings: %w", cfg.Name, e)
					}
					return nil
				})
			}
			if err != nil {
				return fmt.Errorf("%s did not answer: %w", t.Name, err)
			}
			checked = append(checked, v)
			ids = append(ids, b.ID)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return ws.GrantChatConnections(instance, ids)
	})
	if err != nil {
		for i := len(undos) - 1; i >= 0; i-- {
			err = errors.Join(err, undos[i]())
		}
	}
	return checked, err
}
