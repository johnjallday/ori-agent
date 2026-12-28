package database

import "context"

// A private interview stays on this installation. The confirmed preferences
// remain available during an edit, even if the interview is interrupted.
func (db *DB) migration138BaseGuides(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS base_guides (
		owner_id TEXT NOT NULL,
		base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		binding TEXT NOT NULL,
		revision TEXT NOT NULL,
		state TEXT NOT NULL,
		PRIMARY KEY(owner_id, base_id)
	)`)
	return err
}
