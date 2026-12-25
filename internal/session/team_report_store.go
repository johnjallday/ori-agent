package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// Who put a team report's offers in order.
const (
	PickedByOri       = "ori"
	PickedInstead     = "instead" // by Ori, after the assistant was asked and did not
	PickedByAssistant = "assistant"
)

// TeamPick is one offer the report puts first: a place and the kind of offer.
// What it says and does is read from the place's own report each time.
type TeamPick struct {
	WorkspaceID string `json:"workspace_id"`
	Kind        string `json:"kind"`
}

// TeamReport is the assistant's message about what the team found.
type TeamReport struct {
	SessionID string
	MessageID string
	Picks     []TeamPick
	// Folded is what else the team offered when the message was made.
	Folded   []TeamPick
	PickedBy string
	MadeAt   time.Time
	SeenAt   *time.Time
}

// TeamReportInput is host-authored, never a request's words.
type TeamReportInput struct {
	Owner, HQ, Agent string
	// Title names the conversation made for the first report.
	Title    string
	Content  string
	Picks    []TeamPick
	Folded   []TeamPick
	PickedBy string
}

// ErrNoTeamReport is a line without a report, or one whose message was deleted
// with its conversation.
var ErrNoTeamReport = errors.New("no team report")

// ErrTeamReportDeleted is the ErrNoTeamReport of a message that was written and
// then deleted, so nothing is owed.
var ErrTeamReportDeleted = fmt.Errorf("%w: its message was deleted", ErrNoTeamReport)

// TeamReportStore keeps one report for each person and Personal HQ.
type TeamReportStore interface {
	PostTeamReport(ctx context.Context, in TeamReportInput) (TeamReport, error)
	TeamReport(ctx context.Context, owner, hq string) (TeamReport, error)
	SeeTeamReport(ctx context.Context, owner, hq, messageID string) error
}

var _ TeamReportStore = (*hybridStore)(nil)

// PostTeamReport puts the message in the reports' own conversation with the
// assistant, made when there is none, and points the one report of this HQ at
// it, unread. An earlier message stays as text.
func (h *hybridStore) PostTeamReport(ctx context.Context, in TeamReportInput) (TeamReport, error) {
	if in.Owner == "" || in.HQ == "" || in.Agent == "" || in.Content == "" || in.PickedBy == "" {
		return TeamReport{}, ErrInvalidID
	}
	if in.Picks == nil {
		in.Picks = []TeamPick{}
	}
	if in.Folded == nil {
		in.Folded = []TeamPick{}
	}
	picks, err := json.Marshal(in.Picks)
	if err != nil {
		return TeamReport{}, err
	}
	folded, err := json.Marshal(in.Folded)
	if err != nil {
		return TeamReport{}, err
	}
	now := time.Now().UTC()
	out := TeamReport{Picks: in.Picks, Folded: in.Folded, PickedBy: in.PickedBy, MadeAt: now}
	err = h.sqlite.db.InTransaction(ctx, func(tx *sql.Tx) error {
		var status string
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(status,'') FROM workspaces WHERE id=?`, in.HQ).Scan(&status); err != nil {
			return err
		}
		if status == "trashed" || status == "missing" {
			return ErrNoTeamReport
		}
		err := tx.QueryRowContext(ctx, `SELECT s.id FROM everyday_look_reports r JOIN sessions s ON s.id=r.session_id
			WHERE r.owner_id=? AND r.hq_id=? AND s.workspace_id=r.hq_id AND s.agent_name=? COLLATE NOCASE`,
			in.Owner, in.HQ, in.Agent).Scan(&out.SessionID)
		if errors.Is(err, sql.ErrNoRows) {
			out.SessionID = uuid.NewString()
			_, err = tx.ExecContext(ctx, `INSERT INTO sessions(id,title,agent_name,workspace_id,message_count,created_at,updated_at) VALUES(?,?,?,?,0,?,?)`,
				out.SessionID, in.Title, in.Agent, in.HQ, now, now)
		}
		if err != nil {
			return err
		}
		if out.MessageID, err = insertHostMessage(ctx, tx, out.SessionID, in.Content, now); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO everyday_look_reports(owner_id,hq_id,session_id,message_id,picks,folded,picked_by,made_at) VALUES(?,?,?,?,?,?,?,?)
			ON CONFLICT(owner_id,hq_id) DO UPDATE SET session_id=excluded.session_id, message_id=excluded.message_id,
			picks=excluded.picks, folded=excluded.folded, picked_by=excluded.picked_by, made_at=excluded.made_at, seen_at=NULL`,
			in.Owner, in.HQ, out.SessionID, out.MessageID, string(picks), string(folded), in.PickedBy, now)
		return err
	})
	if err != nil {
		return TeamReport{}, err
	}
	h.cache.Remove(out.SessionID)
	return out, nil
}

// TeamReport is this HQ's report while its message is still there to read.
func (h *hybridStore) TeamReport(ctx context.Context, owner, hq string) (TeamReport, error) {
	var out TeamReport
	var picks, folded string
	var seen sql.NullTime
	err := h.sqlite.db.QueryRowContext(ctx, `SELECT r.session_id,r.message_id,r.picks,r.folded,r.picked_by,r.made_at,r.seen_at
		FROM everyday_look_reports r
		JOIN messages m ON m.id=r.message_id AND m.session_id=r.session_id AND m.role='assistant'
		JOIN sessions s ON s.id=r.session_id AND s.workspace_id=r.hq_id
		WHERE r.owner_id=? AND r.hq_id=?`, owner, hq).Scan(&out.SessionID, &out.MessageID, &picks, &folded, &out.PickedBy, &out.MadeAt, &seen)
	if errors.Is(err, sql.ErrNoRows) {
		var written bool
		if err := h.sqlite.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM everyday_look_reports
			WHERE owner_id=? AND hq_id=? AND message_id<>'')`, owner, hq).Scan(&written); err != nil {
			return TeamReport{}, err
		}
		if written {
			return TeamReport{}, ErrTeamReportDeleted
		}
		return TeamReport{}, ErrNoTeamReport
	}
	if err != nil {
		return TeamReport{}, err
	}
	if seen.Valid {
		out.SeenAt = &seen.Time
	}
	if err := json.Unmarshal([]byte(picks), &out.Picks); err != nil {
		return TeamReport{}, err
	}
	if err := json.Unmarshal([]byte(folded), &out.Folded); err != nil {
		return TeamReport{}, err
	}
	return out, nil
}

// SeeTeamReport marks one exact message read. A message that is no longer the
// report changes nothing.
func (h *hybridStore) SeeTeamReport(ctx context.Context, owner, hq, messageID string) error {
	_, err := h.sqlite.db.ExecContext(ctx, `UPDATE everyday_look_reports SET seen_at=COALESCE(seen_at,?)
		WHERE owner_id=? AND hq_id=? AND message_id=? AND message_id<>''`, time.Now().UTC(), owner, hq, messageID)
	return err
}
