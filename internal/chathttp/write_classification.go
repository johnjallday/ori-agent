package chathttp

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only explicit evidence grants direct execution. A name is never evidence;
// SuggestedSideEffect is a setup aid, not part of the dispatch decision.
func classifyChatTool(ctx context.Context, b *workspace.MCPBinding, t toolapi.Tool) (direct, mark bool) {
	name := t.Definition().Name
	if b != nil && b.ToolOverrides[name] != "" {
		return b.ToolOverrides[name] == workspace.SideEffectRead, false
	}
	if hints, ok := t.(interface {
		CurrentReadHints(context.Context) (bool, bool, error)
	}); ok {
		ctx, cancel := context.WithTimeout(ctx, ToolExecutionTimeout)
		defer cancel()
		read, destructive, err := hints.CurrentReadHints(ctx)
		if err != nil || destructive {
			return false, false
		}
		if read {
			return true, false
		}
	}
	if b == nil {
		return false, false
	}
	if b.DefaultSideEffect != "" {
		return b.DefaultSideEffect == workspace.SideEffectRead, false
	}
	legacyFiles := b.Alias == workspace.WorkspaceFilesBindingAlias && b.ServerName == "filesystem"
	return false, !b.ManagedFiles && !legacyFiles
}

func (h *Handler) markChatRead(ctx context.Context, p *pendingWriteCard, c writeProposal) error {
	t, err := h.resolveApprovedCall(p, c)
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
