package awayreview

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCollectionHighlightsOnlyProvenNewInThisScan(t *testing.T) {
	s, scope, d := singleSaved(t)
	put := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(scope.Root.Path, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("Old.txt", "something else")
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	finishSaved(t, s, savedRequest(t, s, d, true))
	baseline := scanDo(t, s, open)
	if len(baseline.Matches.Items) != 1 || baseline.Matches.Items[0].Change != "" {
		t.Fatal(baseline.Matches)
	}
	put("Old.txt", "Invoice for tax year 2025. Changed non-match.")
	put("Paper.txt", "Invoice for tax year 2025. Changed match.")
	put("Fresh.txt", "Invoice for tax year 2025. New.")
	away := savedRequest(t, s, d, true)
	away.Action = "activate"
	visit := finishSaved(t, s, away)
	if isScan(visit.Review) {
		t.Fatal("not Away")
	}
	check := func(service *Service) string {
		t.Helper()
		v := scanDo(t, service, open)
		if len(v.Matches.Items) != 3 || v.Collection.Ended == baseline.Collection.Ended {
			t.Fatal(v.Matches)
		}
		for _, item := range v.Matches.Items {
			if (item.Change == "new") != (item.Name == "Fresh.txt") || item.Unchecked {
				t.Fatal(item)
			}
		}
		return v.Collection.Ended
	}
	ended := check(s)
	endReview(t, s)
	// A fresh inventory for a different question cannot advance this one.
	runQuestion(t, s, "unrelated", &Criteria{Keywords: []string{"else"}}, true)
	next := New(s.db, s.resolve, s.host)
	if check(next) != ended {
		t.Fatal("wrong refresh time")
	}
	next.Close()
	put("Manual.txt", "Invoice for tax year 2025. Manual addition.")
	if err := os.Rename(filepath.Join(scope.Root.Path, "Fresh.txt"), filepath.Join(scope.Root.Path, "Renamed.txt")); err != nil {
		t.Fatal(err)
	}
	finishSaved(t, s, savedRequest(t, s, d, true))
	items := scanDo(t, s, open).Matches.Items
	if len(items) != 4 || items[0].Name != "Manual.txt" || items[0].Change != "new" {
		t.Fatal(items)
	}
	for _, item := range items[1:] {
		if item.Change != "" || item.Unchecked {
			t.Fatal(item)
		}
	}
}

func TestCollectionInterruptedKeepsOnlyCurrentEarlierFiles(t *testing.T) {
	s, scope, d := singleSaved(t)
	notes := filepath.Join(scope.Root.Path, "Notes.txt")
	if err := os.WriteFile(notes, []byte("manual"), 0600); err != nil {
		t.Fatal(err)
	}
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	finishSaved(t, s, savedRequest(t, s, d, true))
	other := scanDo(t, s, collectionRequest(CollectionRequest{ID: id, Others: true})).Matches.Items[0]
	scanDo(t, s, chooseFile(s, id, other, "include", true))
	for range 2 {
		ack := scanDo(t, s, savedRequest(t, s, d, true))
		s.worker.stop()
		scanDo(t, s, Request{Action: "scan-stop", Revision: ack.Revision, Review: ack.Review})
		v := scanDo(t, s, open)
		if v.Collection.Outcome != "interrupted" || len(v.Matches.Items) != 2 {
			t.Fatal(v.Collection, v.Matches)
		}
		for _, item := range v.Matches.Items {
			if !item.Unchecked || item.Change != "" {
				t.Fatal(item)
			}
			if !item.NonMatch {
				rejectScan(t, s, chooseFile(s, id, item, "exclude", false))
				detail := scanDo(t, s, collectionRequest(CollectionRequest{ID: id, File: &item.Ref}))
				if len(detail.Matches.Items[0].Quotes) == 0 {
					t.Fatal("prior evidence missing")
				}
			}
		}
	}
	if err := os.Remove(notes); err != nil {
		t.Fatal(err)
	}
	if items := scanDo(t, s, open).Matches.Items; len(items) != 1 || items[0].Name != "Paper.txt" {
		t.Fatal(items)
	}
	finishSaved(t, s, savedRequest(t, s, d, true))
	if item := scanDo(t, s, open).Matches.Items[0]; item.Unchecked || item.Change != "" {
		t.Fatal(item)
	}
	finishSaved(t, s, savedRequest(t, s, d, false))
	if items := scanDo(t, s, open).Matches.Items; len(items) != 0 {
		t.Fatal("depth leak", items)
	}
}

func TestCollectionPartialListingDoesNotEraseOrReauthorize(t *testing.T) {
	s, scope, d := singleSaved(t)
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	finishSaved(t, s, savedRequest(t, s, d, true))
	// Model the folder limit: a new, published list with no entry for the
	// old file. Only its existing, still-current version may be shown.
	partial := func() {
		t.Helper()
		ack := scanDo(t, s, savedRequest(t, s, d, true))
		s.worker.stop()
		if _, err := s.db.Exec(`UPDATE away_coverage SET run=?,problem='Partial coverage' WHERE owner='me'`, ack.Review); err != nil {
			t.Fatal(err)
		}
		scanDo(t, s, Request{Action: "scan-stop", Review: ack.Review, Revision: ack.Revision})
	}
	partial()
	if items := scanDo(t, s, open).Matches.Items; len(items) != 1 || !items[0].Unchecked {
		t.Fatal(items)
	}
	ack := scanDo(t, s, savedRequest(t, s, d, true))
	scanDo(t, s, Request{Action: "scan-stop", Review: ack.Review, Revision: ack.Revision})
	v := scanDo(t, s, open)
	if len(v.Matches.Items) != 1 || !v.Matches.Items[0].Unchecked {
		t.Fatal(v.Matches)
	}
	inspect := collectionRequest(CollectionRequest{ID: id, File: &v.Matches.Items[0].Ref})
	if len(scanDo(t, s, inspect).Matches.Items[0].Quotes) == 0 {
		t.Fatal("no earlier citation")
	}
	scope.Instance = "revoked"
	rejectScan(t, s, inspect)
	scope.Instance = "seat"
	finishSaved(t, s, savedRequest(t, s, d, false))
	partial()
	if items := scanDo(t, s, open).Matches.Items; len(items) != 0 {
		t.Fatal("earlier depth restored", items)
	}
}

func TestCollectionOneTimeGrantDoesNotFollowNextPick(t *testing.T) {
	s, _ := chosenFixture(t)
	d := taxScan()
	d.Folders = []string{chosenKey}
	d.Criteria = Criteria{Identifiers: []string{"PINE-422"}}
	d = saveDefinition(t, s, d)
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	pick := func() {
		start := chosenStart(t, s, true)
		start.SavedScan = &d.ScanRef
		finishChosen(t, s, start)
	}
	pick()
	item := scanDo(t, s, open).Matches.Items[0]
	inspect := collectionRequest(CollectionRequest{ID: id, File: &item.Ref})
	if len(scanDo(t, s, inspect).Matches.Items[0].Quotes) == 0 {
		t.Fatal("no current evidence")
	}
	scanDo(t, s, chooseFile(s, id, item, "exclude", false))
	pick()
	rejectScan(t, s, inspect)
	if items := scanDo(t, s, open).Matches.Items; len(items) != 1 || items[0].Manual != "" || items[0].Change != "" {
		t.Fatal(items)
	}
	var choices int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_collection_choices`).Scan(&choices); err != nil || choices != 0 {
		t.Fatal(choices, err)
	}
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if v := scanDo(t, next, open); v.Matches != nil || v.Collection.Ended != "" {
		t.Fatal(v)
	}
}
