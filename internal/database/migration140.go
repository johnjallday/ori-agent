package database

import "context"

// The collection belongs to the owner even when they change managers.
// Membership and display preferences must never be shared agent context.
func (db *DB) migration140BaseCollections(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS base_collections (
		owner_id TEXT NOT NULL,
		base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		revision TEXT NOT NULL,
		state TEXT NOT NULL,
		PRIMARY KEY(owner_id, base_id)
	)`)
	return err
}
