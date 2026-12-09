package session

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

// LeadMessageInput is one host-authored turn in a workspace lead's
// conversation, such as a Files folder proposal's request, answer or outcome.
// It is never an HTTP session or message input.
type LeadMessageInput struct {
	WorkspaceID string
	AgentName   string
	// SessionID is the conversation the turn belongs to, when one was bound
	// already; it is used only while it is still this agent's conversation in
	// this workspace.
	SessionID string
	Role      MessageRole
	Content   string
	// Title names a conversation created for the turn.
	Title string
}

const leadMessageMax = 16 << 10

// PostLeadMessage appends one message to the lead's conversation: SessionID
// when it is still the agent's in the workspace, else the agent's most
// recently used conversation there (the one the drawer opens), else a new
// one. It returns the conversation and the message. The message, the
// conversation's count and its search text change in one transaction.
func (h *hybridStore) PostLeadMessage(ctx context.Context, in LeadMessageInput) (string, string, error) {
	in.WorkspaceID, in.AgentName, in.SessionID = strings.TrimSpace(in.WorkspaceID), strings.TrimSpace(in.AgentName), strings.TrimSpace(in.SessionID)
	if in.WorkspaceID == "" || in.AgentName == "" || strings.TrimSpace(in.Content) == "" || len(in.Content) > leadMessageMax ||
		(in.Role != RoleUser && in.Role != RoleAssistant) {
		return "", "", ErrInvalidID
	}
	var sessionID, messageID string
	err := h.sqlite.db.InTransaction(ctx, func(tx *sql.Tx) error {
		var status string
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(status,'') FROM workspaces WHERE id=?`, in.WorkspaceID).Scan(&status); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrFolderReportUnavailable
			}
			return err
		}
		if status == "trashed" || status == "missing" {
			return ErrFolderReportUnavailable
		}
		now := time.Now().UTC()
		if in.SessionID != "" {
			err := tx.QueryRowContext(ctx, `SELECT id FROM sessions WHERE id=? AND workspace_id=? AND agent_name=? COLLATE NOCASE`,
				in.SessionID, in.WorkspaceID, in.AgentName).Scan(&sessionID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if sessionID == "" {
			err := tx.QueryRowContext(ctx, `SELECT id FROM sessions WHERE workspace_id=? AND agent_name=? COLLATE NOCASE
				ORDER BY updated_at DESC, created_at DESC LIMIT 1`, in.WorkspaceID, in.AgentName).Scan(&sessionID)
			if errors.Is(err, sql.ErrNoRows) {
				sessionID = uuid.NewString()
				title := strings.TrimSpace(in.Title)
				if title == "" {
					title = "Folder suggestions"
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO sessions(id,title,agent_name,workspace_id,message_count,created_at,updated_at) VALUES(?,?,?,?,0,?,?)`,
					sessionID, title, in.AgentName, in.WorkspaceID, now, now); err != nil {
					return err
				}
			} else if err != nil {
				return err
			}
		}
		var err error
		messageID, err = insertHostMessageAs(ctx, tx, sessionID, in.Role, in.Content, now)
		return err
	})
	if err != nil {
		return "", "", err
	}
	h.cache.Remove(sessionID)
	return sessionID, messageID, nil
}
