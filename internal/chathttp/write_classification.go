package chathttp

import (
	"context"
	"errors"
	"slices"

	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only explicit evidence grants direct execution. A name is never evidence;
// SuggestedSideEffect is a setup aid, not part of the dispatch decision.
func classifyChatTool(ctx context.Context, b *workspace.MCPBinding, t toolapi.Tool) (direct, mark bool) {
	direct, mark, _, err := chatCallPolicy(ctx, b, t)
	return err == nil && direct, err == nil && mark
}

func chatCallPolicy(ctx context.Context, b *workspace.MCPBinding, t toolapi.Tool) (direct, mark, canDelete bool, err error) {
	name := t.Definition().Name
	var read, destructive bool
	if hints, ok := t.(interface {
		CurrentReadHints(context.Context) (bool, bool, error)
	}); ok {
		ctx, cancel := context.WithTimeout(ctx, ToolExecutionTimeout)
		defer cancel()
		read, destructive, err = hints.CurrentReadHints(ctx)
	}
	canDelete = mcp.IsDeleteTool(name, read, destructive)
	if b != nil && b.DeleteToolMode == workspace.DeleteToolsOptIn {
		if err != nil {
			return false, false, false, errors.New("cannot verify this connection's current tools")
		}
		if canDelete {
			if !slices.Contains(b.EnabledDeleteTools, name) {
				label := b.Alias
				if label == "" {
					label = b.ServerName
				}
				return false, false, true, errors.New((mcp.OffTool{Tool: name, Connection: label}).Message())
			}
			return false, false, true, nil
		}
	}
	if b != nil && b.ToolOverrides[name] != "" {
		return b.ToolOverrides[name] == workspace.SideEffectRead, false, canDelete, nil
	}
	if err != nil || destructive {
		return false, false, canDelete, nil
	}
	if read {
		return true, false, false, nil
	}
	if b == nil {
		return false, false, canDelete, nil
	}
	if b.DefaultSideEffect != "" {
		return b.DefaultSideEffect == workspace.SideEffectRead, false, canDelete, nil
	}
	legacyFiles := b.Alias == workspace.WorkspaceFilesBindingAlias && b.ServerName == "filesystem"
	return false, !canDelete && !b.ManagedFiles && !legacyFiles, canDelete, nil
}

func (h *Handler) markChatRead(ctx context.Context, p *pendingWriteCard, c writeProposal) error {
	t, err := h.resolveApprovedCall(ctx, p, c)
	if err != nil {
		return err
	}
	wsID, server, id, ok := workspace.ParseRuntimeMCPServerName(c.runtime)
	if !ok || wsID != p.view.WorkspaceID {
		return errors.New("this connection cannot be marked")
	}
	return h.workspaceStore.Update(wsID, func(ws *workspace.Workspace) error {
		b, ok := ws.GetMCPBinding(id)
		if !ok || !b.Enabled || b.ServerName != server || !b.ToolAllowed(c.call.Tool) {
			return errors.New("connection changed; ask again")
		}
		if _, mark := classifyChatTool(ctx, b, t.Tool); !mark {
			return errors.New("this tool is no longer unclassified; ask again")
		}
		if b.ToolOverrides == nil {
			b.ToolOverrides = make(map[string]workspace.SideEffect)
		}
		b.ToolOverrides[c.call.Tool] = workspace.SideEffectRead
		b.ChatReadMarks = append(b.ChatReadMarks, c.call.Tool)
		return ws.UpsertMCPBinding(*b)
	})
}
