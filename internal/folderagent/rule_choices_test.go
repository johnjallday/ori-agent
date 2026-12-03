package folderagent

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
)

func TestLookDraftsAreTransientAndChangeOnlyTheReviewedPlan(t *testing.T) {
	sections := folderlook.Parse("What it is: Several dated folders\nNext: Check dates\nSuggested rules:\n- Keep a year index — The folders are named by year\n- Bad path — See /private/name", folderlook.ParseOptions{})
	if len(sections.Rules) != 1 || sections.Next != "Check dates" {
		t.Fatal(sections)
	}
	raw, _ := json.Marshal(sections)
	if strings.Contains(string(raw), "year index") {
		t.Fatal(string(raw))
	}
	rec := Record{FolderName: "Archive", Stage: foldermap.StageGroup, RuleRevision: "reviewed", RuleChoices: []RuleChoice{{"a", "Sort by year"}, {"b", "Use dated names"}}}
	whole := BuildPlan(rec, nil)
	p := BuildPlan(rec, []string{StepRules, omitRule + "a"})
	if !p.Runnable || p.Stage != foldermap.StageFolder || !slices.Equal(p.RuleIDs, []string{"b"}) || p.Digest == whole.Digest || !adviceOrRulesOnly(p) {
		t.Fatal(p)
	}
	if !slices.Equal(BuildPlan(rec, p.Selected).RuleIDs, p.RuleIDs) {
		t.Fatal("preview not reproducible")
	}
	rec.RuleRevision = "changed"
	if BuildPlan(rec, p.Selected).Digest == p.Digest {
		t.Fatal("stale memory accepted")
	}
	rec.RuleChoices = nil
	if BuildPlan(rec, []string{StepRules}).Runnable {
		t.Fatal("old report ran a forged rule step")
	}
}
