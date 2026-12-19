package database

import (
	"context"
	"database/sql"
)

// History stores coverage and scope proofs, never a second copy of a file,
// explanation or AI result. A visit only links to the identical observation.
// Keep anonymous counters even if a file is forgotten while paused.
func (db *DB) migration117AwayHistory(ctx context.Context) error {
	return db.InTransaction(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS away_history (
		 owner TEXT NOT NULL, run TEXT NOT NULL, started TEXT NOT NULL, ended TEXT NOT NULL,
		 outcome TEXT NOT NULL, folders TEXT NOT NULL, PRIMARY KEY(owner,run));
		 CREATE TABLE IF NOT EXISTS away_seen (
		 owner TEXT NOT NULL, scope TEXT NOT NULL, run TEXT NOT NULL, path TEXT, contents INTEGER NOT NULL,
		 priority INTEGER NOT NULL, reused INTEGER NOT NULL, change TEXT NOT NULL, status TEXT NOT NULL,
		 UNIQUE(owner,scope,run,path,contents));
		 CREATE INDEX IF NOT EXISTS away_seen_file ON away_seen(owner,scope,path,contents);
		 INSERT OR IGNORE INTO away_seen SELECT owner,scope,run,path,contents,priority,reused,'',
		 coalesce(CASE WHEN json_valid(result) THEN json_extract(result,'$.status') END,'') FROM away_files;
		 -- Compare physical versions across depths without copying deeper evidence.
		 CREATE TRIGGER IF NOT EXISTS away_seen_add AFTER INSERT ON away_files BEGIN
		 INSERT INTO away_seen VALUES(NEW.owner,NEW.scope,NEW.run,NEW.path,NEW.contents,NEW.priority,NEW.reused,
		 coalesce((SELECT CASE WHEN version=NEW.version THEN 'unchanged' ELSE 'changed' END FROM away_files
		 WHERE owner=NEW.owner AND scope=NEW.scope AND path=NEW.path AND contents<>NEW.contents AND result<>''),'new'),
		 coalesce(CASE WHEN json_valid(NEW.result) THEN json_extract(NEW.result,'$.status') END,''));
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_seen_visit AFTER UPDATE OF run ON away_files WHEN NEW.run<>OLD.run BEGIN
		 INSERT INTO away_seen VALUES(NEW.owner,NEW.scope,NEW.run,NEW.path,NEW.contents,NEW.priority,NEW.reused,
		 CASE WHEN EXISTS(SELECT 1 FROM away_files WHERE owner=NEW.owner AND scope=NEW.scope AND path=NEW.path
		 AND version=NEW.version AND result<>'') THEN 'unchanged' WHEN NEW.version<>OLD.version THEN 'changed' ELSE 'new' END,
		 coalesce(CASE WHEN json_valid(NEW.result) THEN json_extract(NEW.result,'$.status') END,''));
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_seen_progress AFTER UPDATE OF priority ON away_files WHEN NEW.run=OLD.run BEGIN
		 UPDATE away_seen SET priority=NEW.priority, status=coalesce(CASE WHEN json_valid(NEW.result) THEN json_extract(NEW.result,'$.status') END,'')
		 WHERE owner=NEW.owner AND scope=NEW.scope AND run=NEW.run
		 AND path=NEW.path AND contents=NEW.contents;
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_seen_replace AFTER UPDATE OF version,result ON away_files
		 WHEN NEW.version<>OLD.version OR (NEW.result<>OLD.result AND CASE
		 WHEN json_valid(NEW.result) AND json_valid(OLD.result) THEN json_remove(NEW.result,'$.checked')<>json_remove(OLD.result,'$.checked')
		 ELSE 1 END) BEGIN
		 UPDATE away_seen SET path=NULL WHERE owner=OLD.owner AND scope=OLD.scope AND path=OLD.path
		 AND contents=OLD.contents AND run<>NEW.run;
		 END;
		 CREATE TRIGGER IF NOT EXISTS away_seen_forget AFTER DELETE ON away_files BEGIN
		 UPDATE away_seen SET path=NULL WHERE owner=OLD.owner AND scope=OLD.scope AND path=OLD.path AND contents=OLD.contents;
		 END;`)
		return err
	})
}
