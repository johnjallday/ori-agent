package database

import (
	"path/filepath"
	"testing"
)

// Neither an outstanding confirmation nor an old workspace receipt may
// survive a reset of the installation's app records.
func TestMusicProjectReviewsUpgradeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "DROP TABLE music_project_reviews; DELETE FROM schema_migrations WHERE version>=135"); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"reviewed", "started", "complete"} {
		if _, err := db.ExecContext(ctx, `INSERT INTO music_project_reviews
		(token,owner_id,base_id,draft,child_id,state,expires) VALUES (?,'local','base','{}','child',?,1)`, state, state); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["music_project_reviews"] != 3 {
		t.Fatalf("reset receipts: count %d, error %v", counts["music_project_reviews"], err)
	}
}
