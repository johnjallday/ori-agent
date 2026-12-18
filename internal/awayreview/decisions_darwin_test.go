package awayreview

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func change(t *testing.T, s *Service, q FileRequest, edit FileEdit) {
	t.Helper()
	q.Edit = &edit
	v, err := s.Do(t.Context(), "me", Request{Action: "file", File: &q, Revision: s.revision})
	if err != nil || v.Revision == "" || len(v.Folders) != 0 {
		t.Fatal(v, err)
	}
}

func TestFileDecisionsPersistWithoutEditingEvidence(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Plan.txt": "Estimate. Due 2031-04-13.", "Plan v2.txt": "Other."})
	a := fileNamed(t, s, q, "Plan.txt")
	b := fileNamed(t, s, q, "Plan v2.txt")
	stale := s.revision
	correction := FileEdit{Action: "correct", Field: "category", Value: "Budget"}
	change(t, s, a, correction)
	a.Edit = &correction
	if _, err := s.Do(t.Context(), "me", Request{Action: "file", Revision: stale, File: &a}); !errors.Is(err, ErrChanged) {
		t.Fatal("accepted stale edit", err)
	}
	a.Edit = nil
	change(t, s, a, FileEdit{Action: "correct", Field: "date:0", Value: "Not a deadline"})
	change(t, s, a, FileEdit{Action: "reject", Peer: b.Ref})
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	a.Source = "category"
	d := inspectFile(t, next, a)[0]
	if len(d.Matches) != 0 || len(inspectFile(t, next, b)[0].Matches) != 0 || d.Corrections["category"] != "Budget" || d.Category != "estimate" || d.Corrections["date:0"] != "Not a deadline" || d.Understanding.Sources["category"].Text != "Estimate. Due 2031-04-13." {
		t.Fatal(d)
	}
	a.Source = ""
	change(t, next, a, FileEdit{Action: "clear", Field: "date:0"})
	if len(inspectFile(t, next, a)[0].Corrections) != 1 {
		t.Fatal("correction not removed")
	}
	change(t, next, b, FileEdit{Action: "forget"})
	refused(t, next, "me", b)
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_decisions`).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if err := next.forget(t.Context(), "me"); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT count(*) FROM away_decisions`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	if data, err := os.ReadFile(filepath.Join(scope.Root.Path, "Plan v2.txt")); err != nil || string(data) != "Other." {
		t.Fatal(string(data), err)
	}
}

func reviewAgain(t *testing.T, s *Service, scope *Scope, id string, contents bool) {
	t.Helper()
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: contents}
	run := session{ID: id, State: "complete", Selected: []Selection{sel}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
}

func TestForgetIncludesPriorScopesAndAllDepthsWithoutConnectionPragma(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Plan.txt": "Estimate.", "Plan v2.txt": "Other."})
	a := fileNamed(t, s, q, "Plan.txt")
	b := fileNamed(t, s, q, "Plan v2.txt")
	change(t, s, a, FileEdit{Action: "correct", Field: "category", Value: "Garden"})
	change(t, s, b, FileEdit{Action: "reject", Peer: a.Ref})
	reviewAgain(t, s, scope, "metadata", false)
	old := scope.Root.Exclude
	scope.Root.Exclude = nil
	reviewAgain(t, s, scope, "new-scope", true)
	if _, err := s.db.Exec(`PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	change(t, s, fileNamed(t, s, q, "Plan.txt"), FileEdit{Action: "forget"})
	scope.Root.Exclude = old
	if _, err := s.Do(t.Context(), "me", Request{Action: "dismiss", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	for _, d := range inspectFile(t, s, q) {
		if d.Path == "Plan.txt" || d.Related != "" {
			t.Fatal(d)
		}
	}
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_decisions`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestRejectionFollowsOnlySameVersionsAcrossDepths(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Plan.txt": "Estimate.", "Plan v2.txt": "Other."})
	a := fileNamed(t, s, q, "Plan.txt")
	change(t, s, a, FileEdit{Action: "correct", Field: "category", Value: "Private"})
	reviewAgain(t, s, scope, "metadata", false)
	b := fileNamed(t, s, q, "Plan v2.txt")
	peer := fileNamed(t, s, q, "Plan.txt")
	if d := inspectFile(t, s, peer)[0]; len(d.Corrections) != 0 {
		t.Fatal(d)
	}
	change(t, s, b, FileEdit{Action: "reject", Peer: peer.Ref})
	reviewAgain(t, s, scope, "text", true)
	for _, d := range inspectFile(t, s, q) {
		if d.Related != "" {
			t.Fatal(d)
		}
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Plan v2.txt"), []byte("New peer"), 0600); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "changed", true)
	if d := inspectFile(t, s, fileNamed(t, s, q, "Plan.txt"))[0]; d.Related != "Plan v2.txt" || d.Corrections["category"] != "Private" {
		t.Fatal(d)
	}
}

func TestFileEditsCannotFollowReplacementOrRevokedScope(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Plan.txt": "Estimate.", "Plan v2.txt": "Other."})
	a := fileNamed(t, s, q, "Plan.txt")
	b := fileNamed(t, s, q, "Plan v2.txt")
	deny := func(req FileRequest, edit FileEdit) {
		t.Helper()
		req.Edit = &edit
		if _, err := s.Do(t.Context(), "me", Request{Action: "file", Revision: s.revision, File: &req}); !errors.Is(err, ErrChanged) {
			t.Fatal("accepted", edit, err)
		}
	}
	deny(a, FileEdit{Action: "correct", Field: "date:0", Value: "made up"})
	deny(a, FileEdit{Action: "correct", Field: "category", Value: strings.Repeat("x", 241)})
	deny(a, FileEdit{Action: "reject", Peer: a.Ref})
	forget := FileEdit{Action: "forget"}
	scope.Manager = "changed"
	deny(a, forget)
	scope.Manager = "River"
	change(t, s, a, FileEdit{Action: "correct", Field: "category", Value: "Budget"})
	if d := inspectFile(t, s, b)[0]; len(d.Matches) != 1 || d.Matches[0].Ref != *a.Ref {
		t.Fatal("expected a live, not yet rejected match", d)
	}
	path := filepath.Join(scope.Root.Path, "Plan.txt")
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("Estimate."), 0600); err != nil {
		t.Fatal(err)
	}
	deny(a, forget)
	deny(b, FileEdit{Action: "reject", Peer: a.Ref})
	reviewAgain(t, s, scope, "replacement", true)
	deny(a, forget)
	fresh := fileNamed(t, s, q, "Plan.txt")
	if d := inspectFile(t, s, fresh)[0]; len(d.Corrections) != 0 || d.Related != "Plan v2.txt" {
		t.Fatal(d)
	}
}
