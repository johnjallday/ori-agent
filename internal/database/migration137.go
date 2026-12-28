package database

import "context"

// Only the Base owns a preference. A missing member vacates its slot, not
// the entire pair. Reading a map never writes a repair to the database.
func (db *DB) migration137BaseHomePins(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS base_home_pins (
        owner_id TEXT NOT NULL,
        base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        first_id TEXT NOT NULL,
        second_id TEXT NOT NULL,
        PRIMARY KEY(owner_id, base_id)
    )`)
	return err
}
