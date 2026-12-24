package database

import "context"

// How a save is the person's, and the pages they handed over as theirs. A save
// from before this version is marked saved. A page's row holds its address and
// when it was read, and nothing that a site sent. No row ties the two together:
// forgetting a page leaves the saves that were kept from it.
func (db *DB) migration131SavedPages(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `ALTER TABLE saved_links ADD COLUMN mark TEXT NOT NULL DEFAULT 'saved' CHECK(mark IN ('made','saved','liked'))`)
	if err != nil && !isDuplicateColumnError(err) { // startup stopped before recording this version
		return err
	}
	_, err = db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS saved_pages (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
 url TEXT NOT NULL CHECK(length(CAST(url AS BLOB)) BETWEEN 1 AND 8000),
 read_at_ms INTEGER NOT NULL,
 created_at_ms INTEGER NOT NULL,
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,url)
)`)
	return err
}
