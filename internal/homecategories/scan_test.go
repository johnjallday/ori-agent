package homecategories

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

func TestNestedSelectionRetainsOneFolderAndReplacementLosesApproval(t *testing.T) {
	home := t.TempDir()
	documents := filepath.Join(home, "Documents")
	tax := filepath.Join(documents, "Tax Returns")
	if err := os.MkdirAll(tax, 0o750); err != nil {
		t.Fatal(err)
	}
	scan := func(nested bool) Review {
		t.Helper()
		opts := folderdigest.SurveyOptions{SelectedOnly: true, Roots: []folderdigest.SurveyRoot{{Key: "documents", Path: documents}}}
		keys := []string{"documents"}
		if nested {
			opts.Roots = append(opts.Roots, folderdigest.SurveyRoot{Key: "music", Path: tax})
			keys = append(keys, "music")
		}
		result, err := folderdigest.SurveyHome(t.Context(), home, opts)
		if err != nil {
			t.Fatal(err)
		}
		r := FromSurvey("one", keys, result)
		if len(r.Folders) != 1 || r.Folders[0].Category != "Tax" || r.Folders[0].Path != tax {
			t.Fatal(r)
		}
		return r
	}
	d := Document{Review: Review{Revision: "one"}, Corrections: map[string]string{}}
	d.Scanned(scan(false))
	id := d.Review.Folders[0].ID
	if err := d.Edit(Edit{Kind: "rename", From: "Tax", To: "Filings"}); err != nil {
		t.Fatal(err)
	}
	if err := d.Share(Choices{Names: []string{"Filings"}, IDs: []string{id}}); err != nil {
		t.Fatal(err)
	}
	d.Scanned(scan(true))
	if d.Review.Folders[0].Category != "Filings" || len(d.Review.currentSharing().Locations) != 1 {
		t.Fatal(d.Review)
	}
	if err := os.Remove(tax); err != nil {
		t.Fatal(err)
	}
	// Leave at least one filesystem clock tick between the two births.
	time.Sleep(20 * time.Millisecond)
	if err := os.Mkdir(tax, 0o750); err != nil {
		t.Fatal(err)
	}
	d.Scanned(scan(true))
	if d.Review.Folders[0].ID == id || d.Review.Folders[0].Category != "Tax" || len(d.Review.currentSharing().Locations) != 0 {
		t.Fatal("replacement inherited the previous folder", d.Review)
	}
}

func TestHomeCategoriesScanDetailsStayLocalAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "local.db")
	const private = "/Documents/Archive/not-listed"
	observed := folderdigest.Survey{
		Places: []folderdigest.SurveyPlace{
			{Key: "documents", Identity: "root", State: folderdigest.SurveyRead, Path: "/Documents"},
			{In: "documents", Identity: "child", State: folderdigest.SurveyRead, Name: "Archive", Path: "/Documents/Archive"},
		},
		LeftOut: folderdigest.SurveyLeftOut{Deeper: true},
		Gaps:    map[folderdigest.SurveyState]*folderdigest.SurveyGap{folderdigest.SurveyDepthLimit: {Paths: []string{private}}},
	}
	if !t.Run("save", func(t *testing.T) {
		store := openStore(t, path)
		doc := load(t, store)
		doc.Scanned(FromSurvey("one", []string{"documents"}, observed))
		doc = saved(t, store, doc)
		id := doc.Review.Folders[0].ID
		if err := doc.Apply([]Assignment{{ID: id, Category: "History"}}); err != nil {
			t.Fatal(err)
		}
		if err := doc.Share(Choices{Names: []string{"History"}}); err != nil {
			t.Fatal(err)
		}
		saved(t, store, doc)
	}) {
		return
	}

	store := openStore(t, path)
	doc := load(t, store)
	id := doc.Review.Folders[0].ID
	if len(doc.Review.Skipped) != 1 || doc.Review.Skipped[0].Reason != "Depth limit" || doc.Review.Skipped[0].Paths[0] != private || doc.Review.LastRefinementSize != 1 {
		t.Fatal(doc.Review)
	}
	facts, _, err := store.Memory(t.Context(), "one")
	if err != nil || len(facts) != 1 || facts[0] != "Folder category: History" {
		t.Fatal(facts, err)
	}
	if err := doc.Edit(Edit{Kind: "undo"}); err != nil || doc.Review.LastRefinementSize != 0 || len(doc.Review.Skipped) != 1 {
		t.Fatal(err, doc)
	}
	data, err := doc.Refinement().Payload(Selection{IDs: []string{id}, Categories: true, Examples: true})
	if err != nil || data != `{"folders":["Archive"]}` {
		t.Fatal(data, err)
	}
	doc.Scanned(Review{})
	if len(doc.Review.Skipped) != 0 {
		t.Fatal("old skip report survived a new scan")
	}
}
