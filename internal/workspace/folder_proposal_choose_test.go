package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// chosenSelections stands in for the folder dialog: each token is a folder it
// accepted for this workspace.
type chosenSelections map[string]string

func (s chosenSelections) Issue(path string) (string, error) { return "", errors.New("not used") }
func (s chosenSelections) ResolveFor(token, scope string) (string, error) {
	if path, ok := s[token]; ok {
		return path, nil
	}
	return "", errors.New("expired")
}

// refusingPaths is Files' move rules refusing one folder in their own words.
type refusingPaths struct {
	testLinkedPathChecker
	folder, why string
}

func (r refusingPaths) Check(p string) (TypedFolderPath, error) {
	if canonicalWorkspaceRoot(p) == canonicalWorkspaceRoot(r.folder) {
		return TypedFolderPath{}, errors.New(r.why)
	}
	return r.testLinkedPathChecker.Check(p)
}

// chooseFolder sends the link request Choose a folder… sends.
func chooseFolder(t *testing.T, f *linkedOpenFixture, body map[string]any) (*httptest.ResponseRecorder, struct {
	Directory directoryView `json:"directory"`
	Reused    bool          `json:"reused"`
	Message   string        `json:"message"`
}) {
	t.Helper()
	data, _ := json.Marshal(body)
	req := httptest.NewRequest("POST", "http://localhost/directories", strings.NewReader(string(data)))
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("workspaceID", f.id)
	out := httptest.NewRecorder()
	f.h.CreateDirectory(out, req)
	var answer struct {
		Directory directoryView `json:"directory"`
		Reused    bool          `json:"reused"`
		Message   string        `json:"message"`
	}
	_ = json.Unmarshal(out.Body.Bytes(), &answer)
	return out, answer
}

func (f *linkedOpenFixture) linkIDs(t *testing.T) []string {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, ref := range ws.DirectoryReferences {
		ids = append(ids, ref.ID)
	}
	return ids
}

// A folder picked through Choose a folder… is linked read only (no write
// grant, no look) with the dialog's own selection, and is then a folder the
// request can file into.
func TestChooseAFolderLinksItReadOnly(t *testing.T) {
	f, _ := downloadsFixture(t)
	docs := t.TempDir()
	if err := os.MkdirAll(filepath.Join(docs, "Contracts"), 0o700); err != nil {
		t.Fatal(err)
	}
	f.h.pathSelectionIssuer = chosenSelections{"docs": docs}
	out, linked := chooseFolder(t, f, map[string]any{"selection_token": "docs", "suggest_from": "project"})
	if out.Code != http.StatusCreated || linked.Directory.ID == "" || linked.Reused || linked.Directory.Name != filepath.Base(docs) {
		t.Fatalf("link: %d %s", out.Code, out.Body.String())
	}
	ws, _ := f.store.Get(f.id)
	if ws.hasLinkedFolderGrant(linked.Directory.ID) {
		t.Fatal("Choose a folder… gave agents a write grant")
	}
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	if out, _ := suggestIn(t, f, "r", linked.Directory.ID, []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}); out.Code != http.StatusOK {
		t.Fatalf("asking about the chosen folder: %d %s", out.Code, out.Body.String())
	}
	if input := <-g.started; input.Folder != filepath.Base(docs) || len(input.Folders) != 1 || input.Folders[0] != "Contracts" {
		t.Fatalf("input: %#v", input)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Notes.txt": ""}}

	// The same folder again is the link it already is, with its access.
	again, reused := chooseFolder(t, f, map[string]any{"selection_token": "docs", "suggest_from": "project"})
	if again.Code != http.StatusOK || !reused.Reused || reused.Directory.ID != linked.Directory.ID || len(f.linkIDs(t)) != 2 {
		t.Fatalf("relink: %d %s links=%v", again.Code, again.Body.String(), f.linkIDs(t))
	}
	// It needs the dialog's selection, and it is never a write link.
	if bad, _ := chooseFolder(t, f, map[string]any{"path": docs, "name": "Docs", "suggest_from": "project"}); bad.Code != http.StatusBadRequest {
		t.Fatalf("a path without the dialog: %d", bad.Code)
	}
	if bad, _ := chooseFolder(t, f, map[string]any{"selection_token": "docs", "suggest_from": "project", "access": "write"}); bad.Code != http.StatusBadRequest {
		t.Fatalf("a write link: %d", bad.Code)
	}
}

