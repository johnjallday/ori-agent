package softwareassessment

import (
	"strings"
	"testing"
)

func TestRuleTrailerIsNotPartOfReportAndOnlyNamesInspectedFiles(t *testing.T) {
	base := "What it is: A service.\nNext task: Add a test."
	suffix := `Suggested rules:
[{"text":"Use local fixtures", "reason":"Declared by project","file":"Makefile"},{"text":"invented","reason":"no evidence","file":"elsewhere.md"}]`
	for _, tc := range []struct {
		reply   string
		sources []string
		n       int
	}{{base, nil, 0}, {base + "\n" + suffix, []string{"Makefile", "AGENTS.md"}, 1}, {base + "\n" + suffix, nil, 0}, {base + "\nSuggested rules:\nbroken", []string{"README.md"}, 0}} {
		report, d := SplitRuleDrafts(tc.reply, tc.sources)
		if report != base || len(d) != tc.n || NextTask(report) != "Add a test." || strings.Contains(report, "fixtures") {
			t.Fatal(report, d)
		}
	}
}
