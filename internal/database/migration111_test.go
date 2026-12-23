package database

import (
	"path/filepath"
	"testing"
)

func TestAwayUpgradeFromPreview110RetiresFilingAndKeepsProgress(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, &Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	// The preview had the Away tables but still installed Filing's trigger.
	if err = db.migration092FilingExpansion(ctx); err != nil {
		t.Fatal(err)
	}
	const trigger = `SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='economy_filing_remember_registration'`
	var triggers int
	if err = db.QueryRowContext(ctx, trigger).Scan(&triggers); err != nil || triggers != 1 {
		t.Fatalf("preview trigger: %d, error: %v", triggers, err)
	}
	if _, err = db.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version>=111;
	 INSERT INTO away_files(owner,scope,path,contents,version,modified,run,family,priority,result,reused)
	 VALUES('local','scope','example.txt',0,'{}',0,'run','example',2,'checked',0)`); err != nil {
		t.Fatal(err)
	}
	if err = db.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRowContext(ctx, trigger).Scan(&triggers); err != nil || triggers != 0 {
		t.Fatalf("remaining triggers: %d, error: %v", triggers, err)
	}
	var result string
	if err = db.QueryRowContext(ctx, `SELECT result FROM away_files WHERE owner='local' AND path='example.txt'`).Scan(&result); err != nil || result != "checked" {
		t.Fatalf("saved review: %q, error: %v", result, err)
	}
}

func TestAwayUpgradeCreatesNoGrantAndResetClearsEveryRecord(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "profile.db")
	db, err := Open(ctx, &Config{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.ExecContext(ctx, `DROP TABLE away_sessions; DROP TABLE away_coverage; DROP TABLE away_files; DROP TABLE away_inventory;
	 DELETE FROM schema_migrations WHERE version>=111;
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
	 VALUES('local','scope','example.txt',0,'{}',0,'run','example',2,'{}',0);
	 INSERT INTO away_decisions(owner,scope,path,contents,peer,field,value)
	 VALUES('local','scope','example.txt',0,'example.txt','category','budget');
	 INSERT INTO away_learning VALUES('local','workspace');
	 INSERT INTO away_preferences VALUES('rule','local','scope',0,'example.txt','example','budget');
	 INSERT INTO away_ai VALUES('local','run','stamp',1,21,'Finance');
	 INSERT INTO away_saved_links VALUES('local','run','scope','example.txt',0,'');
	 INSERT INTO away_saved_scans VALUES('local','scan','revision','{}');
	 INSERT INTO away_collections(owner,id,scan,name) VALUES('local','view','scan','Receipts');
	 INSERT INTO away_collection_choices VALUES('local','view','scope','object','include');
	 INSERT INTO away_scan_hits VALUES('local','scope','run','example.txt',0,'{}');
	 INSERT INTO away_sharing VALUES('local','run','documents','scope','recipient',0,0,'grant');
	 INSERT INTO away_connections VALUES('local','stamp','confirm','[]')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	counts, err := ResetAppRecords(ctx, path)
	if err != nil || counts["away_inventory"] != 1 || counts["away_sessions"] != 1 || counts["away_files"] != 1 || counts["away_decisions"] != 1 ||
		counts["away_sharing"] != 1 || counts["away_connections"] != 1 || counts["away_scan_hits"] != 1 || counts["away_saved_scans"] != 1 || counts["away_saved_links"] != 1 || counts["away_collections"] != 1 || counts["away_collection_choices"] != 1 ||
		counts["away_learning"] != 1 || counts["away_preferences"] != 1 || counts["away_ai"] != 1 || counts["away_coverage"] != 1 || counts["library_sources"] != 1 {
		t.Fatal(counts, err)
	}
}
