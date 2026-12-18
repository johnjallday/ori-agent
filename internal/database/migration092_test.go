package database

import (
	"path/filepath"
	"testing"
)

func TestMigration092InventoriesFilingClaimsForReset(t *testing.T) {
	db, err := Open(t.Context(), &Config{Path: filepath.Join(t.TempDir(), "expansion.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.migration092FilingExpansion(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(t.Context(), `INSERT INTO economy_filing_claims
		(id, owner_user_id, request_id, workspace_id, base_cost, cost, plan_json)
		VALUES ('old', 'local', 'request', 'saved', 7, 7, '{}')`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := db.runMigration(t.Context(), 110); err != nil {
			t.Fatal(err)
		}
		var triggers, unchanged int
		err := db.QueryRowContext(t.Context(), `SELECT
			(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='economy_filing_remember_registration'),
			(SELECT count(*) FROM economy_filing_claims WHERE id='old' AND state='building' AND cost=7 AND registered=0)`).Scan(&triggers, &unchanged)
		if err != nil || triggers != 0 || unchanged != 1 {
			t.Fatalf("registration triggers: %d, retained pending claims: %d: %v", triggers, unchanged, err)
		}
	}
	inspection, err := InspectReset(t.Context(), db.DB)
	if err != nil || len(inspection.Problems) != 0 || inspection.Counts["economy_filing_claims"] == nil {
		t.Fatalf("claim missing from reset inspection: %+v %v", inspection, err)
	}
}
