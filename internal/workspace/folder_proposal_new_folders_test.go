package workspace

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// newFolderOf finds a folder of the draft by name.
func newFolderOf(view folderProposalView, name string) (proposalFolderView, bool) {
	for _, f := range view.Folders {
		if f.Name == name {
			return f, true
		}
	}
	return proposalFolderView{}, false
}

func tick(t *testing.T, f *linkedOpenFixture, view folderProposalView, name string, ticked bool) folderProposalView {
	t.Helper()
	out, next := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": view.Revision, "name": name, "ticked": ticked})
	if out.Code != http.StatusOK {
		t.Fatalf("tick %q: %d %s", name, out.Code, out.Body.String())
	}
	return next
}

func applyDraft(t *testing.T, f *linkedOpenFixture, view folderProposalView, request string) (LinkedMoveAnswer, folderProposalView) {
	t.Helper()
	fresh, _ := f.listAt(t)
	var items []moveItem
	for _, p := range view.Paths {
		items = append(items, moveItem{p, fresh[p].MoveSelection})
	}
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": request, "revision": view.Revision, "items": items})
	var answer struct {
		LinkedMoveAnswer
		Proposal folderProposalView `json:"proposal"`
	}
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &answer) != nil {
		t.Fatalf("apply: %d %s", out.Code, out.Body.String())
	}
	return answer.LinkedMoveAnswer, answer.Proposal
}

// A suggested new folder waits for its tick: its files count as staying, and
// Move leaves them where they are and makes no folder, while the other files
// still move.
func TestFolderProposalNewFolderWaitsForItsTick(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := readyProposal(t, f, newGate(), rows)
	notes, ok := newFolderOf(view, "Notes")
	if !ok || notes.Existing || notes.Ticked || view.Moves != 1 || view.Stays != 1 || view.Unticked != 1 || view.Place != "Downloads" {
		t.Fatalf("an unticked new folder: %+v", view)
	}
	// Ticking counts its file as moving; unticking puts it back. Neither makes
	// anything.
	ticked := tick(t, f, view, "Notes", true)
	if ticked.Revision != view.Revision+1 || ticked.Moves != 2 || ticked.Stays != 0 || ticked.Unticked != 0 {
		t.Fatalf("ticked: %+v", ticked)
	}
	unticked := tick(t, f, ticked, "Notes", false)
	if unticked.Moves != 1 || unticked.Unticked != 1 || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatalf("unticked: %+v", unticked)
	}
	// An existing folder has no tick, and an old revision is refused with the
	// current draft.
	if out, _ := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": unticked.Revision, "name": "Albums", "ticked": true}); out.Code != http.StatusBadRequest {
		t.Fatalf("ticked an existing folder: %d", out.Code)
	}
	if out, current := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": view.Revision, "name": "Notes", "ticked": true}); out.Code != http.StatusConflict || current.Revision != unticked.Revision {
		t.Fatalf("a stale tick: %d %+v", out.Code, current)
	}

	requireMacMove(t)
	answer, done := applyDraft(t, f, unticked, "a-1")
	if answer.Moved != 1 || len(answer.Made) != 0 || done.Outcome == nil || done.Outcome.Stayed != 1 {
		t.Fatalf("moved: %+v", answer)
	}
	if !exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) || !exists(t, filepath.Join(f.root, "Notes.txt")) || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatal("an unticked new folder was made, or its file moved")
	}
	turns := chat.all()
	if last := turns[len(turns)-1].content; !strings.Contains(last, "Notes.txt: Left in Downloads: the new folder “Notes” was not ticked.") || strings.Contains(last, "Made the folder") {
		t.Fatalf("outcome turn: %q", last)
	}
}

// A ticked new folder is made at Move, with its files, and named in the result
// both views and the conversation show. Undo removes it while it is empty.
func TestFolderProposalTickedNewFolderIsMadeAtMove(t *testing.T) {
	requireMacMove(t)
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := tick(t, f, readyProposal(t, f, newGate(), rows), "Notes", true)
	answer, done := applyDraft(t, f, view, "a-1")
	if answer.Moved != 2 || !slices.Equal(answer.Made, []string{"Downloads › Notes"}) || !strings.Contains(answer.Message, "Made the folder Downloads › Notes.") {
		t.Fatalf("answer: %+v", answer)
	}
	if done.Outcome == nil || !slices.Equal(done.Outcome.Made, []string{"Downloads › Notes"}) || !exists(t, filepath.Join(f.root, "Notes", "Notes.txt")) {
		t.Fatalf("outcome: %+v", done.Outcome)
	}
	turns := chat.all()
	if last := turns[len(turns)-1].content; !strings.Contains(last, "Made the folder Downloads › Notes.") {
		t.Fatalf("outcome turn: %q", last)
	}
	out, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": answer.MoveID})
	var undo LinkedUndoAnswer
	decodeAnswer(t, out, &undo)
	if undo.Back != 2 || exists(t, filepath.Join(f.root, "Notes")) || !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatalf("undo: %+v", undo)
	}
}

// A ticked folder that ends up with no files is not made.
func TestFolderProposalTickedNewFolderWithoutFilesIsNotMade(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := tick(t, f, readyProposal(t, f, newGate(), rows), "Notes", true)
	_, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", ""}})
	if notes, ok := newFolderOf(edited, "Notes"); !ok || !notes.Ticked || edited.Unticked != 0 {
		t.Fatalf("an emptied new folder is still offered, with its tick: %+v", edited)
	}
	answer, _ := applyDraft(t, f, edited, "a-1")
	if answer.Moved != 1 || len(answer.Made) != 0 || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatalf("made a folder for no files: %+v", answer)
	}
}

