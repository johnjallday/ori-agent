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

// The states of a card with a message, beside Waiting, Running, Expired and
// "Not run" (withdrawn), which it shares with the other kinds.
const (
	MessageSent    = "Sent"
	MessageNotSent = "Not sent"
	MessageUnknown = "Unknown"
)

// What a card offers beside Send after a press that did not send.
const (
	MessageFixOpen    = "open"
	MessageFixUnlock  = "unlock"
	MessageFixStation = "station"
)

// MessageUnclear is what a card says when Ori cannot know how a send ended.
const MessageUnclear = "Ori could not tell whether it was sent. Look in Beeper."

// MessageCard is one message to one person, written out for the person to
// change and send. Every part is Ori's own record; the page may send back only
// Text and which of People it goes to. It holds none of Beeper's IDs.
type MessageCard struct {
	// Asked is the name that was looked for.
	Asked  string          `json:"asked,omitempty"`
	People []MessagePerson `json:"people"`
	// Partial is true when older chats were not looked at.
	Partial bool `json:"partial,omitempty"`
	// Person is the Key of who it goes to; empty until one of several is picked.
	Person  string `json:"person,omitempty"`
	Text    string `json:"text"`
	MaxText int    `json:"max_text"`
	// AsksBeeper is true when the next Send opens Beeper's own page first. It
	// tells the page to open a tab with the press; it decides nothing.
	AsksBeeper bool `json:"asks_beeper,omitempty"`
	// Asking is true while a pressed message waits for the yes on that page.
	Asking bool `json:"asking,omitempty"`
	// Fix names what helps after a press that did not send: MessageFixOpen,
	// MessageFixUnlock or MessageFixStation.
	Fix string `json:"fix,omitempty"`
	// Station is the address of the Contacts station.
	Station string `json:"station,omitempty"`
	// Line is Ori's own words on how the last press ended.
	Line string `json:"line,omitempty"`
}

// MessagePerson is one person as the card shows them. Key means something only
// on this card.
type MessagePerson struct {
	Key        string     `json:"key"`
	Name       string     `json:"name"`
	App        string     `json:"app"`
	LastTalked *time.Time `json:"last_talked,omitempty"`
}

// Message returns the card's message, or nil for every other kind of card.
func (c *WriteCard) Message() *MessageCard {
	if c == nil || len(c.Calls) != 1 {
		return nil
	}
	return c.Calls[0].Message
}

// transcriptLine is what later turns of the conversation hear of a card. For a
// message that is whether it went, never to whom or what it said. While a send
// is under way the line already says that Ori cannot tell, so it is still true
// if Ori stops there.
func (c *WriteCard) transcriptLine() string {
	if c.Message() == nil {
		return "Connected tool request"
	}
	switch c.State {
	case MessageSent:
		return "Ori's card: the message was sent."
	case "Running", MessageUnknown:
		return "Ori's card: Ori could not tell whether the message was sent."
	default:
		return "Ori's card: the message was not sent."
	}
}

type WriteCardCall struct {
	Message    *MessageCard     `json:"message,omitempty"`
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
		if message := record.Message(); message != nil {
			message.Line, message.Fix, message.Asking = "", "", false
			if inFlight {
				record.State, record.Notice, message.Line = MessageUnknown, "", MessageUnclear
			}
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
			if _, err := tx.ExecContext(ctx, `INSERT INTO messages(id,session_id,role,content,created_at,tokens_used) VALUES(?,?,'assistant',?,?,0)`, card.ID, card.SessionID, card.transcriptLine(), now); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE sessions SET message_count=message_count+1,updated_at=? WHERE id=?`, now, card.SessionID); err != nil {
				return err
			}
		}
		result, err := tx.ExecContext(ctx, `UPDATE messages SET write_card_json=?,content=? WHERE id=? AND session_id=? AND role='assistant' AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND workspace_id=? AND agent_name=? COLLATE NOCASE)`, string(data), card.transcriptLine(), card.ID, card.SessionID, card.SessionID, card.WorkspaceID, card.Agent)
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
