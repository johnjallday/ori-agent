package sessionhttp

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func codeBaseTest(t *testing.T) (*Handler, *workspace.Workspace, *pathselection.Store, string) {
	t.Helper()
	h, ws := newInterestBase(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	picker := pathselection.NewStore()
	h.SetTrustedPathSelectionResolver(picker)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	token, err := picker.IssueFor(root, ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseProjects, map[string]string{"selection_token": token}, 404, nil)
	changeRoom(t, h, ws.ID, `{"interest":"code"}`, 200)
	return h, ws, picker, root
}

func testProjectFolder(t *testing.T, root, name, marker string) string {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(path, 0750); err != nil {
		t.Fatal(err)
	}
	if marker != "" {
		if err := os.WriteFile(filepath.Join(path, marker), []byte("never open"), 0000); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func projectReviewTest(t *testing.T, h *Handler, ws *workspace.Workspace, picker *pathselection.Store, path string, individual bool) []projectFolderChoice {
	t.Helper()
	token, err := picker.IssueFor(path, ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	var got struct{ Projects []projectFolderChoice }
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"selection_token": token, "individual": individual}, 200, &got)
	return got.Projects
}

func TestBaseProjectsDiscoverExcludeRetry(t *testing.T) {
	h, ws, picker, root := codeBaseTest(t)
	for i, marker := range []string{"go.mod", "package.json", "Cargo.toml", "pyproject.toml", "requirements.txt", ".git"} {
		testProjectFolder(t, root, string(rune('a'+i)), marker)
	}
	testProjectFolder(t, root, "node_modules", "go.mod")
	testProjectFolder(t, root, ".hidden", "go.mod")
	testProjectFolder(t, root, "nested/below", "go.mod")
	testProjectFolder(t, root, "unmarked", "")
	if err := os.Symlink(filepath.Join(root, "a"), filepath.Join(root, "shortcut")); err != nil {
		t.Skip(err)
	}
	if err := os.Symlink(filepath.Join(root, "a", "go.mod"), filepath.Join(root, "unmarked", "go.mod")); err != nil {
		t.Fatal(err)
	}
	choices := projectReviewTest(t, h, ws, picker, root, false)
	if len(choices) != 6 {
		t.Fatalf("discovered %d", len(choices))
	}
	check := func(want int) {
		t.Helper()
		got, err := h.workspaceTaskStore.Get(ws.ID)
		if err != nil || len(got.DirectoryReferences) != len(ws.DirectoryReferences)+want {
			t.Fatalf("refs: %+v %v", got.DirectoryReferences, err)
		}
		for i, ref := range got.DirectoryReferences {
			if i < len(ws.DirectoryReferences) {
				if ws.DirectoryReferences[i].ID != ref.ID || ws.DirectoryReferences[i].Path != ref.Path || got.AgentsCanChangeFolder(ref.Path) != ws.AgentsCanChangeFolder(ref.Path) {
					t.Fatal("changed own folder")
				}
				continue
			}
			if ref.Path == root || ref.Path == filepath.Join(root, "f") || got.AgentsCanChangeFolder(ref.Path) {
				t.Fatalf("unapproved access %v", ref)
			}
		}
		if all, err := h.workspaceTaskStore.List(); err != nil || len(all) != 1 {
			t.Fatal("created workspace")
		}
	}
	check(0)
	commit := func(rows []projectFolderChoice, code int) {
		t.Helper()
		welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": rows}, code, nil)
	}
	commit([]projectFolderChoice{choices[0], choices[0]}, 409)
	check(0)
	commit(choices[:5], 200)
	check(5)
	commit(choices[:5], 409)
	check(5)
	again := projectReviewTest(t, h, ws, picker, root, false)
	if !again[0].Existing || again[5].Existing || again[0].Access != "read" {
		t.Fatal("wrong access")
	}
	commit(again[:5], 200)
	check(5)
}

func TestBaseProjectsRefuseSwapsAndUnauthorizedReview(t *testing.T) {
	h, ws, picker, root := codeBaseTest(t)
	testProjectFolder(t, root, "a", "go.mod")
	child := testProjectFolder(t, root, "b", "go.mod")
	picks := projectReviewTest(t, h, ws, picker, root, false)
	if len(picks) != 2 {
		t.Fatal("missing projects")
	}
	if err := os.Rename(child, child+"-old"); err != nil {
		t.Fatal(err)
	}
	testProjectFolder(t, root, "b", "go.mod")
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": picks}, 409, nil)
	got, err := h.workspaceTaskStore.Get(ws.ID)
	if err != nil || len(got.DirectoryReferences) != len(ws.DirectoryReferences) {
		t.Fatal("partial grant")
	}
	picks[0].Individual = true
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": picks[:1]}, 409, nil)
	wrong, _ := picker.IssueFor(root, "other")
	welcomePost(t, ws.ID, h.BaseProjects, map[string]string{"selection_token": wrong}, 409, nil)
	h.SetHireLookCheck(nil)
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": picks}, 403, nil)
}

func TestBaseProjectsIndividualWithoutMarker(t *testing.T) {
	h, ws, picker, root := codeBaseTest(t)
	project := testProjectFolder(t, root, "Draft", "")
	if len(projectReviewTest(t, h, ws, picker, root, false)) != 0 {
		t.Fatal("invented project")
	}
	picks := projectReviewTest(t, h, ws, picker, project, true)
	if len(picks) != 1 || picks[0].Name != "Draft" {
		t.Fatal("individual folder missing")
	}
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": picks}, 200, nil)
	got, err := h.workspaceStore.Get(ws.ID)
	if err != nil || len(got.DirectoryReferences) == 0 || got.DirectoryReferences[len(got.DirectoryReferences)-1].BaseProjectMarker == "" {
		t.Fatal("project classification did not persist")
	}
}

func TestBaseProjectStarsRequireCurrentProjectAndRevision(t *testing.T) {
	h, ws, picker, root := codeBaseTest(t)
	testProjectFolder(t, root, "Atlas", "go.mod")
	choices := projectReviewTest(t, h, ws, picker, root, false)
	welcomePost(t, ws.ID, h.BaseProjects, map[string]any{"link": choices}, 200, nil)
	latest, err := h.workspaceTaskStore.Get(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	id := latest.DirectoryReferences[len(latest.DirectoryReferences)-1].ID
	read := func() baseCollection {
		c, err := h.readCollection(t.Context(), ws.OwnerUserID, ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	star := func(id, rev string, value bool, code int) {
		t.Helper()
		changeRoom(t, h, ws.ID, fmt.Sprintf(`{"project_id":%q,"starred":%t,"revision":%q}`, id, value, rev), code)
	}
	rev := read().Revision
	star("other", rev, true, 404)
	changeRoom(t, h, ws.ID, fmt.Sprintf(`{"project_id":%q,"starred":true,"interest":"code"}`, id), 400)
	star(id, rev, true, 200)
	star(id, rev, false, 409)
	c := read()
	if !c.Stars[id] || c.Revision == rev {
		t.Fatal("lost active project")
	}
	star(id, c.Revision, false, 200)
	if len(read().Stars) != 0 {
		t.Fatal("still active")
	}
	changeRoom(t, h, ws.ID, fmt.Sprintf(`{"interest":"travel","revision":%q}`, read().Revision), 200)
	star(id, read().Revision, true, 404)
}
