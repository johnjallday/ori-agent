package database

import (
	"path/filepath"
	"testing"
)

func TestObservePreview112UpgradePreservesPairingAndAddsAwaySchema(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	// The preview marked migration 112 applied before Away used that version.
	if _, err = db.ExecContext(ctx, `DROP INDEX away_reference;
		DROP TRIGGER away_delete; DROP TRIGGER away_replace; DROP TABLE away_decisions;
		DELETE FROM schema_migrations WHERE version > 112;
		INSERT INTO observe_selection VALUES(1,'home','vault','generation')`); err != nil {
		t.Fatal(err)
	}
	if err = db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.QueryRowContext(ctx, `SELECT count(*) FROM observe_selection
		WHERE singleton=1 AND hq='home' AND vault='vault' AND generation='generation'`).Scan(&count); err != nil || count != 1 {
		t.Fatal("lost preview pairing", count, err)
	}
	if err = db.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_master
		WHERE (type='index' AND name='away_reference') OR (type='table' AND name='away_decisions')`).Scan(&count); err != nil || count != 2 {
		t.Fatal("incomplete Away schema", count, err)
	}
}

func TestObserveSelectionStartsEmptyAndResets(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `DROP TABLE observe_selection; DELETE FROM schema_migrations WHERE version>=114`); err != nil {
		t.Fatal(err)
	}
	if err = db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.QueryRowContext(ctx, `SELECT count(*) FROM observe_selection`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	if _, err = db.ExecContext(ctx, `INSERT INTO observe_selection VALUES(1,'home','vault','generation')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["observe_selection"] != 1 {
		t.Fatal("reset did not revoke pairing", err)
	}
}
