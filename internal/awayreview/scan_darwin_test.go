package awayreview

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestScanReportUsesOnlyThisVisitAndCurrentEvidence(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	reviewAll(t, s, "earlier", "")
	old := referenceView(t, s, "earlier", ReferenceFilter{Key: "documents"}).References.Items[0]
	endReview(t, s)
	// Leave Desktop out entirely, and don't renew the text grant in Documents.
	run := session{ID: scanPrefix + "one", State: "complete"}
	for _, key := range []string{"documents", "downloads"} {
		sel := s.offer(t.Context(), "me", key).Selection
		sel.Contents = key == "downloads"
		run.Selected = append(run.Selected, sel)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	s.host.Assistant = func(context.Context, string) Assistant {
		t.Fatal("private report consulted sharing")
		return Assistant{}
	}
	for _, id := range []string{"", "earlier", scanPrefix + "unknown"} {
		rejectScan(t, s, Request{Action: "scan-report", Review: id})
	}
	report := func() View { return scanDo(t, s, Request{Action: "scan-report", Review: run.ID}) }
	v := report()
	if len(v.History) != 1 || len(v.Folders) != 2 || v.Folders[0].Contents || !v.Folders[1].Contents || v.References.Incomplete || v.References.Count != 1 || v.Folders[1].Progress.Reused != 1 {
		t.Fatal(v)
	}
	data, _ := json.Marshal(v)
	for _, forbidden := range []string{".txt", "OAK", "Secret", "findings", "decisions", "discovery", "desktop", "earlier"} {
		if strings.Contains(string(data), forbidden) {
			t.Fatal(string(data))
		}
	}
	refused(t, s, "me", FileRequest{Key: old.Key, Workspace: old.Workspace, Ref: &old.Ref, Source: "reference"})
	row := referenceView(t, s, run.ID, ReferenceFilter{}).References.Items[0]
	q := FileRequest{Key: row.Key, Workspace: row.Workspace, Ref: &row.Ref, Source: "reference"}
	if row.Key != "downloads" || inspectFile(t, s, q)[0].Understanding.Sources["reference"].Text != "Reference: oak-413" {
		t.Fatal(row)
	}
	root := &scopes["downloads"].Root
	root.Exclude = []string{row.Filename}
	if r := report(); r.References.Count != 0 || !r.References.Incomplete || !r.Folders[1].Contents || r.Folders[1].Progress.Total != 1 {
		t.Fatal(r)
	}
	refused(t, s, "me", q)
	root.Exclude = nil
	path := filepath.Join(root.Path, row.Filename)
	if err := os.Rename(path, path+".original"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("Reference: oak-413"), 0600); err != nil {
		t.Fatal(err)
	}
	if report().References.Count != 0 || referenceView(t, s, run.ID, ReferenceFilter{}).References.Count != 0 {
		t.Fatal("replacement acquired the original citation")
	}
	refused(t, s, "me", q)
}

func TestScanReportRetainsPartialCountsAfterRevocation(t *testing.T) {
	s, scope, docs := folderFixture(t)
	for _, name := range []string{"one.txt", "two.txt", "three.txt"} {
		if err := os.WriteFile(filepath.Join(docs, name), []byte("Reference: PLAN-124"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	sel := s.offer(t.Context(), "me", "documents").Selection
	sel.Contents = true
	run := session{ID: scanPrefix + "partial", Selected: []Selection{sel}, State: "waiting"}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.inventory(t.Context(), "me", run.ID, sel); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if _, err := s.db.Exec(`UPDATE away_files SET priority=?,result=CASE WHEN path='one.txt' THEN '{"status":"unreadable"}' ELSE '{"status":"skipped"}' END WHERE path<>'three.txt'`, retryNextTime); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE away_coverage SET unavailable=2 WHERE run=?`, run.ID); err != nil {
		t.Fatal(err)
	}
	scope.Instance = "replacement"
	resumed := scanDo(t, s, Request{Action: "scan-resume", Review: run.ID, Revision: s.revision})
	scanDo(t, s, Request{Action: "scan-stop", Review: run.ID, Revision: resumed.Revision})
	v := scanDo(t, s, Request{Action: "scan-report", Review: run.ID})
	p := v.Folders[0].Progress
	if !v.References.Incomplete || v.Folders[0].Problem != revoked || p == nil || p.Total != 3 || p.Skipped != 1 || p.Unreadable != 1 || p.Remaining != 1 || p.Unavailable != 2 {
		t.Fatal(v, p)
	}
}

func TestScanReportAfterForgetAndShallowerVisit(t *testing.T) {
	s, _, _ := connectionFixture(t)
	id := scanPrefix + "one"
	reviewAll(t, s, id, "")
	row := referenceView(t, s, id, ReferenceFilter{Key: "desktop"}).References.Items[0]
	q := FileRequest{Key: row.Key, Workspace: row.Workspace, Ref: &row.Ref}
	change(t, s, q, FileEdit{Action: "forget"})
	refused(t, s, "me", q)
	r := Request{Action: "scan-report", Review: id}
	if v := scanDo(t, s, r); v.References.Count != 2 || v.Folders[2].Progress.Total != 1 {
		t.Fatal(v)
	}
	opts := scanDo(t, s, Request{Action: "scan-options"})
	start := scanDo(t, s, Request{Action: "scan", Revision: opts.Revision, Selected: []Selection{opts.Folders[1].Selection}})
	scanDo(t, s, Request{Action: "scan-stop", Review: start.Review, Revision: start.Revision})
	if v := scanDo(t, s, r); len(v.History) != 2 || v.References.Count != 1 || !v.References.Incomplete || v.Folders[1].Problem == "" {
		t.Fatal(v)
	}
	if v := scanDo(t, s, Request{Action: "scan-report", Review: start.Review}); v.State != "interrupted" || !v.References.Incomplete || v.References.Count != 0 || len(v.Folders) != 1 || v.Folders[0].Progress != nil {
		t.Fatal(v)
	}
}
