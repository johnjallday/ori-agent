package sessionhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestBaseLookBalancesProjectSamplesAndRebuildsCounts(t *testing.T) {
	folder := func(title string, parent int) lookEntry {
		return lookEntry{Title: title, Kind: "Folder", Parent: parent, Status: "Inspected"}
	}
	l := lookResult{Labels: []lookEntry{folder("Projects", 0), folder("Atlas", 1), folder("Beacon", 1)}}
	for i := 0; i < 160; i++ {
		l.Labels = append(l.Labels, lookEntry{Title: fmt.Sprintf("Data-%d.txt", i), Kind: "File", Parent: 2})
	}
	l.Labels = append(l.Labels,
		lookEntry{Title: "README.md", Kind: "File", Parent: 2},
		lookEntry{Title: "pyproject.toml", Marker: "Python project", Kind: "File", Parent: 2},
		lookEntry{Title: "go.mod", Marker: "Go module", Kind: "File", Parent: 3},
		lookEntry{Title: "README.md", Kind: "File", Parent: 3},
		lookEntry{Title: "private.org.md", Kind: "File", Parent: 3},
	)
	local := l.briefs(nil)
	if len(local) != 3 || local[1].Files != 162 || local[2].Files != 3 {
		t.Fatal(local)
	}
	all, positions := l.summary(lookRequest{})
	if !all.Partial || len(positions) > maxLookItems || len(all.Folders) != 3 || all.Folders[2].Files != 2 || !all.Folders[1].Readme || !all.Folders[2].Readme {
		t.Fatal(all)
	}
	for _, pos := range []int{1, 2, 3, 164, 165, 166, 167} {
		if !slices.Contains(positions, pos) {
			t.Fatalf("lost %d in %v", pos, positions)
		}
	}
	reduced, ids := l.summary(lookRequest{Omit: []int{164, 165, 3}})
	data, _ := json.Marshal(reduced)
	if len(ids) != len(positions)-5 || len(reduced.Folders) != 2 || reduced.Folders[1].Readme || reduced.Folders[1].Files != 160 || len(reduced.Folders[1].Markers) > 0 || reduced.Folders[0].Subfolders != 1 {
		t.Fatal(string(data))
	}
	for _, s := range []string{"README", "Python", "Beacon", "Go module", "private.org"} {
		if strings.Contains(string(data), s) {
			t.Fatal(string(data))
		}
	}
	only, ids := l.summary(lookRequest{Focus: []int{3}})
	if !slices.Equal(ids, []int{3, 166, 167}) || only.Items[0].Parent != 0 || only.Items[2].Parent != 1 || len(only.Folders) != 1 || only.Folders[0].ID != 1 {
		t.Fatal(only)
	}
}

func TestBaseLookWideCollectionLeavesRoomForProjectExamples(t *testing.T) {
	l := lookResult{Labels: []lookEntry{{Title: "Projects", Kind: "Folder", Status: "Inspected"}}}
	for i := range 60 {
		l.Labels = append(l.Labels, lookEntry{Title: fmt.Sprintf("Project %d", i), Kind: "Folder", Parent: 1, Status: "Inspected"})
	}
	for i := range 60 {
		l.Labels = append(l.Labels,
			lookEntry{Title: "README.md", Kind: "File", Parent: i + 2},
			lookEntry{Title: "go.mod", Kind: "File", Parent: i + 2, Marker: "Go module"})
	}
	summary, _ := l.summary(lookRequest{})
	if len(summary.Items) != maxLookItems || !summary.Partial {
		t.Fatal(summary)
	}
	examples := map[int]int{}
	for _, item := range summary.Items {
		if item.Kind == "File" {
			examples[item.Parent]++
		}
	}
	for id := 2; id < maxLookHighlights+2; id++ {
		if examples[id] != 2 {
			t.Fatal(examples)
		}
	}
	late, _ := l.summary(lookRequest{Focus: []int{61}})
	if len(late.Items) != 3 || late.Items[0].Title != "Project 59" {
		t.Fatal(late)
	}
}

func TestBaseLookFolderSummaryNeedsReviewedEvidence(t *testing.T) {
	for _, c := range []struct {
		details string
		ok      bool
	}{
		{`[{"id":2,"text":"The two files suggest a Python project."}]`, true},
		{`[{"id":1,"text":"An unrelated file."}]`, false},
		{`[{"id":2,"text":"Your work is complete."}]`, false},
		{`[{"id":2,"text":"First"},{"id":2,"text":"Second"}]`, false},
	} {
		raw := `{"summaries":` + c.details + "," + exampleAdvice[1:]
		if (parseLookAdvice(raw, 3, lookBrief{ID: 2}) != nil) != c.ok {
			t.Fatal(raw)
		}
	}
}

