package database

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestSavedPagesUpgradeResumeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// A profile from before this version, with saves, a picture and a place.
	if _, err := db.ExecContext(ctx, `DROP TABLE saved_pages; ALTER TABLE saved_links DROP COLUMN mark;
		DELETE FROM schema_migrations WHERE version>=131;
		INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms,pinned)
		VALUES('local','a','https://example.com/a','t','n',3,1,2,1),('other','b','https://example.com/b','','',1,1,1,0);
		INSERT INTO saved_link_pictures VALUES('local','a','`+strings.Repeat("0", 32)+`',x'01');
		INSERT INTO saved_places(owner_id,id,name,area,note,revision,created_at_ms,updated_at_ms) VALUES('local','p','P','','',1,1,1);
		INSERT INTO saved_place_links VALUES('local','p','a','destination')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	const kept = `SELECT (SELECT COUNT(*) FROM saved_links WHERE title||note||revision||pinned IN ('tn31','10')),
		(SELECT COUNT(*) FROM saved_links WHERE mark='saved'),
		(SELECT COUNT(*) FROM saved_link_pictures)+(SELECT COUNT(*) FROM saved_place_links),
		(SELECT COUNT(*) FROM saved_pages)`
	var saves, marked, joined, pages int
	if err := db.QueryRowContext(ctx, kept).Scan(&saves, &marked, &joined, &pages); err != nil || saves != 2 || marked != 2 || joined != 2 || pages != 0 {
		t.Fatal("after the upgrade", saves, marked, joined, pages, err)
	}
	// Starts that stopped before recording the version, and between its two
	// steps, run it again. What was kept meanwhile stays.
	if _, err := db.ExecContext(ctx, `UPDATE saved_links SET mark='made' WHERE id='a'; INSERT INTO saved_pages VALUES('local','x','https://example.com/me',5,5);
		DELETE FROM schema_migrations WHERE version>=131`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, kept).Scan(&saves, &marked, &joined, &pages); err != nil || saves != 2 || marked != 1 || joined != 2 || pages != 1 {
		t.Fatal("after a second run", saves, marked, joined, pages, err)
	}
	if _, err := db.ExecContext(ctx, `DROP TABLE saved_pages; DELETE FROM schema_migrations WHERE version>=131`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_pages VALUES('local','x','https://example.com/me',5,5),('other','x','https://example.com/me',5,5)`); err != nil {
		t.Fatal("two owners' pages", err)
	}
	for name, statement := range map[string]string{
		"another mark":          `UPDATE saved_links SET mark='seen'`,
		"a second record":       `INSERT INTO saved_pages VALUES('local','y','https://example.com/me',5,5)`,
		"a page of nobody":      `INSERT INTO saved_pages VALUES('','z','https://example.com/z',5,5)`,
		"a page without a link": `INSERT INTO saved_pages VALUES('local','z','',5,5)`,
	} {
		if _, err := db.ExecContext(ctx, statement); err == nil {
			t.Errorf("the schema accepted %s", name)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if counts, err := ResetAppRecords(ctx, path); err != nil || counts["saved_pages"] != 2 || counts["saved_links"] != 2 {
		t.Fatal("reset", counts["saved_pages"], counts["saved_links"], err)
	}
	if db, err = Open(ctx, &Config{Path: path}); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM saved_pages)+(SELECT COUNT(*) FROM saved_links)`).Scan(&pages); err != nil || pages != 0 {
		t.Fatal("rows left after reset", pages, err)
	}
	if inspection, err := InspectReset(ctx, db.DB); err != nil || len(inspection.Problems) != 0 {
		t.Fatal("reset inspection", inspection.Problems, err)
	}
}
