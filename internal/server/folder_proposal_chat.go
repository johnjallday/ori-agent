package server

import (
	"context"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// leadMessageStore is the session store's part that posts a Files folder
// proposal's turns into the workspace lead's conversation.
type leadMessageStore interface {
	PostLeadMessage(context.Context, session.LeadMessageInput) (string, string, error)
}

type folderProposalChat struct{ store leadMessageStore }

// newFolderProposalChat is nil when the session store cannot hold the turns;
// the proposal then works in Files without its card.
func newFolderProposalChat(store any) workspace.FolderProposalChat {
	posts, ok := store.(leadMessageStore)
	if !ok || posts == nil {
		return nil
	}
	return folderProposalChat{store: posts}
}

func (c folderProposalChat) Post(ctx context.Context, workspaceID, lead, sessionID, role, content string) (string, string, error) {
	return c.store.PostLeadMessage(ctx, session.LeadMessageInput{
		WorkspaceID: workspaceID, AgentName: lead, SessionID: sessionID,
		Role: session.MessageRole(role), Content: content, Title: "Folder suggestions",
	})
}
