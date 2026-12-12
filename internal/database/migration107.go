package database

import (
	"context"
	"database/sql"
)

// A legacy index has no evidence of a download or initial observation date.
// Do not guess one, re-grant a source, or schedule a scan during an upgrade.
func (db *DB) migration107SearchMetadata(ctx context.Context) error {
	exists, err := db.tableExists(ctx, "filename_entries")
	if err != nil || !exists {
		return err
	}
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		for _, stmt := range []string{
			`ALTER TABLE filename_entries ADD COLUMN first_seen INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE filename_entries ADD COLUMN downloaded INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE filename_entries ADD COLUMN identity TEXT NOT NULL DEFAULT ''`,
			`CREATE INDEX IF NOT EXISTS filename_identity ON filename_entries(source,generation,identity)`,
		} {
			if _, err := tx.ExecContext(ctx, stmt); err != nil && !isDuplicateColumnError(err) {
				return err
			}
		}
		return nil
	})
}
