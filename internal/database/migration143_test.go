package database

import (
	"path/filepath"
	"testing"
)

func TestCategoryHistoryUpgradePreservesManagedReview(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `ALTER TABLE away_history DROP COLUMN categories;
 INSERT INTO away_history(owner,run,started,ended,outcome,folders) VALUES('local','old','1','2','complete','[{"key":"documents"}]');
 DELETE FROM schema_migrations WHERE version>=143`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var categories, folders string
	if err := db.QueryRowContext(ctx, "SELECT categories,folders FROM away_history WHERE run='old'").Scan(&categories, &folders); err != nil || categories != "" || folders != `[{"key":"documents"}]` {
		t.Fatal(categories, folders, err)
	}
}
