package sessionhttp

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestBaseLookSelectionUsesOnlySavedLabels(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		t.Fatal("model resolved during selection")
		return WelcomePlanner{}
	})
	id := uuid.NewString()
	if code, _, _ := postCollected(t, h, ws.ID, map[string]string{"id": id, "kind": "idea", "title": "Trip", "text": "private"}); code != 200 {
		t.Fatal(code)
	}
	root := testProjectFolder(t, t.TempDir(), "Atlas", "go.mod")
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.AddDirectoryReference(workspace.DirectoryReference{ID: "atlas", Name: "Atlas", Path: root})
	}); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "pause", Revision: g.Revision, Step: 1, Preferences: &basePreferences{Purpose: "private draft"}}, 200, &g)
	req := &lookRequest{}
	a := guideAction{Action: "look_sources", Revision: g.Revision, Look: req}
	var c lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &c)
	if c.Snapshot == "" || len(c.Labels) != 2 || c.folders != nil {
		t.Fatalf("%+v", c)
	}
	a.Action = "look_inspect"
	req.Snapshot = c.Snapshot
	key := "note:" + id
	for _, bad := range [][]string{nil, {key, key}, {"folder:unknown"}, {root}} {
		req.Selection = bad
		welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	}
	req.Selection = []string{key}
	var result lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	if len(result.Labels) != 1 || result.Labels[0].Title != "Trip" {
		t.Fatalf("%+v", result)
	}
	if saved := getGuide(t, h, ws.ID, 200); saved.Draft == nil || saved.Draft.Purpose != "private draft" || saved.Revision != g.Revision {
		t.Fatal("modified draft")
	}
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	welcomePost(t, ws.ID, h.BaseGuide, a, 404, nil)
}

func lookFixture(t *testing.T) (*Handler, *workspace.Workspace, guideAction, string) {
	t.Helper()
	h, ws, g := newGuidedBase(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	atlas := testProjectFolder(t, root, "Atlas", "go.mod")
	private := testProjectFolder(t, atlas, "Private", "Excluded.txt")
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
		for _, dir := range []string{atlas, private} {
			name := filepath.Base(dir)
			if err := w.AddDirectoryReference(workspace.DirectoryReference{ID: name, Name: name, Path: dir}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a := guideAction{Action: "look_sources", Revision: g.Revision, Look: &lookRequest{}}
	var c lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &c)
	a.Action = "look_inspect"
	a.Look = &lookRequest{Snapshot: c.Snapshot, Selection: []string{"folder:Atlas"}}
	return h, ws, a, atlas
}

func TestBaseLookNestedExclusionsAndStaleContinuation(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	for _, folder := range []string{"Tax", "node_modules", ".secret", "dist", "Drafts"} {
		testProjectFolder(t, atlas, folder, "Hidden.txt")
	}
	testProjectFolder(t, atlas, "Docs", "Roadmap.md")
	if err := os.Symlink(filepath.Join(atlas, "Private"), filepath.Join(atlas, "Shortcut")); err != nil {
		t.Fatal(err)
	}
	a.Look.Exclude = []string{"Tax", "drafts"}
	var first lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &first)
	if !first.Partial || !first.More || first.Skipped != 7 || len(first.Labels) != 3 || first.Labels[2].Marker == "" || first.Inspection == "" {
		t.Fatalf("%+v", first)
	}
	a.Look.Pages = first.Pages
	a.Look.Inspection = first.Inspection
	a.Look.Exclude = []string{"Tax"}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Look.Exclude = []string{"Tax", "drafts"}
	var second lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &second)
	if second.Partial || second.Unavailable > 0 || len(second.Labels) != 4 || second.Labels[3].Title != "Roadmap.md" || second.Labels[3].Modified == "" || second.Labels[3].Parent != 2 {
		t.Fatalf("%+v", second)
	}
	if err := os.Rename(filepath.Join(atlas, "go.mod"), filepath.Join(atlas, "Other")); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
}

func TestBaseLookPagesAndUnavailableLinks(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	for i := range workspace.DirectoryListMaxEntries {
		if err := os.WriteFile(filepath.Join(atlas, fmt.Sprintf("Plan-%03d", i)), nil, 0000); err != nil {
			t.Fatal(err)
		}
	}
	var first, second lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &first)
	if first.Pages != 1 || !first.More || len(first.Labels) > 501 || !first.Partial {
		t.Fatal("first page not bounded")
	}
	a.Look.Inspection, a.Look.Pages = first.Inspection, first.Pages
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &second)
	if second.Partial || second.Pages != 2 || len(second.Labels) != 502 || second.Skipped != 1 {
		t.Fatal("did not finish bounded continuation")
	}
	if err := os.Rename(atlas, atlas+"-away"); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Look.Inspection, a.Look.Pages = "", 0
	var missing lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &missing)
	if missing.Unavailable != 1 || !missing.Partial || missing.Labels[0].Status != "Unavailable" {
		t.Fatalf("%+v", missing)
	}
}

