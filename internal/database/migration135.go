package database

import "context"

// The Base review holds references and versions only, never a second copy of
// private material. Once delivered only its workspace receipt is needed.
func (db *DB) migration135MusicProjects(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS music_project_reviews (
        token TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        base_id TEXT NOT NULL,
        draft TEXT NOT NULL,
        child_id TEXT NOT NULL,
        activation TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK(state IN ('reviewed','started','complete')),
        expires INTEGER NOT NULL
    )`)
	return err
}
