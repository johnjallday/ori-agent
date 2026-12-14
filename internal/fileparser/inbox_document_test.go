package fileparser

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestInboxPDFIncludesFinalSceneAndReportsGaps(t *testing.T) {
	lines := make([]string, 120)
	for i := range lines {
		lines[i] = "The boat returns to the harbor."
	}
	lines[4] = ""
	lines[119] = "The final password is Marigold."
	var buf bytes.Buffer
	var doc InboxDocument
	if extractInboxPDF(libraryPDFSample(lines...), &buf) != 0 || json.Unmarshal(buf.Bytes(), &doc) != nil {
		t.Fatal("PDF extraction failed")
	}
	if doc.Pages != 120 || doc.Missing != 1 || doc.Truncated || !strings.HasSuffix(doc.Text, lines[119]) || len(doc.Text) <= ReviewExcerptBytes {
		t.Fatalf("incomplete read: %d bytes, %d pages, %d missing, truncated=%v", len(doc.Text), doc.Pages, doc.Missing, doc.Truncated)
	}
}

func TestInboxDocumentBoundsAndUTF8(t *testing.T) {
	lines := make([]string, inboxPDFPages+1)
	lines[0], lines[inboxPDFPages] = "First page", "Beyond page limit"
	var buf bytes.Buffer
	var doc InboxDocument
	if extractInboxPDF(libraryPDFSample(lines...), &buf) != 0 || json.Unmarshal(buf.Bytes(), &doc) != nil || !doc.Truncated || doc.Text != lines[0] {
		t.Fatal("missing page limit")
	}
	text := strings.Repeat("안녕하세요\n", 1000) + "마지막 장면"
	doc = ReadInboxDocument(t.Context(), "시나리오.md", []byte(text))
	if doc.Text != text || doc.Truncated {
		t.Fatal("lost the ending")
	}
	doc.Limit(1001)
	if !doc.Truncated || !utf8.ValidString(doc.Text) || len(doc.Text) > 1001 {
		t.Fatal("invalid text cut")
	}
	for _, name := range []string{"unknown.sh", "invalid.docx", "picture.png"} {
		if ReadInboxDocument(t.Context(), name, []byte(text)).Text != "" {
			t.Fatalf("unexpected text for %s", name)
		}
	}
}
