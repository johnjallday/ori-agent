package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
)

// WriteCard is a local display receipt, not a queue. Executable continuations
// live only in chathttp. Copies of this structure cannot authorize a call.
type WriteCard struct {
	ServerReads []ServerRead    `json:"server_reads,omitempty"` // reads already made before this pause, never proposals
	ID          string          `json:"id"`
	SessionID   string          `json:"session_id"`
	WorkspaceID string          `json:"workspace_id"`
	Agent       string          `json:"agent"`
	State       string          `json:"state"`
	Calls       []WriteCardCall `json:"calls"`
	Notice      string          `json:"notice,omitempty"`
}

// SetupDisclosure contains only host-authored display data, never a runnable
// payload, environment values, or an authorization to install or connect.
type SetupDisclosure struct {
	Action      string   `json:"action"`
	Name        string   `json:"name"`
	Workspace   string   `json:"workspace"`
	Source      string   `json:"source"`
	Version     string   `json:"version,omitempty"`
	IconPNG     string   `json:"icon_png,omitempty"`
	Reviewed    bool     `json:"reviewed,omitempty"`
	Installed   bool     `json:"installed,omitempty"`
	Commands    []string `json:"commands"`
	Skills      []string `json:"skills,omitempty"`
	Unsupported []string `json:"unsupported,omitempty"`
	Warnings    []string `json:"warnings,omitempty"`
}

type WriteCardCall struct {
	Setup      *SetupDisclosure `json:"setup,omitempty"`
	CanDelete  bool             `json:"can_delete,omitempty"`
	Connection string           `json:"connection"`
	Tool       string           `json:"tool"`
	Arguments  string           `json:"arguments"`
	State      string           `json:"state"`
	Error      string           `json:"error,omitempty"`
	ReadChoice string           `json:"read_choice,omitempty"`
	Locations  []string         `json:"locations,omitempty"`
}

// Tie unfinished receipts to this process, so history reads after a restart
// never display buttons for a continuation which no longer exists.
var writeCardProcess = uuid.NewString()

type storedWriteCard struct {
	WriteCard
	Process string `json:"process"`
}

func decodeWriteCard(raw string) (*WriteCard, error) {
	var record storedWriteCard
	if err := json.Unmarshal([]byte(raw), &record); err != nil {
		return nil, err
	}
	if record.Process != writeCardProcess && (record.State == "Waiting" || record.State == "Running") {
		inFlight := record.State == "Running"
		record.State = "Expired"
		record.Notice = "This request expired. Ask again."
		for i := range record.Calls {
			if record.Calls[i].State == "Waiting" {
				record.Calls[i].State = "Not run"
				if inFlight {
					record.Calls[i].State = "Outcome unknown"
				}
			}
			record.Calls[i].ReadChoice = ""
		}
	}
	return &record.WriteCard, nil
}

type WriteCardStore interface {
	SaveWriteCard(context.Context, WriteCard, bool) error
	ReadWriteCard(context.Context, string, string) (*WriteCard, error)
}

// A host-authored message and its display data appear together. Verify the
// conversation binding even on updates (sessions can be moved or reassigned).
func (h *hybridStore) SaveWriteCard(ctx context.Context, card WriteCard, create bool) error {
	data, err := json.Marshal(storedWriteCard{card, writeCardProcess})
	if err != nil {
		return err
	}
	err = h.sqlite.db.InTransaction(ctx, func(tx *sql.Tx) error {
		if create {
			now := time.Now().UTC()
			const content = "Connected tool request"
			if _, err := tx.ExecContext(ctx, `INSERT INTO messages(id,session_id,role,content,created_at,tokens_used) VALUES(?,?,'assistant',?,?,0)`, card.ID, card.SessionID, content, now); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE sessions SET message_count=message_count+1,updated_at=? WHERE id=?`, now, card.SessionID); err != nil {
				return err
			}
		}
		result, err := tx.ExecContext(ctx, `UPDATE messages SET write_card_json=? WHERE id=? AND session_id=? AND role='assistant' AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND workspace_id=? AND agent_name=? COLLATE NOCASE)`, string(data), card.ID, card.SessionID, card.SessionID, card.WorkspaceID, card.Agent)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrMessageNotFound
		}
		return nil
	})
	if err == nil {
		h.cache.Remove(card.SessionID)
	}
	return err
}

func (h *hybridStore) ReadWriteCard(ctx context.Context, sessionID, id string) (*WriteCard, error) {
	var raw string
	err := h.sqlite.db.QueryRowContext(ctx, `SELECT m.write_card_json FROM messages m JOIN sessions s ON s.id=m.session_id WHERE m.id=? AND m.session_id=? AND m.write_card_json IS NOT NULL AND s.workspace_id=json_extract(m.write_card_json,'$.workspace_id') AND s.agent_name=json_extract(m.write_card_json,'$.agent') COLLATE NOCASE`, id, sessionID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrMessageNotFound
	}
	if err != nil {
		return nil, err
	}
	return decodeWriteCard(raw)
}
