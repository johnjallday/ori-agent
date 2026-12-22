package database

import "context"

// Places are something the owner named, joined to their own saved links and
// collections. Every key starts with the owner, so nothing can join two people.
//
// A link is the destination of at most one place, a place has at most one
// destination, and a destination is on no other place in any role. A post can be
// on many places: one Reel often names several. A role is changed by deleting
// and inserting, never by an update, so the trigger sees every change.
func (db *DB) migration123SavedPlaces(ctx context.Context) error {
	_, err := db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS saved_places (
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128),
 id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
 area TEXT NOT NULL CHECK(length(area) <= 100),
 note TEXT NOT NULL CHECK(length(note) <= 4000),
 want_to_go INTEGER NOT NULL DEFAULT 0 CHECK(want_to_go IN (0,1)),
 visited INTEGER NOT NULL DEFAULT 0 CHECK(visited IN (0,1)),
 favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision > 0),
 created_at_ms INTEGER NOT NULL,
 updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(owner_id,id)
);
CREATE TABLE IF NOT EXISTS saved_place_links (
 owner_id TEXT NOT NULL,
 place_id TEXT NOT NULL,
 link_id TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('destination','post')),
 PRIMARY KEY(owner_id,place_id,link_id),
 FOREIGN KEY(owner_id,place_id) REFERENCES saved_places(owner_id,id) ON DELETE CASCADE,
 FOREIGN KEY(owner_id,link_id) REFERENCES saved_links(owner_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS saved_place_destination_link ON saved_place_links(owner_id,link_id) WHERE role='destination';
CREATE UNIQUE INDEX IF NOT EXISTS saved_place_one_destination ON saved_place_links(owner_id,place_id) WHERE role='destination';
CREATE INDEX IF NOT EXISTS saved_place_links_by_link ON saved_place_links(owner_id,link_id);
CREATE TRIGGER IF NOT EXISTS saved_place_destination_alone BEFORE INSERT ON saved_place_links
 WHEN EXISTS(SELECT 1 FROM saved_place_links o WHERE o.owner_id=NEW.owner_id AND o.link_id=NEW.link_id
  AND o.place_id<>NEW.place_id AND 'destination' IN (o.role,NEW.role))
 BEGIN SELECT RAISE(ABORT,'destination belongs to another place'); END;
CREATE TABLE IF NOT EXISTS saved_place_members (
 owner_id TEXT NOT NULL,
 place_id TEXT NOT NULL,
 collection_id TEXT NOT NULL,
 PRIMARY KEY(owner_id,place_id,collection_id),
 FOREIGN KEY(owner_id,place_id) REFERENCES saved_places(owner_id,id) ON DELETE CASCADE,
 FOREIGN KEY(owner_id,collection_id) REFERENCES saved_link_collections(owner_id,id) ON DELETE CASCADE
);`)
	return err
}
