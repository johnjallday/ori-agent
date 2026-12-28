package database

import (
	"path/filepath"
	"testing"
)

func TestBaseGuideUpgradeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `DROP TABLE base_guides;
		DELETE FROM schema_migrations WHERE version>=138;
		INSERT INTO workspaces(id,name,kind,created_at,updated_at) VALUES('b','Study','group',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `INSERT INTO base_guides VALUES('one','b','i','1','{}'),('two','b','j','2','{}')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["base_guides"] != 2 {
		t.Fatalf("guide reset: %v %v", counts, err)
	}
}
