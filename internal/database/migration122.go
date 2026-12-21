package database

import (
	"context"
	"database/sql"
)

// A question belongs to one private visit. Keep its citations off ordinary
// findings, and erase them when history loses its exact observation link.
func (db *DB) migration122ScanQuestions(ctx context.Context) error {
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE away_history ADD COLUMN criteria TEXT NOT NULL DEFAULT ''`); err != nil && !isDuplicateColumnError(err) {
			return err
		}
		_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_scan_hits (
		 owner TEXT NOT NULL, scope TEXT NOT NULL, run TEXT NOT NULL, path TEXT NOT NULL,
		 contents INTEGER NOT NULL, evidence TEXT NOT NULL,
		 PRIMARY KEY(owner,scope,run,path,contents));
		 CREATE TRIGGER IF NOT EXISTS away_hit_replace AFTER UPDATE OF path ON away_seen
		 WHEN NEW.path IS NULL BEGIN
		 DELETE FROM away_scan_hits WHERE owner=OLD.owner AND scope=OLD.scope AND run=OLD.run AND path=OLD.path AND contents=OLD.contents;
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_hit_forget AFTER DELETE ON away_seen BEGIN
		 DELETE FROM away_scan_hits WHERE owner=OLD.owner AND scope=OLD.scope AND run=OLD.run AND path=OLD.path AND contents=OLD.contents;
		 END;`)
		return err
	})
}
