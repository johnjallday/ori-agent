package database

import (
	"path/filepath"
	"testing"
)

func TestSavedLinksUpgradeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `DROP TABLE saved_place_members; DROP TABLE saved_place_links; DROP TABLE saved_places;
		DROP TABLE saved_link_members; DROP TABLE saved_link_collections; DROP TABLE saved_links;
		DELETE FROM schema_migrations WHERE version>=122`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms)
			VALUES('local','l','https://example.com/','t','n',1,1,1);
		INSERT INTO saved_link_collections VALUES('local','c','Later','later');
		INSERT INTO saved_link_members VALUES('local','l','c')`); err != nil {
		t.Fatal(err)
	}
	// A membership cannot join two owners' rows.
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_link_members VALUES('other','l','c')`); err == nil {
		t.Fatal("a membership crossed owners")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"saved_links", "saved_link_collections", "saved_link_members"} {
		if counts[table] != 1 {
			t.Errorf("reset removed %d rows from %s", counts[table], table)
		}
	}
	db, err = Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var left int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM saved_links)+(SELECT COUNT(*) FROM saved_link_collections)+(SELECT COUNT(*) FROM saved_link_members)`).Scan(&left); err != nil || left != 0 {
		t.Fatal("rows left after reset", left, err)
	}
	inspection, err := InspectReset(ctx, db.DB)
	if err != nil || len(inspection.Problems) != 0 {
		t.Fatal("reset inspection", inspection.Problems, err)
	}
}