// Each refusal links nothing and says why, in this order: Files' move rules
// in their own words, an overlap with the Downloads folder, another disk.
func TestChooseAFolderRefusalsLinkNothing(t *testing.T) {
	f, _ := downloadsFixture(t)
	docs, home := t.TempDir(), t.TempDir()
	f.h.pathSelectionIssuer = chosenSelections{"inside": filepath.Join(f.root, "Albums"), "home": home, "docs": docs}
	f.h.typedFolderPaths = refusingPaths{folder: home, why: "That is your whole home folder. Choose a folder inside it."}
	before := f.linkIDs(t)
	for _, tc := range []struct{ token, want string }{
		{"home", "That is your whole home folder. Choose a folder inside it."},
		{"inside", "That folder overlaps Downloads. To file inside Downloads, choose it in the list."},
	} {
		out, answer := chooseFolder(t, f, map[string]any{"selection_token": tc.token, "suggest_from": "project"})
		if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), tc.want) || answer.Directory.ID != "" {
			t.Fatalf("%s: %d %s", tc.token, out.Code, out.Body.String())
		}
	}
	// A folder on another disk: no second volume here, so the device
	// comparison is made to say "another disk".
	defer func(was func(a, b string) bool) { sameDisk = was }(sameDisk)
	sameDisk = func(string, string) bool { return false }
	out, _ := chooseFolder(t, f, map[string]any{"selection_token": "docs", "suggest_from": "project"})
	want := filepath.Base(docs) + " is on a different disk. Ori only moves files within one disk, so nothing was linked."
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), want) {
		t.Fatalf("another disk: %d %s", out.Code, out.Body.String())
	}
	if after := f.linkIDs(t); len(after) != len(before) {
		t.Fatalf("a refusal linked something: %v", after)
	}
}

// With no lead to ask, a chosen folder's proposal opens for choosing by hand,
// with that folder's folders in the pickers (and none from Downloads).
func TestChosenFolderWithoutALeadOffersItsFoldersByHand(t *testing.T) {
	f := newMoveFixture(t)
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		r, err := ws.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		r.Name = "Downloads"
		return ws.UpdateDirectoryReference(*r)
	}); err != nil {
		t.Fatal(err)
	}
	docs := t.TempDir()
	if err := os.MkdirAll(filepath.Join(docs, "Music", "Demos"), 0o700); err != nil {
		t.Fatal(err)
	}
	f.link(t, "documents", "Documents", docs)
	rows, _ := f.listAt(t)
	_, view := suggestIn(t, f, "r", "documents", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}})
	if view.State != proposalUnavailable || view.Place != "Documents" || len(view.Folders) != 2 || view.Folders[0].Name != "Music" || view.Folders[1].Name != "Music/Demos" {
		t.Fatalf("by hand: %+v", view)
	}
	if out, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Music/Demos"}}); out.Code != http.StatusOK || edited.Moves != 1 {
		t.Fatalf("a choice by hand: %d %+v", out.Code, edited)
	}
}

// A folder that was linked and is then on another disk at Move moves nothing
// (the same stand-in for a second volume).
func TestChosenFolderMoveRefusesAnotherDisk(t *testing.T) {
	f, _, _ := chosenFixture(t)
	view := proposedIn(t, f)
	defer func(was func(a, b string) bool) { sameDisk = was }(sameDisk)
	sameDisk = func(string, string) bool { return false }
	fresh, _ := f.listAt(t)
	items := []moveItem{}
	for _, p := range view.Paths {
		items = append(items, moveItem{p, fresh[p].MoveSelection})
	}
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a", "revision": view.Revision, "items": items})
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "Documents is on a different disk from Downloads. Nothing was moved.") {
		t.Fatalf("another disk at Move: %d %s", out.Code, out.Body.String())
	}
}
