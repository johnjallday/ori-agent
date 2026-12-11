package filesearch

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

func TestLibraryVerifiesQuotesAndDistinguishesInsufficientEvidence(t *testing.T) {
	p := []fileparser.Passage{{Number: 1, Page: 7, Text: "At least 72 hours."}}
	for _, raw := range []string{`{}`, `{"answer":"No","citations":[]}`, `{"answer":"Yes","citations":[{"passage":3,"quote":"72"}]}`, `{"answer":"Yes","citations":[{"passage":1,"quote":"24 hours"}]}`} {
		if verifyCitations(raw, p, &LibraryAnswer{}) == nil {
			t.Error("accepted unsupported claim", raw)
		}
	}
	var a LibraryAnswer
	if verifyCitations(`{"answer":"","citations":[]}`, p, &a) != nil || a.Text != "" {
		t.Fatal(a)
	}
	if verifyCitations(`{"answer":"72 hours.","citations":[{"passage":1,"quote":"72 hours","page":2}]}`, p, &a) != nil || a.Citations[0].Page != 7 {
		t.Fatal(a)
	}
}

func TestLibraryIncompleteListingDoesNotClaimMissing(t *testing.T) {
	old := libraryIndex{Checked: 1, Files: []libraryFile{{LibraryDocument: LibraryDocument{Path: "invoice", ID: "a"}}}}
	if len(compareLibrary(old, libraryIndex{Partial: true})) != 0 {
		t.Fatal("incomplete listing called missing")
	}
	if changes := compareLibrary(old, libraryIndex{}); len(changes) != 1 || changes[0] != "Missing from this check · invoice" {
		t.Fatal(changes)
	}
}

func TestLibraryCitesOriginalNumbersInLaterWindow(t *testing.T) {
	p := []fileparser.Passage{{Number: 42, Page: 7, Text: "At least 72 hours."}}
	var a LibraryAnswer
	if verifyCitations(`{"answer":"72 hours.","citations":[{"passage":42,"quote":"72 hours"}]}`, p, &a) != nil || a.Citations[0].Page != 7 {
		t.Fatal(a)
	}
}
