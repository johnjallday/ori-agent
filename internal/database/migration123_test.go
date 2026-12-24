package database

import (
	"path/filepath"
	"testing"
)

func TestSavedPlacesUpgradeRulesAndReset(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// A profile from before this version, with a link and a collection in it.
	if _, err := db.ExecContext(ctx, `DROP TABLE saved_place_members; DROP TABLE saved_place_links; DROP TABLE saved_places;
		DELETE FROM schema_migrations WHERE version>=123;
		INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms)
			VALUES('local','maps','https://example.com/maps','t','n',1,1,1),('local','reel','https://example.com/reel','','',1,1,1),
			('other','maps','https://example.com/maps','','',1,1,1);
		INSERT INTO saved_link_collections VALUES('local','c','Later','later')`); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO saved_places(owner_id,id,name,area,note,revision,created_at_ms,updated_at_ms)
			VALUES('local','a','A','','',1,1,1),('local','b','A','','',1,1,1);
		INSERT INTO saved_place_links VALUES('local','a','maps','destination'),('local','a','reel','post'),('local','b','reel','post');
		INSERT INTO saved_place_members VALUES('local','a','c')`); err != nil {
		t.Fatal(err)
	}
	for name, statement := range map[string]string{
		"a second place with the same destination": `INSERT INTO saved_place_links VALUES('local','b','maps','destination')`,
		"a destination as another place's post":    `INSERT INTO saved_place_links VALUES('local','b','maps','post')`,
		"another place's post as a destination":    `DELETE FROM saved_place_links WHERE place_id='b'; INSERT INTO saved_place_links VALUES('local','b','reel','destination')`,
		"a second destination":                     `INSERT INTO saved_links(owner_id,id,url,title,note,revision,created_at_ms,updated_at_ms) VALUES('local','x','https://example.com/x','','',1,1,1); INSERT INTO saved_place_links VALUES('local','a','x','destination')`,
		"a link of another owner":                  `INSERT INTO saved_place_links VALUES('other','a','maps','post')`,
		"a collection of another owner":            `INSERT INTO saved_place_members VALUES('other','a','c')`,
	} {
		if _, err := db.ExecContext(ctx, statement); err == nil {
			t.Errorf("the schema accepted %s", name)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"saved_places", "saved_place_links", "saved_place_members"} {
		if counts[table] == 0 {
			t.Errorf("reset removed nothing from %s", table)
		}
	}
	db, err = Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var left int
	if err := db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM saved_places)+(SELECT COUNT(*) FROM saved_place_links)+(SELECT COUNT(*) FROM saved_place_members)`).Scan(&left); err != nil || left != 0 {
		t.Fatal("rows left after reset", left, err)
	}
	inspection, err := InspectReset(ctx, db.DB)
	if err != nil || len(inspection.Problems) != 0 {
		t.Fatal("reset inspection", inspection.Problems, err)
	}
}
