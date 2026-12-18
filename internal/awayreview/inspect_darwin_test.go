package awayreview

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func reviewFixture(t *testing.T, files map[string]string) (*Service, *Scope, FileRequest) {
	t.Helper()
	s, scope, docs := folderFixture(t)
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(docs, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	run := session{ID: "run", State: "complete", Selected: []Selection{sel}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	return s, scope, FileRequest{Key: sel.Key, Workspace: scope.Workspace}
}

func inspectFile(t *testing.T, s *Service, q FileRequest) []Finding {
	t.Helper()
	v, err := s.Do(t.Context(), "me", Request{Action: "file", File: &q})
	if err != nil || len(v.Folders) != 1 || v.Folders[0].Manager != "River" {
		t.Fatal(v, err)
	}
	return v.Folders[0].Findings
}

func refused(t *testing.T, s *Service, owner string, q FileRequest) {
	t.Helper()
	v, err := s.Do(t.Context(), owner, Request{Action: "file", File: &q})
	if !errors.Is(err, ErrChanged) || len(v.Folders) != 0 {
		t.Fatal(v, err)
	}
}

func TestInspectOnlyCurrentReviewedFile(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Paper.txt": "Due 2030-05-13"})
	v, err := s.Do(t.Context(), "me", Request{Action: "view"})
	if err != nil || v.Folders[0].Workspace != q.Workspace {
		t.Fatal(v, err)
	}
	list := inspectFile(t, s, q)
	if len(list) != 1 || list[0].Ref == nil || !reflect.DeepEqual(list, v.Folders[0].Findings) {
		t.Fatal(list, v)
	}
	q.Ref = list[0].Ref
	check := func() {
		d := inspectFile(t, s, q)[0]
		if d.Checked == "" || d.Checked != list[0].Checked || !d.Contents || len(d.Dates) != 1 || s.worker != nil {
			t.Fatal(d)
		}
	}
	check()
	refused(t, s, "different", q)
	bad := q
	bad.Workspace = "other"
	refused(t, s, "me", bad)
	bad = q
	bad.Key = "desktop"
	refused(t, s, "me", bad)
	scope.Instance = "other seat"
	refused(t, s, "me", q)
	scope.Instance = "seat"
	if _, err = s.Do(t.Context(), "me", Request{Action: "dismiss", Revision: v.Revision}); err != nil {
		t.Fatal(err)
	}
	check()
	path := filepath.Join(scope.Root.Path, "Paper.txt")
	if err = os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, []byte("Due 2030-05-13"), 0600); err != nil {
		t.Fatal(err)
	}
	refused(t, s, "me", q)
}

func TestInspectEvidenceIsOptInAndCurrent(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Paper.txt": "An estimate. Due 2030-05-13. More terms."})
	list := inspectFile(t, s, q)
	if list[0].Understanding != nil {
		t.Fatal("list included evidence")
	}
	q.Ref = list[0].Ref
	d := inspectFile(t, s, q)[0]
	if d.Understanding.Summary != "An estimate." || len(d.Understanding.Sources) != 0 {
		t.Fatal(d)
	}
	q.Source = "date:1"
	refused(t, s, "me", q)
	q.Source = "date:0"
	u := inspectFile(t, s, q)[0].Understanding
	if len(u.Sources) != 1 || u.Sources[q.Source].Text != "An estimate. Due 2030-05-13. More terms." {
		t.Fatal(u)
	}
	scope.Root.Exclude = append(scope.Root.Exclude, "Paper.txt")
	refused(t, s, "me", q)
}

func TestInspectCannotDeepenShallowerRun(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Paper.txt": "Due 2030-05-13"})
	old := q
	old.Ref = inspectFile(t, s, q)[0].Ref
	sel := Selection{Key: q.Key, Proof: scope.proof("me", q.Key)}
	run := session{ID: "metadata", State: "complete", Selected: []Selection{sel}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	refused(t, s, "me", old)
	if list := inspectFile(t, s, q); len(list) != 1 || list[0].Contents || len(list[0].Dates) != 0 {
		t.Fatal(list)
	}
}