func TestBaseLookDirectLinksUnderIgnoredFoldersAreSkipped(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	for _, parent := range []string{"node_modules", ".private", "Generated"} {
		root := testProjectFolder(t, filepath.Join(atlas, parent), "Docs", "Hidden.txt")
		if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
			return w.AddDirectoryReference(workspace.DirectoryReference{ID: parent, Name: "Docs", Path: root})
		}); err != nil {
			t.Fatal(err)
		}
	}
	a.Action, a.Look = "look_sources", &lookRequest{}
	var catalog lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &catalog)
	a.Action = "look_inspect"
	a.Look.Snapshot = catalog.Snapshot
	a.Look.Selection = []string{"folder:Atlas", "folder:node_modules", "folder:.private", "folder:Generated"}
	var first, next lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &first)
	a.Look.Inspection, a.Look.Pages = first.Inspection, first.Pages
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &next)
	if next.More || next.Skipped != 7 || next.Unavailable != 0 || len(next.Labels) != 5 {
		t.Fatalf("unexpected access through a direct link: %+v", next)
	}
	for _, row := range next.Labels[1:4] {
		if row.Status != "Skipped" {
			t.Fatal(row)
		}
	}
}

func TestBaseLookSkipsDirectLinkIntoAnotherWorkspace(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	root := testProjectFolder(t, filepath.Join(h.workspaceStore.BasePath(), "other"), "notes", "Private.md")
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
		return w.AddDirectoryReference(workspace.DirectoryReference{ID: "notes", Name: "Notes", Path: root})
	}); err != nil {
		t.Fatal(err)
	}
	a.Action, a.Look = "look_sources", &lookRequest{}
	var catalog lookCatalog
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &catalog)
	a.Action = "look_inspect"
	a.Look.Snapshot, a.Look.Selection = catalog.Snapshot, []string{"folder:notes"}
	var result lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	if result.Skipped != 1 || len(result.Labels) != 1 || result.Labels[0].Status != "Skipped" {
		t.Fatal(result)
	}
}

func TestBaseLookNeverReplaysAlteredScope(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	a.Look.Exclude = []string{"Private"}
	var first lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &first)
	g := getGuide(t, h, ws.ID, 200)
	current, err := h.workspaceTaskStore.Get(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := h.lookSources(t.Context(), current, &g)
	if err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*lookRequest){
		func(req *lookRequest) { req.Exclude = nil },
		func(req *lookRequest) { req.Selection = []string{"folder:Private"} },
		func(req *lookRequest) { req.Pages++ },
	} {
		req := *a.Look
		req.Inspection, req.Pages = first.Inspection, first.Pages
		mutate(&req)
		scan := catalog.scan(catalog.selected(req), req, h.everydayGuards())
		if len(scan.pending) == 0 {
			t.Fatal("test requires a valid folder selection")
		}
		if scan.replay(t.Context(), req) == nil || scan.Pages != 0 || scan.raw != 0 {
			t.Fatal("altered scope reached directory inspection")
		}
	}
}

func TestBaseLookNestedLinksAreListedOnlyOnce(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	a.Look.Selection = append(a.Look.Selection, "folder:Private")
	var first, second lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &first)
	a.Look.Inspection, a.Look.Pages = first.Inspection, first.Pages
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &second)
	if len(second.Labels) != 4 || second.Labels[3].Title != "Excluded.txt" || second.Labels[3].Parent != 2 {
		t.Fatal(second.Labels)
	}
	summary, _ := second.summary(lookRequest{Omit: []int{2}})
	if len(summary.Items) != 2 || summary.Items[0].Title != "Atlas" || summary.Items[1].Title != "go.mod" {
		t.Fatal(summary)
	}
}

func TestBaseLookUnavailableEntriesAreSeparateFromSkips(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	for _, name := range []string{"A", "B"} {
		dir := testProjectFolder(t, atlas, name, "Hidden.txt")
		if err := os.Chmod(dir, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(dir, 0750) })
		if _, err := os.ReadDir(dir); err == nil {
			t.Skip("this account can read directories with no permissions")
		}
	}
	var result lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	if result.Skipped != 1 || result.Unavailable != 2 || !result.Partial || result.More || len(result.Labels) != 4 || result.Labels[0].Status != "Partial" {
		t.Fatal(result)
	}
	for i, title := range []string{"A", "B"} {
		if result.Labels[i+1].Status != "Unavailable" || result.Labels[i+1].Title != title {
			t.Fatal(result.Labels)
		}
	}
	summary, _ := result.summary(lookRequest{})
	if len(summary.Items) != 2 {
		t.Fatal(summary)
	}
}
