package awayreview

import (
	"context"
	"encoding/json"
	"slices"
)

type ConnectionEdit struct {
	Proof  string `json:"proof"`
	Action string `json:"action"`
	Remove string `json:"remove,omitempty"`
}

// The durable identity is an ordered set of version-bound, cited members,
// independent of visit and result ordering. A form or workspace link is much
// narrower: it must still be the same report, grants and displayed fields.
func newConnection(review, code string, sources []ConnectionSource) Connection {
	var members, grants []string
	for _, item := range sources {
		members = append(members, item.member)
		grants = append(grants, item.grant)
	}
	stamp := digest(members)
	proof := digest(review, stamp, grants, sources)
	for i, item := range sources {
		sources[i].Ref = FileRef{Review: review, Row: item.file.Row, Stamp: digest(proof, item.file)}
	}
	return Connection{Reference: code, Sources: sources, stamp: stamp, Proof: proof}
}

func (s *Service) connectionChoices(ctx context.Context, owner string) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT stamp,choice FROM away_connections WHERE owner=?`, owner)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	choices := map[string]string{}
	for rows.Next() {
		var key, action string
		if err := rows.Scan(&key, &action); err != nil {
			return nil, err
		}
		choices[key] = action
	}
	return choices, rows.Err()
}

func (s *Service) decideConnection(ctx context.Context, owner string, run session, review string, edit ConnectionEdit) error {
	d, err := s.discovery(ctx, owner, run, review)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(d.Connections, func(card Connection) bool { return card.Proof == edit.Proof })
	if i < 0 {
		return ErrChanged
	}
	card := d.Connections[i]
	stamp, sources := card.stamp, card.Sources
	switch edit.Action {
	case "remove":
		j := slices.IndexFunc(sources, func(item ConnectionSource) bool { return item.Ref.Stamp == edit.Remove })
		if j < 0 {
			return ErrChanged
		}
		// Exclude just this version for this recipient and cited clue. The
		// remaining set has to qualify again; removal never confirms it.
		stamp, sources = sources[j].member, sources[j:j+1]
	case "confirm", "reject":
		if edit.Remove != "" || (card.Confirmed && edit.Action == "confirm") {
			return ErrChanged
		}
	default:
		return ErrChanged
	}
	// Rows are cleanup hints only. A recycled row ID conveys no authority.
	type hint struct {
		Key string `json:"key"`
		Row int64  `json:"row"`
	}
	var hints []hint
	for _, item := range sources {
		hints = append(hints, hint{item.Key, item.file.Row})
	}
	data, err := json.Marshal(hints)
	if err != nil {
		return err
	}
	// A second process can withdraw between projection and write. Check
	// every supporting grant (not just the member being removed) in the
	// write transaction, without holding it across folder or HQ lookups.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	checked := map[string]bool{}
	for _, item := range card.Sources {
		if checked[item.grant] {
			continue
		}
		var valid bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_sharing WHERE owner=? AND run=? AND key=? AND grant_id=?)`, owner, review, item.Key, item.grant).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return ErrChanged
		}
		checked[item.grant] = true
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO away_connections(owner,stamp,choice,members) VALUES(?,?,?,?)
	 ON CONFLICT(owner,stamp) DO UPDATE SET choice=excluded.choice, members=excluded.members`, owner, stamp, edit.Action, string(data))
	if err != nil {
		return err
	}
	return tx.Commit()
}

// A connection fragment cannot be stripped down into an ordinary finding
// link. Only after the whole card survives can inspect check the local file.
func (s *Service) connectionRef(ctx context.Context, owner string, run session, q FileRequest) (FileRef, error) {
	d, err := s.discovery(ctx, owner, run, q.Ref.Review)
	if err != nil {
		return FileRef{}, err
	}
	for _, card := range d.Connections {
		for _, item := range card.Sources {
			if item.Key == q.Key && item.workspace == q.Workspace && item.Ref == *q.Ref {
				return item.file, nil
			}
		}
	}
	return FileRef{}, ErrChanged
}
