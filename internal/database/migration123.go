package database

import "context"

func (db *DB) migration123SavedScans(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_saved_scans (
	 owner TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, definition TEXT NOT NULL,
	 PRIMARY KEY(owner,id))`)
	return err
}