// The name of a new folder is the person's to retype. A rename keeps its files,
// its tick and the lead's reason; a refused name keeps the previous one and
// says why, and nothing is made either way.
func TestFolderProposalRenamesANewFolder(t *testing.T) {
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	_, created := suggest(t, f, "r", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}})
	<-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Mixes", "Song.als": "Mixes", "Notes.txt": "Notes"},
		Reasons: map[string]string{"Mixes": "Both are mixes of one song.", "Notes": "Loose notes."}}
	view := tick(t, f, settled(t, f, created.ID), "Mixes", true)

	rename := func(from, to string) (*http.Response, folderProposalView, string) {
		t.Helper()
		out, next := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": view.Revision, "name": from, "rename": to})
		var refusal struct {
			Error    string             `json:"error"`
			Code     string             `json:"code"`
			Proposal folderProposalView `json:"proposal"`
		}
		_ = json.Unmarshal(out.Body.Bytes(), &refusal)
		if out.Code == http.StatusUnprocessableEntity {
			if refusal.Code != newFolderNameRefused {
				t.Fatalf("refusal code: %s", out.Body.String())
			}
			next = refusal.Proposal
		}
		return out.Result(), next, refusal.Error
	}
	for _, tc := range []struct{ to, want string }{
		{"  ", "A new folder needs a name."},
		{"Mixes/2026", "A folder name can’t contain / or \\."},
		{".mixes", "Files doesn’t make hidden folders."},
		{"albums", "Downloads already has a folder called “Albums”. Pick it with Change folder…."},
		{"NOTES", "This proposal already suggests a new folder called “Notes”. Pick it with Change folder…."},
		{"song.RPP", "Downloads already has a file called “Song.rpp”. Choose another name."},
	} {
		res, current, why := rename("Mixes", tc.to)
		if res.StatusCode != http.StatusUnprocessableEntity || !strings.HasPrefix(why, tc.want) || current.Revision != view.Revision {
			t.Fatalf("rename to %q: %d %q %+v", tc.to, res.StatusCode, why, current)
		}
	}
	res, renamed, _ := rename("Mixes", " Song mixes ")
	mixes, ok := newFolderOf(renamed, "Song mixes")
	if res.StatusCode != http.StatusOK || !ok || !mixes.Ticked || renamed.Revision != view.Revision+1 ||
		!slices.Equal(renamed.Choices, []string{"Song mixes", "Song mixes", "Notes"}) || renamed.Reasons["Song mixes"] != "Both are mixes of one song." || renamed.Reasons["Mixes"] != "" {
		t.Fatalf("renamed: %d %+v", res.StatusCode, renamed)
	}
	if _, still := newFolderOf(renamed, "Mixes"); still {
		t.Fatal("the old name is still offered")
	}
	for _, name := range []string{"Mixes", "Song mixes", "Notes"} {
		if exists(t, filepath.Join(f.root, name)) {
			t.Fatalf("renaming made %q", name)
		}
	}
	// Only a suggested new folder can be renamed.
	if out, _ := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": renamed.Revision, "name": "Albums", "rename": "Records"}); out.Code != http.StatusBadRequest {
		t.Fatalf("renamed an existing folder: %d", out.Code)
	}
	if out, _ := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": renamed.Revision, "name": "Notes"}); out.Code != http.StatusBadRequest {
		t.Fatalf("an edit that neither ticks nor renames: %d", out.Code)
	}
	// A name taken on disk since it was typed is refused at Move, as a
	// suggested one is.
	if err := os.Mkdir(filepath.Join(f.root, "Song mixes"), 0o700); err != nil {
		t.Fatal(err)
	}
	requireMacMove(t)
	answer, _ := applyDraft(t, f, renamed, "a-1")
	if answer.Moved != 0 || exists(t, filepath.Join(f.root, "Song mixes", "Song.rpp")) || !strings.Contains(answer.Message, "Choose another name") {
		t.Fatalf("moved into a folder made since: %+v", answer)
	}
}

// A lead's revision keeps the tick of a new folder it still proposes under the
// same name; a newly proposed one starts unticked.
func TestFolderProposalRevisionKeepsTheTicksOfFoldersStillProposed(t *testing.T) {
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := tick(t, f, readyProposal(t, f, g, rows), "Notes", true)
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Put the song in its own folder"})
	input := <-g.started
	if input.Current["Notes.txt"] != "Notes" || slices.Contains(input.Folders, "Notes") {
		t.Fatalf("the revision's input: %#v", input)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Songs", "Notes.txt": "Notes"}}
	revised := settled(t, f, view.ID)
	notes, _ := newFolderOf(revised, "Notes")
	songs, _ := newFolderOf(revised, "Songs")
	if revised.Late || !notes.Ticked || songs.Ticked || songs.Existing || revised.Moves != 1 || revised.Unticked != 1 {
		t.Fatalf("revised: %+v", revised)
	}
}

// A tick made while the lead revises is newer than the draft it revises: the
// late answer never drops it.
func TestFolderProposalLateRevisionKeepsATickMadeMeanwhile(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := readyProposal(t, f, g, rows)
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Only use existing folders"})
	<-g.started
	ticked := tick(t, f, view, "Notes", true)
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Albums", "Notes.txt": ""}}
	after := settled(t, f, view.ID)
	notes, _ := newFolderOf(after, "Notes")
	if !after.Late || after.Revision != ticked.Revision || !notes.Ticked || !slices.Equal(after.Choices, []string{"Albums", "Notes"}) {
		t.Fatalf("a late answer dropped a tick: %+v", after)
	}
	if turns := chat.all(); !strings.Contains(turns[len(turns)-1].content, "kept your changes") {
		t.Fatalf("turns: %+v", turns)
	}
}
