package database

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestSavedLinkPicturesUpgradeResumeAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// A profile from before this version, with two saves.
	if _, err := db.ExecContext(ctx, `DROP TABLE saved_link_pictures;
		DELETE FROM schema_migrations WHERE version>=130;
		INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms,pinned)
		VALUES('local','a','https://example.com/a','t','n',3,1,2,1),('local','b','https://example.com/b','','',1,1,1,0)`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	version := strings.Repeat("0", 32)
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_link_pictures VALUES('local','a',?,x'01')`, version); err != nil {
		t.Fatal(err)
	}
	// A start that stopped before recording the version runs it again.
	if _, err := db.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version>=130`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var saves, pictures int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM saved_links WHERE title||note||revision||pinned IN ('tn31','10')),
		(SELECT COUNT(*) FROM saved_link_pictures)`).Scan(&saves, &pictures); err != nil || saves != 2 || pictures != 1 {
		t.Fatal("after the upgrade", saves, pictures, err)
	}
	for name, statement := range map[string]string{
		"a save that is not there": `INSERT INTO saved_link_pictures VALUES('local','c','` + version + `',x'01')`,
		"another owner's save":     `INSERT INTO saved_link_pictures VALUES('other','b','` + version + `',x'01')`,
		"no bytes":                 `INSERT INTO saved_link_pictures VALUES('local','b','` + version + `',x'')`,
		"too many bytes":           `INSERT INTO saved_link_pictures VALUES('local','b','` + version + `',zeroblob(131073))`,
	} {
		if _, err := db.ExecContext(ctx, statement); err == nil {
			t.Errorf("the schema accepted a picture for %s", name)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if counts, err := ResetAppRecords(ctx, path); err != nil || counts["saved_link_pictures"] != 1 || counts["saved_links"] != 2 {
		t.Fatal("reset", counts["saved_link_pictures"], counts["saved_links"], err)
	}
}
