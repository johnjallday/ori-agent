package database

import (
	"context"
	"database/sql"
)

// Keep membership, not a second copy of the evidence. Replacing the file
// destroys its old hit but leaves enough to recognize a changed match at
// the same location. Forgetting the file removes even that link.
func (db *DB) migration125SavedVisits(ctx context.Context) error {
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE away_history ADD COLUMN saved_scan TEXT NOT NULL DEFAULT ''`); err != nil && !isDuplicateColumnError(err) {
			return err
		}
		_, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS away_saved_visits ON away_history(owner,json_extract(nullif(saved_scan,''),'$.definition.id'));
		 CREATE TABLE IF NOT EXISTS away_saved_links (
		 owner TEXT NOT NULL, run TEXT NOT NULL, scope TEXT NOT NULL, path TEXT NOT NULL,
		 contents INTEGER NOT NULL, change TEXT NOT NULL,
		 PRIMARY KEY(owner,run,scope,path,contents),
		 FOREIGN KEY(owner,scope,path,contents) REFERENCES away_files(owner,scope,path,contents) ON DELETE CASCADE);
		 CREATE INDEX IF NOT EXISTS away_saved_file ON away_saved_links(owner,scope,path,contents);
		 -- A replacement connection may not have foreign_keys enabled.
		 CREATE TRIGGER IF NOT EXISTS away_saved_forget AFTER DELETE ON away_files BEGIN
		 DELETE FROM away_saved_links WHERE owner=OLD.owner AND scope=OLD.scope AND path=OLD.path AND contents=OLD.contents;
		 END;`)
		return err
	})
}
