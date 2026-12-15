package fileparser

import (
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
	doc := inboxPDFDocument(openPDFPages(libraryPDFSample(lines...), inboxLimits))
	if doc.Pages != 120 || doc.Missing != 1 || doc.Truncated || !strings.HasSuffix(doc.Text, lines[119]) || len(doc.Text) <= ReviewExcerptBytes {
		t.Fatalf("incomplete read: %d bytes, %d pages, %d missing, truncated=%v", len(doc.Text), doc.Pages, doc.Missing, doc.Truncated)
	}
}

func TestPDFCharacterMappingAndShortPages(t *testing.T) {
	for _, text := range []string{"끝", "7", "I", "제 2 장 — Return", "\ue000 한글과 English"} {
		if usablePDFText(text) != text {
			t.Errorf("dropped readable page: %q", text)
		}
	}
	for _, text := range []string{"", "\n\t ", "\x00\x00 3", "\ufffd\ufffd\ufffd", "\ue053\ue053\ue053", "\u200b"} {
		if usablePDFText(text) != "" {
			t.Errorf("accepted unusable page: %q", text)
		}
	}
	pages := collectPDFPages(3, pdfLimits{pages: 3, text: 5}, func(int) string { return "한글" })
	if !pages.Truncated || len(pages.Text) != 1 || pages.Text[0] != "한" {
		t.Fatalf("invalid UTF-8 page limit: %+v", pages)
	}
}

func TestInboxDocumentBoundsAndUTF8(t *testing.T) {
	lines := make([]string, inboxPDFPages+1)
	lines[0], lines[inboxPDFPages] = "First page", "Beyond page limit"
	doc := inboxPDFDocument(openPDFPages(libraryPDFSample(lines...), inboxLimits))
	if !doc.Truncated || doc.Text != "[Page 1]\n"+lines[0] {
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
