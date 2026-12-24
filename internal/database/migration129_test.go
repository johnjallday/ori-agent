package database

import (
	"path/filepath"
	"testing"
)

func TestSavedLinkPinsUpgradeResumeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// A profile from before this version, with saves, a place and a collection.
	if _, err := db.ExecContext(ctx, `ALTER TABLE saved_links DROP COLUMN liked_at_ms; ALTER TABLE saved_links DROP COLUMN mark; ALTER TABLE saved_links DROP COLUMN pinned;
		DELETE FROM schema_migrations WHERE version>=129;
		INSERT INTO saved_links VALUES('local','a','https://example.com/a','t','n',3,1,2),('local','b','https://example.com/b','','',1,1,1);
		INSERT INTO saved_link_collections VALUES('local','c','Later','later');
		INSERT INTO saved_link_members VALUES('local','a','c');
		INSERT INTO saved_places(owner_id,id,name,area,note,revision,created_at_ms,updated_at_ms) VALUES('local','p','P','','',1,1,1);
		INSERT INTO saved_place_links VALUES('local','p','a','destination')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var kept, pinned, joined int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM saved_links WHERE title||note||revision IN ('tn3','1')),
		(SELECT COUNT(*) FROM saved_links WHERE pinned<>0),
		(SELECT COUNT(*) FROM saved_link_members)+(SELECT COUNT(*) FROM saved_place_links)`).Scan(&kept, &pinned, &joined); err != nil {
		t.Fatal(err)
	}
	if kept != 2 || pinned != 0 || joined != 2 {
		t.Fatal("after the upgrade", kept, pinned, joined)
	}
	// A start that stopped before recording the version runs it again, and a pin
	// set in between is kept.
	if _, err := db.ExecContext(ctx, `UPDATE saved_links SET pinned=1 WHERE id='a';
		DELETE FROM schema_migrations WHERE version>=129`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, `SELECT SUM(pinned) FROM saved_links`).Scan(&pinned); err != nil || pinned != 1 {
		t.Fatal("after a second run", pinned, err)
	}
	if _, err := db.ExecContext(ctx, `UPDATE saved_links SET pinned=2`); err == nil {
		t.Fatal("the schema accepted a pin that is neither on nor off")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if counts, err := ResetAppRecords(ctx, path); err != nil || counts["saved_links"] != 2 {
		t.Fatal("reset", counts["saved_links"], err)
	}
}
