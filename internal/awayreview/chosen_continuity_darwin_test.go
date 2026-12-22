package awayreview

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func TestChosenConsentEpochCannotRevert(t *testing.T) {
	s, _ := chosenFixture(t)
	v := finishChosen(t, s, chosenStart(t, s, true))
	start := chosenStart(t, s, true)
	// No check during the denial. Both grants must still expire when the
	// original list is restored under a new Library consent epoch.
	if _, err := s.db.Exec(`UPDATE library_sources SET exclusions='["Project/In"]', epoch='second';
	 UPDATE library_sources SET exclusions='["Project/Omit"]', epoch='third'`); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, start)
	if r := scanDo(t, s, Request{Action: "scan-report", Review: v.Review}); r.References.Count != 0 || !r.References.Incomplete {
		t.Fatal(r)
	}
}

func TestChosenWorkspaceRevokesUninspectedSibling(t *testing.T) {
	s, dir := chosenFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "In", "more.txt"), []byte("Reference: TREE-233"), 0600); err != nil {
		t.Fatal(err)
	}
	v := finishChosen(t, s, chosenStart(t, s, true))
	rows := referenceView(t, s, v.Review, ReferenceFilter{}).References.Items
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	marker := filepath.Join(dir, "In", "workspace.json")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, Request{Action: "scan-reference", Review: v.Review, Citation: &rows[0].Ref})
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, Request{Action: "scan-reference", Review: v.Review, Citation: &rows[1].Ref})
}

func TestChosenMetadataLossDuringProjectionHidesEntireReport(t *testing.T) {
	s, _ := chosenFixture(t)
	start := chosenStart(t, s, false)
	start.Criteria = &Criteria{Types: []string{"receipt"}}
	v := finishChosen(t, s, start)
	if len(v.Matches.Items) != 1 {
		t.Fatal(v)
	}
	original := s.host.ChosenRoot
	checks := 0
	s.host.ChosenRoot = func(ctx context.Context, owner, path string) (filesearch.AwayRoot, error) {
		checks++
		if checks == 2 {
			return filesearch.AwayRoot{}, filesearch.ErrUnavailable
		}
		return original(ctx, owner, path)
	}
	lost := scanDo(t, s, Request{Action: "scan-report", Review: v.Review})
	if lost.Matches != nil || lost.Folders[0].Location != "" || lost.Folders[0].Problem != accessLost || !lost.References.Incomplete {
		t.Fatal(lost)
	}
}

func TestChosenPausedReferencesAndQuestionRevocation(t *testing.T) {
	s, dir := chosenFixture(t)
	start := chosenStart(t, s, true)
	start.Criteria = &Criteria{Identifiers: []string{"PINE-422"}}
	v := scanDo(t, s, start)
	paused := scanDo(t, s, Request{Action: "scan-pause", Revision: v.Revision, Review: v.Review})
	run, err := s.load(t.Context(), "me")
	if err != nil || run.Criteria == nil {
		t.Fatal(err, run)
	}
	// Checkpoint the file but leave the review unarchived.
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	items := referenceView(t, s, v.Review, ReferenceFilter{}).References.Items
	if len(items) != 1 {
		t.Fatal(items)
	}
	ref := Request{Action: "scan-reference", Review: v.Review, Citation: &items[0].Ref}
	if scanDo(t, s, ref).Folders[0].Findings[0].Understanding.Reference != "PINE-422" {
		t.Fatal("live reference did not open")
	}
	if err := os.Rename(dir, dir+"-removed"); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, ref)
	var absent bool
	if err := s.db.QueryRow(`SELECT json_type(session,'$.Criteria') IS NULL FROM away_sessions`).Scan(&absent); err != nil || !absent {
		t.Fatal(err, absent)
	}
	scanDo(t, s, Request{Action: "scan-stop", Revision: paused.Revision, Review: v.Review})
	var criteria string
	if err := s.db.QueryRow(`SELECT criteria FROM away_history`).Scan(&criteria); err != nil || criteria != "" {
		t.Fatal(criteria, err)
	}
}

func TestChosenCrashAndFailedCleanup(t *testing.T) {
	for _, mode := range []string{"crash", "retry"} {
		t.Run(mode, func(t *testing.T) {
			s, dir := chosenFixture(t)
			start := chosenStart(t, s, true)
			start.Criteria = &Criteria{Identifiers: []string{"PINE-422"}}
			v := finishChosen(t, s, start)
			if len(v.Matches.Items) != 1 {
				t.Fatal(v.Matches)
			}
			if mode == "crash" {
				// Reopen without calling Close on the original process.
				s = New(s.db, s.resolve, s.host)
				defer s.Close()
			} else {
				if _, err := s.db.Exec(`CREATE TRIGGER hold_purge BEFORE DELETE ON away_files BEGIN SELECT RAISE(ABORT,'busy'); END;`); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(dir, dir+"-removed"); err != nil {
					t.Fatal(err)
				}
				rejectScan(t, s, Request{Action: "scan-inspect", Review: v.Review, Citation: &v.Matches.Items[0].Ref})
				if _, err := s.db.Exec(`DROP TRIGGER hold_purge`); err != nil {
					t.Fatal(err)
				}
			}
			lost := scanDo(t, s, Request{Action: "scan-report", Review: v.Review})
			if lost.Matches != nil || lost.Folders[0].Problem != accessLost || lost.Folders[0].Progress.Total != 1 {
				t.Fatal(lost)
			}
			var n int
			if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM away_files) + (SELECT count(*) FROM away_scan_hits) +
			 (SELECT count(*) FROM away_seen WHERE path IS NOT NULL) + (SELECT count(*) FROM away_history WHERE criteria<>'')`).Scan(&n); err != nil || n != 0 {
				t.Fatal(err, n)
			}
		})
	}
}
