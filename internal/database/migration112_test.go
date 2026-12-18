package database

import (
	"path/filepath"
	"testing"
)

func TestObserveSelectionStartsEmptyAndResets(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `DROP TABLE observe_selection; DELETE FROM schema_migrations WHERE version>=112`); err != nil {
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
