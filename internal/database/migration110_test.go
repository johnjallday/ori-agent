package database

import (
	"path/filepath"
	"testing"
)

func TestAwayUpgradeCreatesNoGrantAndResetClearsEveryRecord(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.ExecContext(ctx, `DROP TABLE away_sessions; DROP TABLE away_coverage; DROP TABLE away_files; DROP TABLE away_inventory;
	 DELETE FROM schema_migrations WHERE version>=110;
	 INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES('s','local','synthetic','w',1,'ready');
	 INSERT INTO library_sources(source,epoch,exclusions,snapshot) VALUES('s','e','[]','{}')`)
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
	var count int
	if err = db.QueryRowContext(ctx, `SELECT count(*) FROM away_sessions`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	_, err = db.ExecContext(ctx, `INSERT INTO away_sessions(owner,session) VALUES('local','{}');
	 INSERT INTO away_coverage(owner,scope,run,problem) VALUES('local','scope','run','');
	 INSERT INTO away_inventory(owner,path,version,modified,family) VALUES('local','example.txt','{}',0,'example');
	 INSERT INTO away_files(owner,scope,path,contents,version,modified,run,family,priority,result,reused)
	 VALUES('local','scope','example.txt',0,'{}',0,'run','example',2,'{}',0)`)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["away_inventory"] != 1 || counts["away_sessions"] != 1 || counts["away_files"] != 1 || counts["away_coverage"] != 1 || counts["library_sources"] != 1 {
		t.Fatal(counts, err)
	}
}
