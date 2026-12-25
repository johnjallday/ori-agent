package awayreview

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceIdeasOnlyWithinAnExplicitAwaySelection(t *testing.T) {
	s, _ := fixture(t)
	ctx := t.Context()
	view, err := s.Do(ctx, "me", Request{Action: "view"})
	if err != nil {
		t.Fatal(err)
	}
	start := Request{Action: "activate", Revision: view.Revision, Selected: []Selection{view.Folders[0].Selection}}
	for _, keys := range [][]string{{"desktop"}, {"documents", "documents"}, {"unknown"}} {
		start.WorkspaceIdeas = keys
		if _, err := s.Do(ctx, "me", start); !errors.Is(err, ErrChanged) {
			t.Fatal(keys, err)
		}
	}
	start.WorkspaceIdeas = []string{"documents"}
	start.Action = "scan"
	if _, err := s.Do(ctx, "me", start); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	start.Action = "activate"
	if _, err := s.Do(ctx, "me", start); err != nil {
		t.Fatal(err)
	}
	live, err := s.load(ctx, "me")
	if err != nil || len(live.WorkspaceIdeas) != 1 || live.Selected[0].Contents || live.AI != nil {
		t.Fatal(live, err)
	}
}

func TestWorkspaceIdeasRespectCurrentVersionsDepthCorrectionsAndWithdrawal(t *testing.T) {
	s, scope, docs := folderFixture(t)
	ctx := t.Context()
	put := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(docs, path), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(docs, "Private"), 0700); err != nil {
		t.Fatal(err)
	}
	put("Private/main.tex", "secret")
	put("Private-song.rpp", "content")
	put("two.rpp", "content")
	put("x.txt", "Trip itinerary")
	put("y.txt", "Trip itinerary")
	put("receipt.pdf", "single")
	for i := range 20 {
		put(fmt.Sprintf("other%d.txt", i), "no category")
	}
	put("go.mod", "example")
	run := func(id string, contents, ideas bool) {
		t.Helper()
		sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: contents}
		r := session{ID: id, State: "complete", Selected: []Selection{sel}}
		if ideas {
			r.WorkspaceIdeas = []string{"documents"}
		}
		if err := s.reviewFiles(ctx, "me", r); err != nil {
			t.Fatal(err)
		}
		if err := s.save(ctx, "me", r); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want ...string) {
		t.Helper()
		v := historyView(t, s, "")
		if len(v.WorkspaceIdeas) != len(want) {
			t.Fatalf("got %+v, want %v", v.WorkspaceIdeas, want)
		}
		raw, _ := json.Marshal(v.WorkspaceIdeas)
		if strings.Contains(string(raw), "Private") || strings.Contains(string(raw), "Trip") || strings.Contains(string(raw), "go.mod") {
			t.Fatal(string(raw))
		}
		for _, id := range want {
			found := false
			for _, idea := range v.WorkspaceIdeas {
				if idea.Interest == id && idea.Folder == "documents" {
					found = true
				}
			}
			if !found {
				t.Fatalf("%s absent from %+v", id, v.WorkspaceIdeas)
			}
		}
	}
	run("off", false, false)
	check()
	endReview(t, s)
	run("shallow", false, true)
	check("audio", "code")
	if v := historyView(t, s, ""); v.Folders[0].Progress.Reused < 20 {
		t.Fatal(v.Folders[0].Progress)
	}
	if v := historyView(t, s, "shallow"); v.Suggesting || len(v.WorkspaceIdeas) > 0 {
		t.Fatal("explicit history must stay private")
	}
	if v, err := s.Do(ctx, "me", Request{Action: "summary"}); err != nil || v.Suggesting || len(v.WorkspaceIdeas) > 0 {
		t.Fatal(v, err)
	}
	put("Private-song.rpp", "new bytes")
	put("two.rpp", "replaced")
	check("code")
	endReview(t, s)
	check()
	run("deep", true, true)
	check("audio", "code", "travel")
	q := FileRequest{Key: "documents", Workspace: scope.Workspace}
	change(t, s, fileNamed(t, s, q, "x.txt"), FileEdit{Action: "correct", Field: "category", Value: "general"})
	check("audio", "code")
	change(t, s, fileNamed(t, s, q, "go.mod"), FileEdit{Action: "forget"})
	check("audio")
	scope.Instance = "replacement"
	check()
	scope.Instance = "seat"
	if _, err := s.Do(ctx, "me", Request{Action: "stop-discovery", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	check()
	if _, err := s.Do(ctx, "me", Request{Action: "forget", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(ctx, "me", Request{Action: "history"}); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
}
