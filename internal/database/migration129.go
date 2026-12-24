package database

import "context"

// A pin is kept with the save, so removing the save or resetting app records
// removes it too. A save from before this version is not pinned.
func (db *DB) migration129SavedLinkPins(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `ALTER TABLE saved_links ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1))`)
	if isDuplicateColumnError(err) {
		return nil // startup stopped before recording this version
	}
	return err
}
