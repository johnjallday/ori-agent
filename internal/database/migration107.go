package database

import (
	"context"
	"database/sql"
)

// The last confirmed path change belongs to the local grant, not the Filing
// journal. It disappears with the indexed file or the source.
func (db *DB) migration107SearchLocations(ctx context.Context) error {
	exists, err := db.tableExists(ctx, "filename_entries")
	if err != nil || !exists {
		return err
	}
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		for _, stmt := range []string{
			`ALTER TABLE filename_entries ADD COLUMN previous_relative TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE filename_entries ADD COLUMN relocated INTEGER NOT NULL DEFAULT 0`,
		} {
			if _, err := tx.ExecContext(ctx, stmt); err != nil && !isDuplicateColumnError(err) {
				return err
			}
		}
		return nil
	})
}
