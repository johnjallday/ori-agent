package database

import (
	"context"
	"database/sql"
)

// A question belongs to one private visit. Keep its citations off ordinary
// findings. Follow the physical version, not changes to ordinary parser
// output: a later OCR failure must not destroy a valid earlier citation.
func (db *DB) migration123ScanQuestions(ctx context.Context) error {
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE away_history ADD COLUMN criteria TEXT NOT NULL DEFAULT ''`); err != nil && !isDuplicateColumnError(err) {
			return err
		}
		_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_scan_hits (
		 owner TEXT NOT NULL, scope TEXT NOT NULL, run TEXT NOT NULL, path TEXT NOT NULL,
		 contents INTEGER NOT NULL, evidence TEXT NOT NULL,
		 PRIMARY KEY(owner,scope,run,path,contents));
		 CREATE INDEX IF NOT EXISTS away_hit_file ON away_scan_hits(owner,scope,path,contents);
		 CREATE INDEX IF NOT EXISTS away_hit_visit ON away_scan_hits(owner,run);
		 CREATE TRIGGER IF NOT EXISTS away_hit_replace AFTER UPDATE OF version ON away_files
		 WHEN NEW.version<>OLD.version BEGIN
		 DELETE FROM away_scan_hits WHERE owner=OLD.owner AND scope=OLD.scope AND path=OLD.path AND contents=OLD.contents;
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_hit_forget AFTER DELETE ON away_files BEGIN
		 DELETE FROM away_scan_hits WHERE owner=OLD.owner AND scope=OLD.scope AND path=OLD.path AND contents=OLD.contents;
		 END;`)
		return err
	})
}
