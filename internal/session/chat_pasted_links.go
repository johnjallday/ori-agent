package session

import "context"

// ChatPastedLinkStore is an installation-local receipt of the URL tokens in a
// person's actual chat input. It is not populated by transcript import or the
// ordinary session message API. A receipt authorizes preview only.
type ChatPastedLinkStore interface {
	RecordChatPastedLinks(context.Context, string, string, map[string]string) error
	ChatPastedLink(context.Context, string, string, string, string) (string, error)
}

func (h *hybridStore) RecordChatPastedLinks(ctx context.Context, sid, messageID string, links map[string]string) error {
	for key, address := range links {
		if _, err := h.sqlite.db.ExecContext(ctx, `INSERT OR IGNORE INTO chat_pasted_links(message_id,canonical,address) SELECT id,?,? FROM messages WHERE id=? AND session_id=? AND role='user' AND continuity_source_sequence IS NULL`, key, address, messageID, sid); err != nil {
			return err
		}
	}
	return nil
}

func (h *hybridStore) ChatPastedLink(ctx context.Context, sid, ws, agent, canonical string) (string, error) {
	var address string
	err := h.sqlite.db.QueryRowContext(ctx, `SELECT l.address FROM chat_pasted_links l JOIN messages m ON m.id=l.message_id JOIN sessions s ON s.id=m.session_id WHERE s.id=? AND s.workspace_id=? AND s.agent_name=? COLLATE NOCASE AND m.role='user' AND l.canonical=? ORDER BY m.created_at DESC LIMIT 1`, sid, ws, agent, canonical).Scan(&address)
	return address, err
}
