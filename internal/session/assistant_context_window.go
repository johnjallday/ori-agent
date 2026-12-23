package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/foldercontext"
)

// One shared bounded canonical reader serves the smaller provider window and
// the larger display window. Its quotas are compiled host policy, not inputs.
// The provider window leaves cards out, except that a message card's row stands
// for whether the message went (WriteCard.transcriptLine).
func readContextWindow(ctx context.Context, tx *sql.Tx, id string, high int64, count, perMessage, runeLimit, metadataLimit int, display bool) ([]Message, int64, bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT rowid,id,role,substr(content,1,?),length(content)>?,created_at,continuity_source_sequence IS NOT NULL,folder_context_json,turn_context_json,CASE WHEN ? THEN write_card_json END,CASE WHEN ? THEN assistant_reads_json END FROM messages WHERE session_id=? AND (? OR write_card_json IS NULL OR json_type(write_card_json,'$.calls[0].message') IS NOT NULL) AND (role IN ('user','assistant') OR folder_context_json IS NOT NULL) ORDER BY rowid DESC LIMIT ?`, perMessage, perMessage, display, display, id, display, count*3)
	if err != nil {
		return nil, 0, false, err
	}
	defer func() { _ = rows.Close() }()
	var messages []Message
	low := high + 1
	exact, recentRunes, clipped := 0, 0, false
	for rows.Next() {
		var message Message
		var folder, turn, card, reads sql.NullString
		var row int64
		if err := rows.Scan(&row, &message.ID, &message.Role, &message.Content, &message.ContentTruncated, &message.CreatedAt, &message.Imported, &folder, &turn, &card, &reads); err != nil {
			return nil, 0, false, err
		}
		if reads.Valid && !message.Imported && message.Role == RoleAssistant {
			if err := json.Unmarshal([]byte(reads.String), &message.ServerReads); err != nil {
				return nil, 0, false, err
			}
		}
		if card.Valid && !message.Imported && message.Role == RoleAssistant {
			if receipt, err := decodeWriteCard(card.String); err == nil && receipt.ID == message.ID && receipt.SessionID == id {
				message.WriteCard = receipt
			}
		}
		if message.Role != RoleSystem {
			exact++
			size := utf8.RuneCountInString(message.Content)
			if exact > count || (exact > 1 && recentRunes+size > runeLimit) {
				break
			}
			recentRunes += size
			clipped = clipped || message.ContentTruncated
		}
		low = row
		if len(turn.String) <= metadataLimit {
			message.WorkspaceContext = assistantcontext.DecodeAttribution(turn.String)
			metadataLimit -= len(turn.String)
		}
		if folder.Valid && !message.Imported && len(folder.String) <= metadataLimit {
			var event foldercontext.Event
			if len(folder.String) > foldercontext.MaxEventBytes || json.Unmarshal([]byte(folder.String), &event) != nil || event.Validate() != nil {
				return nil, 0, false, foldercontext.ErrInvalid
			}
			message.FolderContext = &event
			metadataLimit -= len(folder.String)
		}
		messages = append(messages, message)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, false, err
	}
	_ = rows.Close()
	slices.Reverse(messages)
	latest, err := readContextFolderEvent(ctx, tx, id, "", "")
	if err != nil {
		return nil, 0, false, err
	}
	if latest != nil {
		found := false
		for i, message := range messages {
			if message.ID == latest.ID {
				messages[i] = *latest
				found = true
				break
			}
		}
		if !found {
			messages = append([]Message{*latest}, messages...)
		}
	}
	return messages, low, clipped, nil
}

type AssistantConversationDisplayStore interface {
	ReadAssistantConversationDisplay(context.Context, string, assistantcontext.SaveOwner) (*Session, bool, error)
}

func (h *hybridStore) ReadAssistantConversationDisplay(ctx context.Context, id string, owner assistantcontext.SaveOwner) (*Session, bool, error) {
	return h.sqlite.ReadAssistantConversationDisplay(ctx, id, owner)
}
func (s *SQLiteStore) ReadAssistantConversationDisplay(ctx context.Context, id string, owner assistantcontext.SaveOwner) (*Session, bool, error) {
	var sess Session
	var omitted bool
	err := s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		var err error
		sess, err = readContextOwner(ctx, tx, id, owner)
		if err != nil {
			return err
		}
		var high, low int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(rowid),0) FROM messages WHERE session_id=?`, id).Scan(&high); err != nil {
			return err
		}
		var clipped bool
		sess.Messages, low, clipped, err = readContextWindow(ctx, tx, id, high, 200, 100001, 240000, 8000000, true)
		if err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM messages WHERE session_id=? AND rowid<? AND role IN ('user','assistant'))`, id, low).Scan(&omitted); err != nil {
			return err
		}
		for i, m := range sess.Messages {
			if c := m.WriteCard; c != nil && (c.WorkspaceID != owner.WorkspaceID || c.Agent != owner.AgentName) {
				sess.Messages[i].WriteCard = nil
			}
		}
		omitted = omitted || clipped
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return &sess, omitted, nil
}
