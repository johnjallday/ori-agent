package database

import "context"

// Saved links are device-local app records with one owner each. No workspace,
// note, session, search index or continuity trigger refers to them. Every key
// starts with the owner, so a membership can only join two rows of one person.
// The address is compared byte for byte: two different addresses are never
// taken for the same save.
func (db *DB) migration122SavedLinks(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS saved_links (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
 url TEXT NOT NULL CHECK(length(CAST(url AS BLOB)) BETWEEN 1 AND 8000),
 title TEXT NOT NULL CHECK(length(title) <= 200),
 note TEXT NOT NULL CHECK(length(note) <= 4000),
 revision INTEGER NOT NULL CHECK(revision > 0),
 created_at_ms INTEGER NOT NULL,
 updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,url)
);
CREATE TABLE IF NOT EXISTS saved_link_collections (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
 name_key TEXT NOT NULL CHECK(length(name_key) >= 1),
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,name_key)
);
CREATE TABLE IF NOT EXISTS saved_link_members (
 owner_id TEXT NOT NULL,
 link_id TEXT NOT NULL,
 collection_id TEXT NOT NULL,
 PRIMARY KEY(owner_id,link_id,collection_id),
 FOREIGN KEY(owner_id,link_id) REFERENCES saved_links(owner_id,id) ON DELETE CASCADE,
 FOREIGN KEY(owner_id,collection_id) REFERENCES saved_link_collections(owner_id,id) ON DELETE CASCADE
);`)
	return err
}
