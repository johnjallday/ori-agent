package database

import (
	"path/filepath"
	"testing"
)

func TestBaseRoomsUpgradeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `DROP TABLE base_focus; DROP TABLE base_appearances;
 DELETE FROM schema_migrations WHERE version>=136;
 INSERT INTO workspaces(id,name,kind,created_at,updated_at) VALUES('b','Study','group',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
 INSERT INTO workspace_notes(id,workspace_id,name,created_at,updated_at) VALUES('n','b','Original',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO base_appearances VALUES('local','b','travel');
 INSERT INTO base_focus VALUES('local','b','n');`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["base_focus"] != 1 || counts["base_appearances"] != 1 {
		t.Fatalf("room reset: %v %v", counts, err)
	}
}
