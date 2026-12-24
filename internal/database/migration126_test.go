package database

import "testing"

func TestSavedScanUpgradeFromScanQuestions(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	// Recreate version 124 (scan questions) with both a saved link and a scan hit.
	if _, err := db.ExecContext(ctx, `DROP TRIGGER away_saved_forget; DROP INDEX away_saved_visits;
		DROP TABLE away_saved_links; DROP TABLE away_saved_scans;
		ALTER TABLE away_history DROP COLUMN saved_scan;
		DELETE FROM schema_migrations WHERE version>=125;
		INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms)
			VALUES('local','l','https://example.com/','t','n',1,1,1);
		INSERT INTO away_scan_hits VALUES('local','scope','run','invoice.txt',0,'{}')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var links, hits, definitions, memberships int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM saved_links),
		(SELECT count(*) FROM away_scan_hits), (SELECT count(*) FROM away_saved_scans),
		(SELECT count(*) FROM away_saved_links)`).Scan(&links, &hits, &definitions, &memberships); err != nil {
		t.Fatal(err)
	}
	if links != 1 || hits != 1 || definitions != 0 || memberships != 0 {
		t.Fatal("unexpected records after upgrade", links, hits, definitions, memberships)
	}
	if _, err := db.ExecContext(ctx, `SELECT criteria, saved_scan FROM away_history`); err != nil {
		t.Fatal(err)
	}
}
