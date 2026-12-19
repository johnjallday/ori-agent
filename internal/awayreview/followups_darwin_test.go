package awayreview

import (
	"context"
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

func TestReportRequiresActualPinNotManagerAdvice(t *testing.T) {
	s, _, _ := managerReview(t, "desktop", map[string]string{"Poster export.png": "one"})
	c := Choices{Desktop: "Review temporary clutter"}
	s.host.Choices = func(context.Context, string, string, Scope, string) Choices { return c }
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
