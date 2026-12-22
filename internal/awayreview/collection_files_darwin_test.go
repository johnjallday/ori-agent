package awayreview

import (
	"os"
	"path/filepath"
	"testing"
)

func chooseFile(s *Service, id string, item ScanMatch, choice string, others bool) Request {
	r := collectionRequest(CollectionRequest{ID: id, File: &item.Ref, Choice: choice, Others: others})
	r.Revision = s.revision
	return r
}

func TestCollectionChoicesFollowOnlyTheApprovedObject(t *testing.T) {
	s, scope, d := singleSaved(t)
	other := filepath.Join(scope.Root.Path, "Notes.txt")
	put := func(path, body string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put(other, "something else")
	id := makeCollection(t, s, d)
	independent := makeCollection(t, s, d)
	finishSaved(t, s, savedRequest(t, s, d, true))
	inside := collectionRequest(CollectionRequest{ID: id})
	outside := collectionRequest(CollectionRequest{ID: id, Others: true})
	hit := scanDo(t, s, inside).Matches.Items[0]
	miss := scanDo(t, s, outside).Matches.Items[0]
	if miss.Name != "Notes.txt" || !miss.NonMatch || miss.Text || miss.Quotes != nil {
		t.Fatal(miss)
	}
	rejectScan(t, s, chooseFile(s, id, hit, "include", false))
	rejectScan(t, s, chooseFile(s, independent, miss, "include", true))
	rejectScan(t, s, chooseFile(s, id, miss, "exclude", true))
	scanDo(t, s, chooseFile(s, id, miss, "include", true))
	rejectScan(t, s, chooseFile(s, id, miss, "include", true))
	for _, item := range scanDo(t, s, inside).Matches.Items {
		if !item.NonMatch {
			hit = item
		}
	}
	scanDo(t, s, chooseFile(s, id, hit, "exclude", false))
	if items := scanDo(t, s, collectionRequest(CollectionRequest{ID: independent})).Matches.Items; len(items) != 1 || items[0].Name != "Paper.txt" || items[0].Manual != "" {
		t.Fatal(items)
	}
	check := func(service *Service) {
		t.Helper()
		items := scanDo(t, service, inside).Matches.Items
		if len(items) != 1 || items[0].Name != "Notes.txt" || items[0].Manual != "include" || !items[0].NonMatch {
			t.Fatal(items)
		}
		items = scanDo(t, service, outside).Matches.Items
		if len(items) != 1 || items[0].Manual != "exclude" || items[0].Name != "Paper.txt" {
			t.Fatal(items)
		}
	}
	check(s)
	put(other, "still not an invoice")
	finishSaved(t, s, savedRequest(t, s, d, true))
	next := New(s.db, s.resolve, s.host)
	check(next)
	next.Close()
	old := scanDo(t, s, inside).Matches.Items[0]
	if err := os.Rename(other, filepath.Join(scope.Root.Path, ".old")); err != nil {
		t.Fatal(err)
	}
	put(other, "replacement")
	rejectScan(t, s, chooseFile(s, id, old, "clear", false))
	if len(scanDo(t, s, inside).Matches.Items) != 0 {
		t.Fatal("stale manual inclusion")
	}
	finishSaved(t, s, savedRequest(t, s, d, true))
	if len(scanDo(t, s, inside).Matches.Items) != 0 {
		t.Fatal("choice transferred to replacement")
	}
	for _, x := range scanDo(t, s, outside).Matches.Items {
		if x.Manual == "exclude" {
			scanDo(t, s, chooseFile(s, id, x, "clear", true))
		}
	}
	if items := scanDo(t, s, inside).Matches.Items; len(items) != 1 || items[0].Manual != "" || items[0].Name != "Paper.txt" {
		t.Fatal(items)
	}
}

func TestCollectionForgetErasesChoiceWithoutForeignKeys(t *testing.T) {
	s, scope, d := singleSaved(t)
	finishSaved(t, s, savedRequest(t, s, d, true))
	id := makeCollection(t, s, d)
	if _, err := s.db.Exec(`PRAGMA foreign_keys=OFF`); err != nil {
		t.Fatal(err)
	}
	exclude := func() {
		item := scanDo(t, s, collectionRequest(CollectionRequest{ID: id})).Matches.Items[0]
		scanDo(t, s, chooseFile(s, id, item, "exclude", false))
	}
	gone := func() {
		t.Helper()
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM away_collection_choices`).Scan(&n); err != nil || n != 0 {
			t.Fatal(n, err)
		}
	}
	exclude()
	q := FileRequest{Key: "documents", Workspace: scope.Workspace}
	change(t, s, fileNamed(t, s, q, "Paper.txt"), FileEdit{Action: "forget"})
	gone()
	finishSaved(t, s, savedRequest(t, s, d, true))
	exclude()
	scanDo(t, s, Request{Action: "forget", Revision: s.revision})
	gone()
	rejectScan(t, s, collectionRequest(CollectionRequest{ID: id}))
}
