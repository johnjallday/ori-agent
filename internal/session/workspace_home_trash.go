package session

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// RecordHomeTrash is the primary half of a reviewed folder move. Update only
// status, time and root restore metadata; never replace a member's payload
// with a listing projection. The folder owner rolls back its move on error.
func (a *WorkspaceStoreAdapter) RecordHomeTrash(id string, version int64, members []string, originalPath, trashedPath string) error {
	ctx := context.Background()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	meta, err := json.Marshal(map[string]any{
		"original_path": originalPath, "trashed_path": trashedPath, "deleted_at": now,
		"member_ids": members,
	})
	if err != nil {
		return err
	}
	return a.store.DB().InTransaction(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE workspaces SET status='trashed', updated_at=?,
			shared_data=json_set(COALESCE(shared_data,'{}'),'$._trash',json(?))
			WHERE id=? AND version=? AND COALESCE(status,'active') NOT IN ('trashed','missing')`, now, string(meta), id, version)
		if err := requireHomeTrashRow(res, err); err != nil {
			return err
		}
		// Walk the *current* tree inside this write transaction. A new, moved,
		// independently trashed or differently owned member invalidates review.
		rows, err := tx.QueryContext(ctx, `WITH RECURSIVE tree(id) AS (
			SELECT id FROM workspaces WHERE parent_id=? AND COALESCE(status,'active') NOT IN ('trashed','missing')
			UNION SELECT w.id FROM workspaces w JOIN tree ON w.parent_id=tree.id
			WHERE COALESCE(w.status,'active') NOT IN ('trashed','missing'))
			UPDATE workspaces SET status='trashed', updated_at=?, shared_data=json_set(
			CASE WHEN json_type(shared_data)='object' THEN shared_data ELSE '{}' END,
			'$._trash',json_object('home_id',?, 'prior_status',COALESCE(NULLIF(status,''),'active')))
			WHERE id IN (SELECT id FROM tree) RETURNING id,owner_user_id=(SELECT owner_user_id FROM workspaces WHERE id=?)`, id, now, id, id)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		var changed []string
		for rows.Next() {
			var member string
			var owned bool
			if err := rows.Scan(&member, &owned); err != nil {
				return err
			}
			if !owned {
				return workspace.ErrAssistantTopologyConflict
			}
			changed = append(changed, member)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		slices.Sort(changed)
		if !slices.Equal(changed, members) {
			return workspace.ErrAssistantTopologyConflict
		}
		return nil
	})
}

// RestoreReviewedHomeRows makes the Home and its reviewed members visible
// together. If any member no longer belongs to this Trash operation, leave
// the restore receipt intact: Undo can retry even if the folder is back.
func (s *SQLiteStore) RestoreReviewedHomeRows(ctx context.Context, home *Workspace, members []*Workspace) error {
	ids := make([]string, 0, len(members))
	for _, member := range members {
		ids = append(ids, member.ID)
	}
	slices.Sort(ids)
	manifest, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return s.db.InTransaction(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE workspaces SET status='active',updated_at=?,
			shared_data=json_remove(shared_data,'$._trash','$._parked_manager')
			WHERE id=? AND status='trashed' AND json_extract(shared_data,'$._trash.member_ids')=?`, now, home.ID, string(manifest))
		if err := requireHomeTrashRow(res, err); err != nil {
			return err
		}
		for _, member := range members {
			res, err := tx.ExecContext(ctx, `UPDATE workspaces SET status=json_extract(shared_data,'$._trash.prior_status'),updated_at=?,
				shared_data=json_remove(shared_data,'$._trash','$._parked_manager') WHERE id=? AND status='trashed'
				AND parent_id=? AND owner_user_id=? AND json_extract(shared_data,'$._trash.home_id')=?`, now, member.ID, member.ParentID, home.OwnerUserID, home.ID)
			if err := requireHomeTrashRow(res, err); err != nil {
				return err
			}
		}
		return nil
	})
}

func requireHomeTrashRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n != 1 {
		return workspace.ErrAssistantTopologyConflict
	}
	return err
}
