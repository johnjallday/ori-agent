package database

import "context"

// What a guide review asked and whether the owner answered or dismissed it
// belongs to the owner and the folder, so it survives a change of manager. It
// is never part of the guide, the manager's prompt or a workspace export.
//
// A guide update offered in chat goes with its message. It is only a proposal:
// the guide changes when the owner saves it.
func (db *DB) migration141GuideTeaching(ctx context.Context) error {
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS base_guide_topics (
			owner_id TEXT NOT NULL,
			base_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			root TEXT NOT NULL,
			state TEXT NOT NULL,
			PRIMARY KEY(owner_id, base_id)
		)`,
		`CREATE TABLE IF NOT EXISTS chat_guide_updates (
			message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
			workspace_id TEXT NOT NULL,
			section TEXT NOT NULL,
			guidance TEXT NOT NULL,
			state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','saved','declined')),
			created_at DATETIME NOT NULL
		)`,
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}
