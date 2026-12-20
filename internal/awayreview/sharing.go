package awayreview

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
)

// Assistant is the verified relationship, not a model or a chat recipient.
type Assistant struct{ ID, HQ, Instance, Name string }

func digest(parts ...any) string {
	data, _ := json.Marshal(parts)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func (s *Service) recipient(ctx context.Context, owner string) (string, string) {
	if s.host.Assistant != nil {
		a := s.host.Assistant(ctx, owner)
		if a.ID != "" && a.HQ != "" && a.Instance != "" && a.Name != "" {
			return a.Name, digest(owner, a.ID, a.HQ, a.Instance)
		}
	}
	return "", ""
}

// A grant always includes the labeled reference. Neither optional field is
// an alternative matching key. A missing grant is off, even on a reused file.
type SharedFields struct {
	Category bool `json:"category"`
	Filename bool `json:"filename"`
}

type Sharing struct {
	Proof string                  `json:"proof"`
	Add   map[string]SharedFields `json:"add"`
}

type Discovery struct {
	epoch       string
	Connections []Connection            `json:"connections,omitempty"`
	Assistant   string                  `json:"assistant,omitempty"`
	Proof       string                  `json:"proof,omitempty"`
	Eligible    []string                `json:"eligible,omitempty"`
	Workspaces  map[string]string       `json:"workspaces,omitempty"`
	Shared      map[string]SharedFields `json:"shared,omitempty"`
	Withdraw    []string                `json:"withdraw,omitempty"`
}

type participant struct {
	folder Folder
	latest string
	grant  string
}

// Serialize changes to sharing across processes, including a withdrawal
// or depth cut when there weren't any grants to delete. The first write in
// the transaction must still see the epoch that the owner reviewed.
func advanceEpoch(ctx context.Context, tx *sql.Tx, owner string, expected *string) error {
	return changedOne(tx.ExecContext(ctx, `INSERT INTO away_epochs(owner,stamp)
	 SELECT ?,? WHERE ? IS NULL OR coalesce((SELECT stamp FROM away_epochs WHERE owner=?),'')=?
	 ON CONFLICT(owner) DO UPDATE SET stamp=excluded.stamp`, owner, uuid.NewString(), expected, owner, expected))
}

func (s *Service) epoch(ctx context.Context, owner string) (string, error) {
	var stamp string
	err := s.db.QueryRowContext(ctx, `SELECT coalesce((SELECT stamp FROM away_epochs WHERE owner=?),'')`, owner).Scan(&stamp)
	return stamp, err
}

// Reconstruct the offer even for a stale form. An archived proof alone is
// insufficient: a later shallow selection or a changed seat closes access.
func (s *Service) sharingOptions(ctx context.Context, owner string, live session, review string) (*Discovery, []participant, string, error) {
	epoch, err := s.epoch(ctx, owner)
	if err != nil {
		return nil, nil, "", err
	}
	d := &Discovery{epoch: epoch, Shared: map[string]SharedFields{}, Workspaces: map[string]string{}}
	for _, key := range keys {
		var anyGrant bool
		err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_sharing WHERE owner=? AND key=?)`, owner, key).Scan(&anyGrant)
		if err != nil {
			return nil, nil, "", err
		}
		if anyGrant {
			d.Withdraw = append(d.Withdraw, key)
		}
	}
	name, recipient := s.recipient(ctx, owner)
	d.Assistant = name
	if recipient == "" || review == "" {
		return d, nil, "", nil
	}
	var raw string
	err = s.db.QueryRowContext(ctx, `SELECT folders FROM away_history WHERE owner=? AND run=?`, owner, review).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return d, nil, "", nil // still running; no published report yet
	}
	if err != nil {
		return nil, nil, "", err
	}
	var saved []Folder
	if err := json.Unmarshal([]byte(raw), &saved); err != nil {
		return nil, nil, "", err
	}
	var participants []participant
	var bindings []string
	for _, visit := range saved {
		if !visit.Contents || visit.Problem != "" || visit.Progress == nil || !slices.Contains(keys, visit.Key) {
			continue
		}
		f := s.offer(ctx, owner, visit.Key)
		if f.Problem != "" || f.Proof != visit.Proof {
			continue
		}
		last, err := s.latest(ctx, owner, live, &f)
		if errors.Is(err, ErrChanged) {
			continue
		}
		if err != nil {
			return nil, nil, "", err
		}
		if last.ID == "" || !f.Contents || f.Problem != "" {
			continue
		}
		p := participant{folder: f, latest: last.ID}
		var fields SharedFields
		err = s.db.QueryRowContext(ctx, `SELECT grant_id,category,filename FROM away_sharing WHERE owner=? AND run=? AND key=? AND scope=? AND recipient=?`, owner, review, f.Key, f.Proof, recipient).Scan(&p.grant, &fields.Category, &fields.Filename)
		if err == nil {
			d.Shared[f.Key] = fields
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, nil, "", err
		}
		d.Eligible = append(d.Eligible, f.Key)
		participants = append(participants, p)
		d.Workspaces[f.Key] = f.WorkspaceName
		bindings = append(bindings, f.Proof, f.WorkspaceName, p.latest, p.grant)
	}
	d.Proof = digest(recipient, name, review, bindings, d.epoch)
	return d, participants, recipient, nil
}

func (s *Service) discovery(ctx context.Context, owner string, live session, review string) (*Discovery, error) {
	d, participants, recipient, err := s.sharingOptions(ctx, owner, live, review)
	if err != nil || len(d.Shared) < 2 {
		return d, err
	}
	d.Connections, err = s.connect(ctx, owner, review, recipient, participants, d.Shared)
	if err != nil || len(d.Connections) == 0 {
		return d, err
	}
	// File checks can take time. A manager, the recipient, a grant or the
	// depth ceiling may have changed independently of this service's mutex.
	current, err := s.load(ctx, owner)
	if err != nil {
		return nil, err
	}
	latest, _, _, err := s.sharingOptions(ctx, owner, current, review)
	if err != nil {
		return nil, err
	}
	if latest.Proof != d.Proof {
		return nil, ErrChanged
	}
	for i := range d.Connections {
		card := &d.Connections[i]
		card.Proof = digest(card.Proof, d.epoch)
		for _, item := range card.Sources {
			if !item.root.Current(ctx, item.version) {
				return nil, ErrChanged
			}
		}
	}
	return d, nil
}

func (s *Service) changeSharing(ctx context.Context, owner string, live session, r Request) error {
	// Withdrawal must still work when the recipient or a manager is missing.
	if r.Action == "withdraw" {
		if !slices.Contains(keys, r.Withdraw) {
			return ErrChanged
		}
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if err := advanceEpoch(ctx, tx, owner, nil); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM away_sharing WHERE owner=? AND key=?`, owner, r.Withdraw); err != nil {
			return err
		}
		return tx.Commit()
	}
	d, participants, recipient, err := s.sharingOptions(ctx, owner, live, r.Review)
	if err != nil {
		return err
	}
	if recipient == "" || d.Proof != r.Sharing.Proof || len(r.Sharing.Add) == 0 || len(r.Sharing.Add) > len(keys) {
		return ErrChanged
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := advanceEpoch(ctx, tx, owner, &d.epoch); err != nil {
		return err
	}
	for key, fields := range r.Sharing.Add {
		i := slices.Index(d.Eligible, key)
		if i < 0 || participants[i].grant != "" {
			return ErrChanged
		}
		// Replacing a different recipient requires explicit withdrawal first.
		err = changedOne(tx.ExecContext(ctx, `INSERT OR IGNORE INTO away_sharing(owner,run,key,scope,recipient,category,filename,grant_id) VALUES(?,?,?,?,?,?,?,?)`,
			owner, r.Review, key, participants[i].folder.Proof, recipient, fields.Category, fields.Filename, uuid.NewString()))
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}
