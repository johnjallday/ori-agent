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
	if _, err = db.ExecContext(ctx, `INSERT INTO document_tags(owner,root,revision,review) VALUES('one','r','1','{}');
		DROP TABLE base_guides;
		DELETE FROM schema_migrations WHERE version>=139;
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
	if err != nil || counts["base_guides"] != 2 || counts["document_tags"] != 1 {
		t.Fatalf("guide reset: %v %v", counts, err)
	}
}

func TestBaseGuidePreviewUpgradePreservesGuidesAndAddsDocumentTags(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{Path: filepath.Join(t.TempDir(), "profile.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.ExecContext(ctx, `DROP TABLE document_tags;
		DELETE FROM schema_migrations WHERE version>=139;
		INSERT INTO workspaces(id,name,kind,created_at,updated_at) VALUES('b','Study','group',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO base_guides VALUES('one','b','i','1','{"goal":"Study"}')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO document_tags(owner,root,revision,review) VALUES('one','r','1','{}')`); err != nil {
		t.Fatal(err)
	}
	var state string
	if err := db.QueryRowContext(ctx, `SELECT state FROM base_guides WHERE base_id='b' AND owner_id='one'`).Scan(&state); err != nil || state != `{"goal":"Study"}` {
		t.Fatalf("saved guide = %q, error = %v", state, err)
	}
}
