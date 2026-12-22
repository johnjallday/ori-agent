package awayreview

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func TestQuestionExactIdentifierAcrossDenseAndTruncatedPassages(t *testing.T) {
	q := compileQuestion(&Criteria{Identifiers: []string{"AC-413"}})
	file := filesearch.AwayFile{Path: "data.txt"}
	for _, text := range []string{"AC-413-02", "AC-413/02", "AC-4137", "XX-AC-413", strings.Repeat("x,", 497) + "AC-4137,end"} {
		read := fileparser.ReadLibraryFile(t.Context(), file.Path, []byte(text))
		if hit := q.match(file, read.Passages, false); hit != nil {
			t.Fatalf("matched compound or clipped identifier: %v", hit)
		}
	}
	dense := strings.Repeat("x,", 500) + "AC-413," + strings.Repeat("x,", 100)
	read := fileparser.ReadLibraryFile(t.Context(), file.Path, []byte(dense))
	if hit := q.match(file, read.Passages, false); hit == nil || len(hit.Quotes) != 1 || hit.Quotes[0].Number != 2 || !strings.Contains(hit.Quotes[0].Text, "AC-413") {
		t.Fatalf("lost a complete identifier surrounded by commas: %v", hit)
	}
	read = fileparser.ReadLibraryFile(t.Context(), file.Path, []byte(strings.Repeat("x,", (128<<10-6)/2)+"AC-4137"))
	if read.Status != "partial" || q.match(file, read.Passages, true) != nil {
		t.Fatal("matched an identifier clipped by the parser budget")
	}
}
