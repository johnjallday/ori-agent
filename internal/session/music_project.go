package session

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
)

var ErrProjectMaterialChanged = errors.New("reviewed project material changed")

// CompleteMusicProject publishes all independent copies and the final receipt
// together. An interrupted index or insert leaves neither partial copies nor
// a false success. Reading the original in this transaction closes the race
// between the owner's review and a concurrent Notes editor.
func (s *SQLiteStore) CompleteMusicProject(ctx context.Context, owner, base, token, child string, version int64, baseVersion *int64, originals []*WorkspaceNote) error {
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE music_project_reviews SET state='complete', draft='', activation=''
            WHERE token=? AND owner_id=? AND base_id=? AND child_id=? AND state='started'
            AND EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_user_id=? AND parent_id=?
                AND status='active' AND version=? AND COALESCE(allow_native_mcp_cli,0)=0)
            AND (? IS NULL OR EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_user_id=?
                AND status='active' AND kind='group' AND version=?))`,
			token, owner, base, child, child, owner, base, version, baseVersion, base, owner, baseVersion)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return ErrProjectMaterialChanged
		}
		now := time.Now().UTC()
		for _, n := range originals {
			current, err := getNote(ctx, tx, n.ID)
			if err != nil || current.WorkspaceID != base || current.VaultRef != nil || CollectedNoteTag(current.Tags) == "" ||
				n.Name != current.Name || n.Content != current.Content || !slices.Equal(n.Tags, current.Tags) ||
				!n.CreatedAt.Equal(current.CreatedAt) || !n.UpdatedAt.Equal(current.UpdatedAt) {
				return ErrProjectMaterialChanged
			}
			copy := &WorkspaceNote{ID: uuid.NewString(), WorkspaceID: child, Name: n.Name, Content: n.Content, CreatedAt: now, UpdatedAt: now}
			if err := insertNote(ctx, tx, copy); err != nil {
				return err
			}
			if err := indexNoteHeadingsTx(ctx, tx, copy.ID, copy.Content); err != nil {
				return err
			}
			if err := s.indexNoteLinksTx(ctx, tx, copy.ID, copy.Content, child); err != nil {
				return err
			}
			if err := retroResolveBrokenLinks(ctx, tx, copy.ID, child, copy.Name); err != nil {
				return err
			}
		}
		return nil
	})
}
