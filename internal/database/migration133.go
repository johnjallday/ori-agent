package database

import "context"

// The places of the last Have everyone look around question, and what the
// person said of each. It holds what was allowed, never what a look found: a
// place's own look record is the only source of that. Without it a restart
// would forget which places may still be looked at.
func (db *DB) migration133EverydayLooks(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS everyday_look_places (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 hq_id TEXT NOT NULL CHECK(length(hq_id) BETWEEN 1 AND 128),
 workspace_id TEXT NOT NULL CHECK(length(workspace_id) BETWEEN 1 AND 128),
 position INTEGER NOT NULL,
 name TEXT NOT NULL,
 manager TEXT NOT NULL,
 review TEXT NOT NULL,
 model TEXT NOT NULL,
 model_pin TEXT NOT NULL,
 outcome TEXT NOT NULL DEFAULT '' CHECK(outcome IN ('','left_out','changed','no_model','model_changed')),
 PRIMARY KEY(owner_id,hq_id,workspace_id)
)`)
	return err
}
