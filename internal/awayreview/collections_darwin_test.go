package awayreview

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func collectionRequest(r CollectionRequest) Request {
	return Request{Action: "collection", Collection: &r}
}

func makeCollection(t *testing.T, s *Service, d Definition) string {
	t.Helper()
	r := collectionRequest(CollectionRequest{Name: "My papers", Source: &d.ScanRef})
	r.Revision = s.revision
	return scanDo(t, s, r).Collection.ID
}

func TestCollectionPrivateAndExplicit(t *testing.T) {
	s, _, d := singleSaved(t)
	s.host.Analyzer = func() Processor { t.Fatal("unexpected model lookup"); return Processor{} }
	list := collectionRequest(CollectionRequest{})
	if len(scanDo(t, s, list).Collections) != 0 {
		t.Fatal("implicit collection")
	}
	for _, name := range []string{"", " bad", "two\nlines"} {
		r := collectionRequest(CollectionRequest{Name: name, Source: &d.ScanRef})
		r.Revision = s.revision
		rejectScan(t, s, r)
	}
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	v := scanDo(t, s, open)
	if v.Collection.Ended != "" || v.Matches != nil || s.worker != nil || v.Collection.Source.ID != d.ID {
		t.Fatal(v)
	}
	if _, err := s.Do(t.Context(), "other", open); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	if scanDo(t, s, Request{Action: "summary"}).Collections != nil {
		t.Fatal("collection in summary")
	}
	first := finishSaved(t, s, savedRequest(t, s, d, true))
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if got := scanDo(t, next, list).Collections; len(got) != 1 || got[0].ID != id {
		t.Fatal(got)
	}
	v = scanDo(t, next, open)
	if v.Collection.Ended == "" || len(v.Matches.Items) != 1 || next.worker != nil {
		t.Fatal(v)
	}
	item := v.Matches.Items[0]
	if item.Quotes != nil || !item.Text {
		t.Fatal(item)
	}
	inspect := collectionRequest(CollectionRequest{ID: id, File: &item.Ref})
	if len(scanDo(t, next, inspect).Matches.Items[0].Quotes) == 0 {
		t.Fatal("missing citation")
	}
	rejectScan(t, next, Request{Action: "scan-inspect", Review: first.Review, Citation: &item.Ref})
	rejectScan(t, next, collectionRequest(CollectionRequest{ID: makeCollection(t, next, d), File: &item.Ref}))
	d.Question = "Revised"
	d = saveDefinition(t, next, d)
	rejectScan(t, next, inspect)
	if scanDo(t, next, open).Matches != nil {
		t.Fatal("old edit shown")
	}
	scanDo(t, next, Request{Action: "scan-delete", Revision: next.revision, SavedScan: &d.ScanRef})
	rejectScan(t, next, open)
	if len(scanDo(t, next, list).Collections) != 0 {
		t.Fatal("orphaned collection")
	}
}

func TestCollectionMetadataClueIsNotAPassage(t *testing.T) {
	s, scope, d := singleSaved(t)
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Invoice tax year 2025.txt"), []byte("Not supporting text."), 0600); err != nil {
		t.Fatal(err)
	}
	id := makeCollection(t, s, d)
	finishSaved(t, s, savedRequest(t, s, d, false))
	items := scanDo(t, s, collectionRequest(CollectionRequest{ID: id})).Matches.Items
	if len(items) != 1 || items[0].Text || len(items[0].Filename) == 0 || items[0].Status != "metadata" {
		t.Fatal(items)
	}
	detail := scanDo(t, s, collectionRequest(CollectionRequest{ID: id, File: &items[0].Ref}))
	if len(detail.Matches.Items[0].Quotes) != 0 {
		t.Fatal(detail.Matches)
	}
}

func TestCollectionRejectsInvalidEvidence(t *testing.T) {
	s, scope, d := singleSaved(t)
	finishSaved(t, s, savedRequest(t, s, d, true))
	id := makeCollection(t, s, d)
	open := collectionRequest(CollectionRequest{ID: id})
	item := scanDo(t, s, open).Matches.Items[0]
	inspect := collectionRequest(CollectionRequest{ID: id, File: &item.Ref})
	check := func() {
		t.Helper()
		rejectScan(t, s, inspect)
		if got := scanDo(t, s, open); len(got.Matches.Items) != 0 || (!got.Matches.Limited && got.Folders[0].Problem == "") {
			t.Fatal(got)
		}
	}
	scope.Instance = "other"
	check()
	scope.Instance = "seat"
	before := scope.Root.Exclude
	scope.Root.Exclude = append(before, "Paper.txt")
	check()
	scope.Root.Exclude = before
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Paper.txt"), []byte("not the invoice"), 0600); err != nil {
		t.Fatal(err)
	}
	check()
}
