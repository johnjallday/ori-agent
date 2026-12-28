package sessionhttp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type baseCollection struct {
	Stars    map[string]bool   `json:"stars,omitempty"`
	Groups   map[string]string `json:"groups,omitempty"`
	Interest string            `json:"interest,omitempty"`
	Revision string            `json:"-"`
}

// Music Production has its own provider-backed setup.
func validBaseInterest(id string) bool {
	switch id {
	case "", "code", "notes", "manuscript", "corpus", "finance", "learning", "travel":
		return true
	}
	return false
}

func (h *Handler) readCollection(ctx context.Context, owner, base string) (baseCollection, error) {
	var c baseCollection
	var raw string
	err := h.store.DB().QueryRowContext(ctx,
		`SELECT revision,state FROM base_collections WHERE owner_id=? AND base_id=?`, owner, base).Scan(&c.Revision, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &c)
	}
	return c, err
}

// Compare both the owner's view and the workspace version. Never replace
// another tab's edits, even on the first write after an upgrade.
func (h *Handler) saveCollection(ctx context.Context, ws *workspace.Workspace, c baseCollection) error {
	return h.writeCollection(ctx, ws, c, nil)
}

func (h *Handler) writeCollection(ctx context.Context, ws *workspace.Workspace, c baseCollection, verify func(*sql.Tx) error) error {
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return h.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM workspaces WHERE id=? AND owner_user_id=? AND kind='group' AND status='active' AND version=?`, ws.ID, ws.OwnerUserID, ws.Version).Scan(&one); err != nil {
			return err
		}
		if verify != nil {
			if err := verify(tx); err != nil {
				return err
			}
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO base_collections(owner_id,base_id,revision,state) VALUES(?,?,?,?)
			ON CONFLICT(owner_id,base_id) DO UPDATE SET revision=excluded.revision,state=excluded.state
			WHERE base_collections.revision=?`, ws.OwnerUserID, ws.ID, uuid.NewString(), string(raw), c.Revision)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err == nil && n != 1 {
			return sql.ErrNoRows
		}
		return err
	})
}
