package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func (f *linkedOpenFixture) reviewed(t *testing.T) reviewedDownloads {
	t.Helper()
	rows, parent := f.listAt(t)
	body := reviewedDownloads{RequestID: "one-press", ParentSelection: parent}
	for _, pair := range [][2]string{{"Song.rpp", "Albums"}, {"Song.als", "Albums"}, {"Notes.txt", "Notes"}, {"Alternate.RPP", ""}} {
		body.Items = append(body.Items, reviewedDownload{linkedMoveBodyItem: linkedMoveBodyItem{pair[0], rows[pair[0]].MoveSelection}, Folder: suggestedFolder{pair[1], rows[pair[1]].DestinationSelection}})
	}
	return body
}

func TestReviewedDownloadsOneUndoForSuccessfulMoves(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	f.h.SetOwnDownloads(func(path string) bool { return path == f.root })
	body := f.reviewed(t)
	collision := filepath.Join(f.root, "Albums", "Song.als")
	if err := os.WriteFile(collision, []byte("earlier file"), 0600); err != nil {
		t.Fatal(err)
	}
	run := func() LinkedMoveAnswer {
		out, _ := f.send(t, f.h.ApplyFolderProposal, body)
		var answer LinkedMoveAnswer
		decodeAnswer(t, out, &answer)
		return answer
	}
	answer := run()
	if answer.Moved != 2 || answer.Total != 4 || answer.Undo == nil || len(answer.Outcomes) != 4 || !strings.Contains(answer.Message, "Nothing was replaced") || run().MoveID != answer.MoveID {
		t.Fatalf("bad move/replay: %+v", answer)
	}
	for _, p := range []string{"Albums/Song.rpp", "Notes/Notes.txt", "Song.als", "Alternate.RPP"} {
		if !exists(t, filepath.Join(f.root, p)) {
			t.Fatal(p)
		}
	}
	if asks, _, _ := f.asking(t); !asks["Song.als"] || asks["Alternate.RPP"] {
		t.Fatalf("failed move and deliberate leave conflated: %+v", asks)
	}
	if data, err := os.ReadFile(collision); err != nil || string(data) != "earlier file" {
		t.Fatal("overwrote a collision")
	}
	out, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": answer.MoveID})
	var undo LinkedUndoAnswer
	decodeAnswer(t, out, &undo)
	if undo.Back != 2 || exists(t, filepath.Join(f.root, "Notes")) || !exists(t, filepath.Join(f.root, "Song.rpp")) || !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatalf("bad undo: %+v", undo)
	}
}
func TestReviewedDownloadsRefusesReplacementSourcesAndDestinations(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	body := f.reviewed(t)
	for _, p := range []string{"Albums", "Notes.txt"} {
		full := filepath.Join(f.root, p)
		if err := os.Rename(full, full+"-old"); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(f.root, "Albums"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Notes.txt"), []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	out, _ := f.send(t, f.h.ApplyFolderProposal, body)
	var a LinkedMoveAnswer
	decodeAnswer(t, out, &a)
	if a.Moved != 0 || len(a.Outcomes) != 4 || a.Undo != nil || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatalf("unexpected move: %+v", a)
	}
	if !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatal("replacement moved")
	}
}
func TestReviewedDownloadsNeverAdoptsANewlyOccupiedName(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	body := f.reviewed(t)
	if err := os.Mkdir(filepath.Join(f.root, "Notes"), 0700); err != nil {
		t.Fatal(err)
	}
	out, _ := f.send(t, f.h.ApplyFolderProposal, body)
	var a LinkedMoveAnswer
	decodeAnswer(t, out, &a)
	if a.Moved != 2 || exists(t, filepath.Join(f.root, "Notes", "Notes.txt")) || !strings.Contains(a.Message, "Choose another name") {
		t.Fatalf("unexpected move: %+v", a)
	}
}
func TestReviewedDownloadsRejectsTraversalAndExpiredParent(t *testing.T) {
	f, _ := downloadsFixture(t)
	body := f.reviewed(t)
	body.Items[2].Folder.Name = "../other"
	out, _ := f.send(t, f.h.ApplyFolderProposal, body)
	if out.Code != http.StatusBadRequest {
		t.Fatal(out.Body.String())
	}
	body.Items[2].Folder.Name = "Notes"
	body.ParentSelection = "expired"
	out, _ = f.send(t, f.h.ApplyFolderProposal, body)
	if out.Code != http.StatusConflict || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatal(out.Body.String())
	}
}
