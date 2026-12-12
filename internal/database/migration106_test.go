package database

import (
	"path/filepath"
	"testing"
)

func TestLibraryUpgradePreservesFilenameOnlyAndResetPurgesDerivedData(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "library.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	// Recreate the previous installation with one existing names-only grant.
	_, err = db.ExecContext(ctx, `DROP TABLE library_sources; DROP TABLE library_views;
 DELETE FROM schema_migrations WHERE version>=106;
 INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES('a','local','synthetic','w',1,'ready')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	var names, contents int
	if err = db.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM filename_sources),(SELECT count(*) FROM library_sources)`).Scan(&names, &contents); err != nil || names != 1 || contents != 0 {
		t.Fatal(names, contents, err)
	}
	_, err = db.ExecContext(ctx, `INSERT INTO library_sources(source,epoch,exclusions,snapshot)VALUES('a','e','[]','{}');
 INSERT INTO library_views(owner,id,revision,saved)VALUES('local','v','r','{}')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["library_sources"] != 1 || counts["library_views"] != 1 || counts["filename_sources"] != 1 {
		t.Fatal("reset", counts, err)
	}
}
