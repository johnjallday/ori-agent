package database

import "testing"

// Observe shipped migration 114 while Away previews used 114 and 115.
// Both histories must upgrade without granting consent or losing decisions.
func TestObserveAndAwayUpgradeFromOverlappingVersions(t *testing.T) {
	const withoutAI = `DROP TRIGGER away_ai_forget; DROP TRIGGER away_ai_end; DROP TABLE away_ai;`
	const awayPreview = `DROP TABLE observe_selection;
		INSERT INTO away_learning VALUES('local','workspace');
		INSERT INTO away_preferences VALUES('rule','local','scope',0,'receipt.txt','receipt','Travel');`
	for _, tc := range []struct {
		name, setup                      string
		version, paired, learning, cents int
	}{
		{"observe114", withoutAI + `DROP TRIGGER away_preference_delete; DROP TRIGGER away_preference_replace;
			DROP TABLE away_learning; DROP TABLE away_preferences;
			INSERT INTO observe_selection VALUES(1,'home','vault','generation');`, 114, 1, 0, 0},
		{"away114", awayPreview + withoutAI, 114, 0, 1, 0},
		{"away115", awayPreview + `INSERT INTO away_ai VALUES('local','run','stamp',1,21,'');`, 115, 0, 1, 21},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db, err := Open(ctx, &Config{InMemory: true})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = db.Close() })
			if _, err := db.ExecContext(ctx, tc.setup); err != nil {
				t.Fatal(err)
			}
			if _, err := db.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version > ?`, tc.version); err != nil {
				t.Fatal(err)
			}
			if err := db.migrate(ctx); err != nil {
				t.Fatal(err)
			}
			var paired, learning, rules, cents int
			err = db.QueryRowContext(ctx, `SELECT
				(SELECT count(*) FROM observe_selection WHERE generation='generation'),
				(SELECT count(*) FROM away_learning),
				(SELECT count(*) FROM away_preferences WHERE suggestion='Travel'),
				(SELECT coalesce(sum(cents),0) FROM away_ai)`).Scan(&paired, &learning, &rules, &cents)
			if err != nil || paired != tc.paired || learning != tc.learning || rules != tc.learning || cents != tc.cents {
				t.Fatalf("pairings=%d learning=%d rules=%d cents=%d err=%v", paired, learning, rules, cents, err)
			}
			if reset, err := InspectReset(ctx, db.DB); err != nil || len(reset.Problems) != 0 {
				t.Fatalf("reset inspection: %v, %v", reset.Problems, err)
			}
		})
	}
}