func TestBaseLookFocusAndProjectGuideUseSeparateApprovals(t *testing.T) {
	h, ws, a, root := lookFixture(t)
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("A portable journal for trips."), 0600); err != nil {
		t.Fatal(err)
	}
	calls := 0
	var plan, excerpt lookPreview
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "test", Pin: "one", Send: func(_ context.Context, system, payload string) (string, error) {
			calls++
			if calls == 1 && payload == plan.Payload && !strings.Contains(payload, "journal") {
				return exampleAdvice, nil
			}
			if calls != 2 || payload != excerpt.Payload || !strings.Contains(payload, "journal") || strings.Contains(payload, "go.mod") {
				t.Fatal(payload)
			}
			return `{"answer":"It is a journal for trips.","quote":"A portable journal for trips."}`, nil
		}}
	})
	a = inspectFixture(t, h, ws, a)
	call := func(status int, out any) { t.Helper(); welcomePost(t, ws.ID, h.BaseGuide, a, status, out) }
	a.Look.Focus = []int{1}
	call(200, &plan)
	a.Action, a.Review = "look_suggest", plan.Review
	a.Look.Focus = nil // Identical names, different scope.
	call(409, nil)
	a.Look.Focus = []int{1}
	var report lookProposal
	call(200, &report)
	if calls != 1 || len(report.Guides) != 1 {
		t.Fatal(report)
	}
	d := report.Guides[0]
	a.Action = "look_read"
	q := &lookInvestigation{Document: d.ID, Question: report.Question, Proof: d.Proof}
	a.Look.Investigate = q
	call(409, nil)
	q.Question = d.Question
	call(200, &excerpt)
	if calls != 1 {
		t.Fatal("read triggered a send")
	}
	q.Excerpt = "A portable journal for trips."
	a.Action = "look_follow"
	call(409, nil)
	a.Review = excerpt.Review
	call(200, nil)
	if calls != 2 {
		t.Fatal(calls)
	}
}

func TestBaseLookSingleFencedAnswerMustStillQuoteTheExcerpt(t *testing.T) {
	valid := "{\"answer\":\"A journal.\",\"quote\":\"travel journal\"}"
	fenced := "Here is my answer.\n\n```json\n" + valid + "\n```"
	if result := parseLookAnswer(fenced, "A travel journal."); result == nil || result.Answer != "A journal." {
		t.Fatal(result)
	}
	for _, bad := range []string{fenced + " extra", valid + fenced, fenced + fenced, strings.Replace(fenced, "travel journal", "invented", 1)} {
		if parseLookAnswer(bad, "A travel journal.") != nil {
			t.Fatal(bad)
		}
	}
}

func TestBaseLookDoesNotCallSamplesEmptyOrExposeFolderNumbers(t *testing.T) {
	for _, text := range []string{"This folder is empty.", "The only CSVs are in Atlas.", "Look in folder 2."} {
		if parseLookAdvice(strings.Replace(exampleAdvice, "Atlas has a project marker.", text, 1), 1) != nil {
			t.Fatal(text)
		}
	}
}

func TestBaseLookOmitsZeroCountsAndDoesNotPromoteSubfoldersOnRemoval(t *testing.T) {
	l := lookResult{Labels: []lookEntry{
		{Kind: "Folder", Title: "Atlas", Status: "Inspected"},
		{Kind: "Folder", Title: "Briefs", Parent: 1, Status: "Inspected"},
		{Kind: "File", Title: "Meeting.txt", Parent: 2},
		{Kind: "File", Title: "go.mod", Parent: 1, Marker: "Go module"},
	}}
	for _, omit := range [][]int{{4}, {3, 4}} {
		summary, _ := l.summary(lookRequest{Omit: omit})
		data, err := json.Marshal(summary)
		if err != nil || len(summary.Folders) != 1 || summary.Folders[0].ID != 1 || strings.Contains(string(data), `"files":`) || !strings.Contains(string(data), "Briefs") {
			t.Fatal(string(data), err)
		}
	}
	l.Labels = l.Labels[:3]
	summary, _ := l.summary(lookRequest{Omit: []int{3}})
	if len(summary.Folders) != 1 || len(summary.Items) != 2 {
		t.Fatal(summary)
	}
}

func TestBaseLookPreservesIndependentDescriptionsWhenSampleIsOverstated(t *testing.T) {
	raw := `{"summaries":[{"id":1,"text":"Briefs is empty."},{"id":2,"text":"Atlas includes a roadmap."}],` + exampleAdvice[1:]
	raw = strings.Replace(raw, "Atlas has a project marker.", "Briefs has no files.", 1)
	got := parseLookAdvice(raw, 2, lookBrief{ID: 1}, lookBrief{ID: 2})
	if got == nil || got.Observation != "" || len(got.Summaries) != 1 || got.Summaries[0].ID != 2 {
		t.Fatal(got)
	}
	if parseLookAdvice(raw, 2, lookBrief{ID: 2}) != nil {
		t.Fatal("even a discarded description must refer to a reviewed folder")
	}
}
