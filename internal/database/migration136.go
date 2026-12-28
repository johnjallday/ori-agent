package database

import "context"

// Pins refer to the original note. Neither a private note's contents nor a
// workspace's access, revision or project review changes when the desk changes.
func (db *DB) migration136BaseRooms(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS base_appearances (
		owner_id TEXT NOT NULL,
		base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		appearance TEXT NOT NULL CHECK(appearance IN ('study','travel')),
		PRIMARY KEY(owner_id,base_id)
	);
	CREATE TABLE IF NOT EXISTS base_focus (
		owner_id TEXT NOT NULL,
		base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		note_id TEXT NOT NULL REFERENCES workspace_notes(id) ON DELETE CASCADE,
		PRIMARY KEY(owner_id,base_id,note_id)
	)`)
	return err
}
