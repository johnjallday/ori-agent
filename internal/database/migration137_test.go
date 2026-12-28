package database

import (
	"path/filepath"
	"testing"
)

func TestBaseHomePinsUpgradeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `DROP TABLE base_home_pins;
        DELETE FROM schema_migrations WHERE version>=137;
        INSERT INTO workspaces(id,name,kind,created_at,updated_at) VALUES('b','Study','group',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `INSERT INTO base_home_pins VALUES('one','b',1,'x','y'),('two','b',2,'y','z')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["base_home_pins"] != 2 {
		t.Fatalf("shortcut reset: %v %v", counts, err)
	}
}
