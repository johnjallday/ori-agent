package database

import "context"

// Object is the volume/inode/birth prefix of the file witness, not a path
// or a copy of its contents. A forget removes choices at either depth.
func (db *DB) migration128CollectionChoices(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_collection_choices (
	 owner TEXT NOT NULL, collection TEXT NOT NULL, scope TEXT NOT NULL, object TEXT NOT NULL,
	 choice TEXT NOT NULL CHECK(choice IN ('include','exclude')),
	 PRIMARY KEY(owner,collection,scope,object),
	 FOREIGN KEY(owner,collection) REFERENCES away_collections(owner,id) ON DELETE CASCADE);
	 CREATE TRIGGER IF NOT EXISTS away_collection_delete AFTER DELETE ON away_collections BEGIN
	 DELETE FROM away_collection_choices WHERE owner=OLD.owner AND collection=OLD.id;
	 END;
	 CREATE TRIGGER IF NOT EXISTS away_collection_forget AFTER DELETE ON away_files WHEN json_valid(OLD.version) BEGIN
	 -- A managed file can have older proofs under different exclusions.
	 -- Retiring a picker grant, however, affects only that one-time grant.
	 DELETE FROM away_collection_choices WHERE owner=OLD.owner AND (scope=OLD.scope OR OLD.scope<>OLD.run)
	 AND substr(json_extract(OLD.version,'$.Witness'),1,length(object)+1)=object||':';
	 END;`)
	return err
}
