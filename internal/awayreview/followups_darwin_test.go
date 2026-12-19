package awayreview

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func managerReview(t *testing.T, key string, files map[string]string) (*Service, *Scope, FileRequest) {
	t.Helper()
	s, scope, dir := folderFixture(t)
	s.resolve = func(_ context.Context, owner, folder string) (Scope, error) {
		if folder != key || owner != "me" {
			return Scope{}, filesearch.ErrLink
		}
		return *scope, nil
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	managerAgain(t, s, scope, key, "first")
	return s, scope, FileRequest{Key: key, Workspace: scope.Workspace}
}

func managerAgain(t *testing.T, s *Service, scope *Scope, key, id string) {
	t.Helper()
	run := session{ID: id, State: "complete", Selected: []Selection{{Key: key, Proof: scope.proof("me", key)}}}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
}

func TestConsolidatedDecisionsIgnorePagingAndRepeatedVisits(t *testing.T) {
	files := map[string]string{"Guide.pdf": "one", "Guide v2.pdf": "two"}
	for i := range 10 {
		files[fmt.Sprintf("other%d.txt", i)] = "unrelated"
	}
	s, scope, _ := managerReview(t, "downloads", files)
	for _, id := range []string{"first", "second"} {
		if id == "second" {
			endReview(t, s)
			managerAgain(t, s, scope, "downloads", id)
		}
		v := historyView(t, s, "")
		if v.Pending != 1 || v.Folders[0].Next != 8 || len(v.Folders[0].Decisions) != 1 || v.Folders[0].Decisions[0].Peer == nil {
			t.Fatal(v)
		}
		if id == "second" && (v.Folders[0].Progress.New != 0 || v.Folders[0].Progress.Reused != len(files)) {
			t.Fatal(v)
		}
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "Guide.pdf"), []byte("updated"), 0600); err != nil {
		t.Fatal(err)
	}
	if historyView(t, s, "first").Pending != 0 {
		t.Fatal("stale peer still counted")
	}
	endReview(t, s)
	managerAgain(t, s, scope, "downloads", "third")
	if v := historyView(t, s, ""); v.Pending != 1 || v.Folders[0].Progress.Changed != 1 {
		t.Fatal(v)
	}
	if historyView(t, s, "first").Pending != 0 {
		t.Fatal("new version appeared in old review")
	}
}

func TestPairDismissalIsNotEndForgetOrRejection(t *testing.T) {
	s, scope, q := managerReview(t, "downloads", map[string]string{"Guide.pdf": "one", "Guide v2.pdf": "two"})
	item := historyView(t, s, "").Folders[0].Decisions[0]
	q.Ref, q.Peer = &item.Ref, item.Peer
	other := q
	other.Ref, other.Peer = q.Peer, q.Ref
	change(t, s, other, FileEdit{Action: "dismiss-finding", Peer: q.Ref})
	if d := inspectFile(t, s, q)[0]; d.Decisions[0].State != "dismissed" || len(d.Matches) != 1 || d.Advice == nil {
		t.Fatal(d)
	}
	endReview(t, s)
	managerAgain(t, s, scope, "downloads", "second")
	refused(t, s, "me", q)
	for _, id := range []string{"", "first", "second"} {
		v := historyView(t, s, id)
		if v.Pending != 0 || v.State != "complete" || len(v.Folders[0].Decisions) != 1 || v.Folders[0].Decisions[0].State != "dismissed" {
			t.Fatal(id, v)
		}
	}
	item = historyView(t, s, "").Folders[0].Decisions[0]
	q.Ref, q.Peer = &item.Ref, item.Peer
	other.Ref, other.Peer = item.Peer, nil
	change(t, s, other, FileEdit{Action: "forget"})
	refused(t, s, "me", q)
	for _, id := range []string{"first", "second"} {
		if v := historyView(t, s, id); len(v.Folders[0].Decisions) != 0 || len(v.Folders[0].Findings) != 1 {
			t.Fatal(id, v)
		}
	}
	endReview(t, s)
	managerAgain(t, s, scope, "downloads", "third")
	if historyView(t, s, "").Pending != 1 || historyView(t, s, "first").Pending != 0 {
		t.Fatal("re-review resurrected old membership or dismissal")
	}
}

func TestCompetingPairDecisionsAndReplacement(t *testing.T) {
	s, scope, q := managerReview(t, "downloads", map[string]string{"Guide.pdf": "one", "Guide v2.pdf": "two"})
	v := historyView(t, s, "")
	item := v.Folders[0].Decisions[0]
	q.Ref = &item.Ref
	results := make(chan error, 2)
	for _, action := range []string{"dismiss-finding", "keep-both"} {
		go func(q FileRequest) {
			q.Edit = &FileEdit{Action: action, Peer: item.Peer}
			_, err := s.Do(t.Context(), "me", Request{Action: "file", File: &q, Revision: v.Revision})
			results <- err
		}(q)
	}
	a, b := <-results, <-results
	if (a == nil) == (b == nil) || !errors.Is(errors.Join(a, b), ErrChanged) || historyView(t, s, "").Pending != 0 {
		t.Fatal(a, b)
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, item.Related), []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	q.Peer = item.Peer
	refused(t, s, "me", q)
	endReview(t, s)
	managerAgain(t, s, scope, "downloads", "second")
	if historyView(t, s, "").Pending != 1 {
		t.Fatal("replacement inherited a decision")
	}
}

func TestInterruptedInventoryDoesNotSettleEarlierDecision(t *testing.T) {
	s, scope, q := managerReview(t, "downloads", map[string]string{"Guide.pdf": "one", "Guide v2.pdf": "two"})
	first := historyView(t, s, "")
	q.Ref = &first.Folders[0].Decisions[0].Ref
	endReview(t, s)
	sel := Selection{Key: q.Key, Proof: scope.proof("me", q.Key)}
	if err := s.save(t.Context(), "me", session{ID: "interrupted", State: "waiting", Selected: []Selection{sel}}); err != nil {
		t.Fatal(err)
	}
	endReview(t, s)
	if v := historyView(t, s, ""); v.Pending != 1 || v.Folders[0].Progress != nil || historyView(t, s, "first").Pending != 1 {
		t.Fatal(v)
	}
	if len(inspectFile(t, s, q)[0].Decisions) != 1 || historyView(t, s, "interrupted").Pending != 0 {
		t.Fatal("misattributed earlier decision")
	}
	sel.Contents = true
	if err := s.save(t.Context(), "me", session{ID: "different", State: "waiting", Selected: []Selection{sel}}); err != nil {
		t.Fatal(err)
	}
	endReview(t, s)
	refused(t, s, "me", q)
}

func TestReportRequiresActualPinNotManagerAdvice(t *testing.T) {
	s, _, _ := managerReview(t, "desktop", map[string]string{"Poster export.png": "one"})
	c := Choices{Desktop: "Review temporary clutter"}
	s.host.Desktop = func(context.Context, string, Scope) func(string) Choices { return func(string) Choices { return c } }
	if historyView(t, s, "").Pending != 1 {
		t.Fatal("missing follow-up")
	}
	c.Desktop = "Keep visible"
	if v := historyView(t, s, ""); len(v.Folders[0].Decisions) != 0 {
		t.Fatal("active group mistaken for completed keep", v)
	}
	c.Pinned = true
	if v := historyView(t, s, ""); v.Pending != 0 || v.Folders[0].Decisions[0].State != "completed" {
		t.Fatal(v)
	}
}
