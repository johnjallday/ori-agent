package database

import (
	"path/filepath"
	"testing"
)

// A profile that stopped at 122 (saved links, already on dev) must still gain
// the scan question records.
func TestScanQuestionsUpgradeFromSavedLinks(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{Path: filepath.Join(t.TempDir(), "profile.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.ExecContext(ctx, `DROP TRIGGER away_hit_replace; DROP TRIGGER away_hit_forget;
		DROP TABLE away_scan_hits; ALTER TABLE away_history DROP COLUMN criteria;
		DELETE FROM schema_migrations WHERE version>=123`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `SELECT criteria FROM away_history; SELECT evidence FROM away_scan_hits`); err != nil {
		t.Fatal(err)
	}
	var added int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE name IN ('away_hit_replace','away_hit_forget','saved_links')`).Scan(&added); err != nil || added != 3 {
		t.Fatal("upgrade left objects missing", added, err)
	}
}
