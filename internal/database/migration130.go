package database

import "context"

// The small copy of a picture that a person kept for a saved link. It is a row
// beside its save, so both go in one transaction. The version tells one copy
// from another and is told by its bytes; no address is kept. A save from before
// this version has no picture.
func (db *DB) migration130SavedLinkPictures(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS saved_link_pictures (
 owner_id TEXT NOT NULL,
 link_id TEXT NOT NULL,
 version TEXT NOT NULL CHECK(length(version) = 32),
 data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 131072),
 PRIMARY KEY(owner_id,link_id),
 FOREIGN KEY(owner_id,link_id) REFERENCES saved_links(owner_id,id) ON DELETE CASCADE
)`)
	return err
}
