package database

import "context"

// When the person liked what a save marked liked links to, as the export they
// handed over has it. It is empty for every other save, for every save from
// before this version, and for a like whose day is not known. It goes with its
// save, so removing the save or resetting app records removes it too.
func (db *DB) migration132SavedLikes(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `ALTER TABLE saved_links ADD COLUMN liked_at_ms INTEGER CHECK(liked_at_ms IS NULL OR liked_at_ms > 0)`)
	if isDuplicateColumnError(err) {
		return nil // startup stopped before recording this version
	}
	return err
}
