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
