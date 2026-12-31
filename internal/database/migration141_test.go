package database

import (
	"path/filepath"
	"testing"
)

func TestGuideTeachingUpgradeCascadesAndResets(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `DROP TABLE base_guide_topics; DROP TABLE chat_guide_updates;
		DELETE FROM schema_migrations WHERE version>=141;
		INSERT INTO workspaces(id,name,kind,created_at,updated_at) VALUES('d','Documents','workspace',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),('gone','Old','workspace',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO base_guides VALUES('one','d','i','1','{}')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(ctx, `INSERT INTO base_guide_topics VALUES('one','d','r','[]'),('one','gone','r','[]');
		DELETE FROM workspaces WHERE id='gone'`); err != nil {
		t.Fatal(err)
	}
	var topics, guides int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM base_guide_topics), (SELECT COUNT(*) FROM base_guides)`).Scan(&topics, &guides); err != nil || topics != 1 || guides != 1 {
		t.Fatalf("topics %d, guides %d: %v", topics, guides, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["base_guide_topics"] != 1 {
		t.Fatalf("reset: %v %v", counts, err)
	}
}
