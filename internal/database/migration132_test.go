package database

import (
	"path/filepath"
	"testing"
)

func TestSavedLikesUpgradeResumeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// A profile from before this version, with a save of each kind it can have.
	if _, err := db.ExecContext(ctx, `ALTER TABLE saved_links DROP COLUMN liked_at_ms;
		DELETE FROM schema_migrations WHERE version>=132;
		INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms,pinned,mark)
		VALUES('local','a','https://example.com/a','t','n',3,1,2,1,'saved'),('other','b','https://example.com/b','t','n',3,1,2,1,'made')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	const kept = `SELECT COUNT(*),COUNT(liked_at_ms) FROM saved_links
		WHERE title||note||revision||created_at_ms||updated_at_ms||pinned='tn3121' AND mark IN ('saved','made')`
	var saves, dated int
	if err := db.QueryRowContext(ctx, kept).Scan(&saves, &dated); err != nil || saves != 2 || dated != 0 {
		t.Fatal("after the upgrade", saves, dated, err)
	}
	// A start that stopped before recording the version runs it again.
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms,mark,liked_at_ms)
		VALUES('local','c','https://example.com/c','','',1,9,9,'liked',5);
		DELETE FROM schema_migrations WHERE version>=132`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, kept).Scan(&saves, &dated); err != nil || saves != 2 || dated != 0 {
		t.Fatal("after a second run", saves, dated, err)
	}
	if err := db.QueryRowContext(ctx, `SELECT liked_at_ms FROM saved_links WHERE id='c'`).Scan(&dated); err != nil || dated != 5 {
		t.Fatal("the day of a like after a second run", dated, err)
	}
	if _, err := db.ExecContext(ctx, `UPDATE saved_links SET liked_at_ms=0`); err == nil {
		t.Error("the schema accepted a day that is none")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if counts, err := ResetAppRecords(ctx, path); err != nil || counts["saved_links"] != 3 {
		t.Fatal("reset", counts["saved_links"], err)
	}
	if db, err = Open(ctx, &Config{Path: path}); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_links`).Scan(&saves); err != nil || saves != 0 {
		t.Fatal("rows left after reset", saves, err)
	}
	if inspection, err := InspectReset(ctx, db.DB); err != nil || len(inspection.Problems) != 0 {
		t.Fatal("reset inspection", inspection.Problems, err)
	}
}
