package session

import (
	"context"
	"database/sql"
	"time"
)

// BaseHomePins contains only visible shortcuts. Version identifies the pair
// and membership the person reviewed, separately from the layout revision.
type BaseHomePins struct {
	IDs     [2]string `json:"ids"`
	Version string    `json:"version"`
}

// BasePinMember is the part of a project used to order and verify shortcuts.
type BasePinMember struct {
	ID, ParentID string
	CreatedAt    time.Time
}

// BasePinMembers reads through the caller's write transaction. Like the
// visible tree, a missing/trashed parent hides the entire branch.
func BasePinMembers(ctx context.Context, tx *sql.Tx, owner, base string) ([]BasePinMember, error) {
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE members(id,parent_id,kind,created_at) AS (
        SELECT id,parent_id,kind,created_at FROM workspaces
        WHERE parent_id=? AND owner_user_id=? AND COALESCE(status,'') NOT IN ('trashed','missing')
        UNION
        SELECT w.id,w.parent_id,w.kind,w.created_at FROM workspaces w
        JOIN members m ON w.parent_id=m.id
        WHERE w.owner_user_id=? AND COALESCE(w.status,'') NOT IN ('trashed','missing')
    ) SELECT id,parent_id,created_at FROM members WHERE COALESCE(kind,'')!='group'`, base, owner, owner)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var members []BasePinMember
	for rows.Next() {
		var m BasePinMember
		var created any
		if err := rows.Scan(&m.ID, &m.ParentID, &created); err != nil {
			return nil, err
		}
		when, err := parseSQLiteTime(created)
		if err != nil {
			return nil, err
		}
		m.CreatedAt = when.UTC()
		members = append(members, m)
	}
	return members, rows.Err()
}
