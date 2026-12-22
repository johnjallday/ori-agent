package awayreview

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func savedRequest(t *testing.T, s *Service, d Definition, contents bool) Request {
	t.Helper()
	sel := s.offer(t.Context(), "me", "documents").Selection
	sel.Contents = contents
	return Request{Action: "scan", Revision: s.revision, SavedScan: &d.ScanRef, Selected: []Selection{sel}}
}

// Use actual service admission, then the same reader synchronously. The test
// host supplies no sensor samples, so no other reader can race this one.
func finishSaved(t *testing.T, s *Service, r Request) View {
	t.Helper()
	scanDo(t, s, r)
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil || run.Saved == nil {
		t.Fatal(run, err)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	run.State = "complete"
	if err := s.transition(t.Context(), "me", &run); err != nil {
		t.Fatal(err)
	}
	return scanDo(t, s, Request{Action: "scan-report", Review: run.ID})
}

func TestSavedMatchesCompareWithThisQuestionNotInventory(t *testing.T) {
	s, scope, dir := folderFixture(t)
	d := taxScan()
	d.Folders = []string{"documents"}
	d = saveDefinition(t, s, d)
	put := func(file, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, file), []byte("Invoice for tax year 2025. "+body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("Stable.txt", "first citation")
	put("Different.txt", "old text")
	first := finishSaved(t, s, savedRequest(t, s, d, true))
	if !first.Matches.Comparison.First || len(first.Matches.Items) != 2 {
		t.Fatal(first.Matches)
	}
	// A new item has already appeared in an unrelated inventory, but never
	// in this saved question. Reuse cannot manufacture an answer for it.
	put("Added.txt", "new match")
	s.worker = nil
	runQuestion(t, s, "other", &Criteria{Keywords: []string{"other"}}, true)
	put("Different.txt", "replacement text")
	second := finishSaved(t, s, savedRequest(t, s, d, true))
	if c := second.Matches.Comparison; c.First || c.Incomplete || c.Revised || len(second.Matches.Items) != 3 || second.Folders[0].Progress.Reused != 1 {
		t.Fatal(c, second.Matches, second.Folders)
	}
	want := map[string]string{"Stable.txt": "unchanged", "Added.txt": "new", "Different.txt": "changed"}
	for _, item := range second.Matches.Items {
		if item.Change == "" || want[item.Name] != item.Change {
			t.Fatal(item)
		}
		delete(want, item.Name)
		inspect := scanDo(t, s, Request{Action: "scan-inspect", Review: second.Review, Citation: &item.Ref})
		if len(inspect.Matches.Items[0].Quotes) == 0 {
			t.Fatal(inspect.Matches)
		}
	}
	old := scanDo(t, s, Request{Action: "scan-report", Review: first.Review})
	if len(old.Matches.Items) != 1 || old.Matches.Items[0].Name != "Stable.txt" || !old.Matches.Comparison.Incomplete {
		t.Fatal(old.Matches)
	}
	// An intervening shallower grant hides earlier text. A fresh content
	// confirmation may check it again, not silently reuse that cache.
	s.worker = nil
	runQuestion(t, s, "shallow", nil, false)
	again := finishSaved(t, s, savedRequest(t, s, d, true))
	if again.Folders[0].Progress.Reused != 0 || len(again.Matches.Items) != 3 {
		t.Fatal(again.Folders, again.Matches)
	}
	// An edit cannot rewrite an archived question or reuse its hits.
	d.Criteria.DateMode = "issued"
	d = saveDefinition(t, s, d)
	third := finishSaved(t, s, savedRequest(t, s, d, true))
	if !third.Matches.Comparison.Revised || third.Folders[0].Progress.Reused != 0 || len(third.Matches.Items) != 0 {
		t.Fatal(third.Matches)
	}
	old = scanDo(t, s, Request{Action: "scan-report", Review: second.Review})
	if old.Matches.Criteria.DateMode != "tax" || len(old.Matches.Items) != 3 {
		t.Fatal(old.Matches)
	}
	scope.Root.Exclude = append(scope.Root.Exclude, "Stable.txt")
	old = scanDo(t, s, Request{Action: "scan-report", Review: second.Review})
	if len(old.Matches.Items) != 0 || !old.Matches.Comparison.Incomplete {
		t.Fatal(old.Matches)
	}
}

func TestSavedScanInterruptedShallowerAndForget(t *testing.T) {
	s, scope, dir := folderFixture(t)
	if err := os.WriteFile(filepath.Join(dir, "Paper.txt"), []byte("Invoice for tax year 2025."), 0600); err != nil {
		t.Fatal(err)
	}
	d := taxScan()
	d.Folders = []string{"documents"}
	d = saveDefinition(t, s, d)
	first := finishSaved(t, s, savedRequest(t, s, d, true))
	if len(first.Matches.Comparison.Omitted) != 0 || first.Matches.Comparison.Incomplete {
		t.Fatal(first.Matches)
	}
	inspect := Request{Action: "scan-inspect", Review: first.Review, Citation: &first.Matches.Items[0].Ref}
	active := scanDo(t, s, savedRequest(t, s, d, true))
	scanDo(t, s, Request{Action: "scan-stop", Revision: active.Revision, Review: active.Review})
	second := finishSaved(t, s, savedRequest(t, s, d, true))
	if second.Matches.Comparison.First || !second.Matches.Comparison.Incomplete || second.Matches.Items[0].Change != "" || second.Folders[0].Progress.Reused != 0 {
		t.Fatal(second.Matches)
	}
	shallow := finishSaved(t, s, savedRequest(t, s, d, false))
	if len(shallow.Matches.Items) != 0 || !shallow.Matches.Comparison.Incomplete {
		t.Fatal(shallow.Matches)
	}
	rejectScan(t, s, inspect)
	older := scanDo(t, s, Request{Action: "scan-report", Review: first.Review})
	if len(older.Matches.Items) != 0 {
		t.Fatal(older.Matches)
	}
	if _, err := s.db.Exec(`PRAGMA foreign_keys=OFF`); err != nil {
		t.Fatal(err)
	}
	q := FileRequest{Key: "documents", Workspace: scope.Workspace}
	q.Ref = fileNamed(t, s, q, "Paper.txt").Ref
	change(t, s, q, FileEdit{Action: "forget"})
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_saved_links`).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	scanDo(t, s, Request{Action: "forget", Revision: s.revision})
	rejectScan(t, s, Request{Action: "scan-report", Review: second.Review})
	if v := scanDo(t, s, Request{Action: "scan-options"}); len(v.SavedScans) != 0 {
		t.Fatal(v)
	}
}

func TestSavedOneTimeNeedsFreshPickerAndExpires(t *testing.T) {
	s, dir := chosenFixture(t)
	d := taxScan()
	d.Folders = []string{chosenKey}
	d.Criteria = Criteria{Identifiers: []string{"PINE-422"}}
	d = saveDefinition(t, s, d)
	rejectScan(t, s, savedRequest(t, s, d, true))
	start := chosenStart(t, s, true)
	start.SavedScan = &d.ScanRef
	first := finishChosen(t, s, start)
	if len(first.Matches.Items) != 1 || first.Matches.Comparison == nil {
		t.Fatal(first.Matches)
	}
	start.Revision = s.revision
	rejectScan(t, s, start)
	start = chosenStart(t, s, false)
	start.SavedScan = &d.ScanRef
	second := finishChosen(t, s, start)
	if !second.Matches.Comparison.Incomplete || len(second.Matches.Items) != 0 {
		t.Fatal(second.Matches)
	}
	old := scanDo(t, s, Request{Action: "scan-report", Review: first.Review})
	data, _ := json.Marshal(old)
	if old.Matches != nil || strings.Contains(string(data), dir) {
		t.Fatal(string(data))
	}
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	scanDo(t, next, Request{Action: "scan-delete", Revision: next.revision, SavedScan: &d.ScanRef})
	var retained bool
	if err := next.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM away_history WHERE criteria<>'' OR saved_scan<>'') OR EXISTS(SELECT 1 FROM away_sessions WHERE session LIKE '%PINE-422%')`).Scan(&retained); err != nil || retained {
		t.Fatal(retained, err)
	}
	old = scanDo(t, next, Request{Action: "scan-report", Review: second.Review})
	if old.Matches != nil || old.Folders[0].Problem == "" {
		t.Fatal(old)
	}
}
