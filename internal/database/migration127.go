package database

import "context"

// A collection names a saved question. It stores neither a grant nor a
// snapshot. Keep deletion atomic even on connections without foreign_keys.
func (db *DB) migration127SmartCollections(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_collections (
	 owner TEXT NOT NULL, id TEXT NOT NULL, scan TEXT NOT NULL, name TEXT NOT NULL, revision TEXT NOT NULL DEFAULT '',
	 PRIMARY KEY(owner,id), FOREIGN KEY(owner,scan) REFERENCES away_saved_scans(owner,id) ON DELETE CASCADE);
	 CREATE TRIGGER IF NOT EXISTS away_collection_source AFTER DELETE ON away_saved_scans BEGIN
	 DELETE FROM away_collections WHERE owner=OLD.owner AND scan=OLD.id;
	 END;`)
	return err
}
