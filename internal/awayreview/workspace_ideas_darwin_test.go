package awayreview

import (
	"context"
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
		var err error
		r.IdeaRows, err = s.collectIdeaRows(ctx, "me", r)
		if err != nil {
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
	if _, err := s.Do(ctx, "me", Request{Action: "stop-discovery", Review: "deep", Revision: s.revision}); err != nil {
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

func TestWorkspaceIdeasWithdrawalBindsReviewAndSurvivesResume(t *testing.T) {
	s, scope, _ := folderFixture(t)
	ctx := t.Context()
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents")}
	run := session{ID: "current", State: "waiting", Selected: []Selection{sel}, WorkspaceIdeas: []string{"documents"}}
	if err := s.save(ctx, "me", run); err != nil {
		t.Fatal(err)
	}
	paused := historyView(t, s, "")
	if paused.State != "paused" || !paused.Suggesting || len(paused.WorkspaceIdeas) > 0 {
		t.Fatal(paused)
	}
	stop := Request{Action: "stop-discovery", Revision: paused.Revision}
	for _, wrong := range []string{"", "previous"} {
		stop.Review = wrong
		if _, err := s.Do(ctx, "me", stop); !errors.Is(err, ErrChanged) {
			t.Fatal(err)
		}
	}
	stop.Review = paused.Review
	if _, err := s.Do(ctx, "me", stop); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(ctx, "me", Request{Action: "resume", Revision: s.revision}); err != nil {
		t.Fatal(err)
	}
	live, err := s.load(ctx, "me")
	if err != nil || live.ID != run.ID || len(live.WorkspaceIdeas) != 0 || len(live.Selected) != 1 {
		t.Fatal(err, live)
	}
}

func TestWorkspaceIdeaWitnessesBoundedAndRecheckedAcrossFolders(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	ctx := t.Context()
	docs := scopes["documents"].Root.Path
	for i := range 20 {
		if err := os.WriteFile(filepath.Join(docs, fmt.Sprintf("note-%d.md", i)), []byte("Private"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(docs, "project.rpp"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	run := session{ID: "bounded", State: "complete", WorkspaceIdeas: []string{"documents", "downloads"}}
	for _, key := range run.WorkspaceIdeas {
		run.Selected = append(run.Selected, s.offer(ctx, "me", key).Selection)
	}
	if err := s.reviewFiles(ctx, "me", run); err != nil {
		t.Fatal(err)
	}
	var err error
	run.IdeaRows, err = s.collectIdeaRows(ctx, "me", run)
	if err != nil || len(run.IdeaRows["documents"]) != witnessesPerIdea+1 {
		t.Fatal(err, run.IdeaRows)
	}
	if err := s.save(ctx, "me", run); err != nil {
		t.Fatal(err)
	}
	live, err := s.load(ctx, "me")
	if err != nil {
		t.Fatal(err)
	}
	v := historyView(t, s, "")
	if len(v.WorkspaceIdeas) != 2 || !strings.Contains(fmt.Sprint(v.WorkspaceIdeas), "notes") {
		t.Fatal(v.WorkspaceIdeas)
	}
	resolve := s.resolve
	s.resolve = func(ctx context.Context, owner, key string) (Scope, error) {
		if key == "downloads" {
			scopes["documents"].Instance = "replacement"
		}
		return resolve(ctx, owner, key)
	}
	ideas, err := s.workspaceIdeas(ctx, "me", live, v.Folders)
	if err != nil || len(ideas) != 0 || scopes["documents"].Instance != "replacement" {
		t.Fatal(err, ideas)
	}
}
