package database

import "context"

// The message in which the person's assistant told them what their team found:
// where it is, whether it was read, and which offers it put first and which it folded. What each
// place found is never here: that is read from the place's own report.
// The reader is the assistant's model as the question named it, and a witness of
// where a request to it goes.
func (db *DB) migration134TeamReports(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS everyday_look_reports (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 hq_id TEXT NOT NULL CHECK(length(hq_id) BETWEEN 1 AND 128),
 session_id TEXT NOT NULL,
 message_id TEXT NOT NULL,
 reader_model TEXT NOT NULL DEFAULT '',
 reader_pin TEXT NOT NULL DEFAULT '',
 picks TEXT NOT NULL,
 folded TEXT NOT NULL DEFAULT '[]',
 picked_by TEXT NOT NULL CHECK(picked_by IN ('','ori','instead','assistant')),
 made_at DATETIME NOT NULL,
 seen_at DATETIME,
 PRIMARY KEY(owner_id,hq_id)
)`)
	return err
}
