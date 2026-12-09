package workspace

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// movedIntoDocuments files three downloads into Documents (one into a new
// folder Files makes) and returns the Move's answer.
func movedIntoDocuments(t *testing.T, f *linkedOpenFixture) LinkedMoveAnswer {
	t.Helper()
	view := tick(t, f, proposedIn(t, f), "Brand plan", true)
	answer, _ := applyDraft(t, f, view)
	if answer.Moved != 3 || answer.Undo == nil {
		t.Fatalf("move: %+v", answer)
	}
	return answer
}

func undo(t *testing.T, f *linkedOpenFixture, moveID string) (*httptest.ResponseRecorder, LinkedUndoAnswer) {
	t.Helper()
	out, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": moveID})
	var answer LinkedUndoAnswer
	_ = json.Unmarshal(out.Body.Bytes(), &answer)
	return out, answer
}

func (f *linkedOpenFixture) lines(t *testing.T) []LinkedMoveLine {
	t.Helper()
	refs, err := f.h.linkedFileSources(f.id)
	if err != nil {
		t.Fatal(err)
	}
	return f.h.linkedMoves.Lines(refs)
}

// One Undo returns every file to Downloads across both folders, and removes
// the folder the move made while it is still empty.
func TestChosenFolderUndoPutsEveryFileBack(t *testing.T) {
	requireMacMove(t)
	f, _, docs := chosenFixture(t)
	answer := movedIntoDocuments(t, f)
	if lines := f.lines(t); len(lines) != 1 || lines[0].Blocked != "" || lines[0].Text != "Moved 3 items to Documents" {
		t.Fatalf("line: %+v", lines)
	}
	// Undo waits for whichever link's lock another move holds.
	for _, held := range []string{"documents", "project"} {
		unlock := lockLinkedMoveKey(f.id, held)
		done := make(chan struct{})
		go func() {
			defer close(done)
			undo(t, f, "not-this-move")
		}()
		select {
		case <-done:
			unlock()
			t.Fatalf("Undo ran while the %s link's lock was held", held)
		case <-time.After(60 * time.Millisecond):
		}
		unlock()
		<-done
	}
	out, back := undo(t, f, answer.MoveID)
	if out.Code != http.StatusOK || back.Back != 3 || back.NotBack != 0 {
		t.Fatalf("undo: %d %+v", out.Code, back)
	}
	for _, name := range []string{"Song.rpp", "Notes.txt", "Song.als"} {
		if !exists(t, filepath.Join(f.root, name)) {
			t.Fatalf("%s is not back", name)
		}
	}
	if exists(t, filepath.Join(docs, "Brand plan")) || !exists(t, filepath.Join(docs, "Music", "Demos")) || !exists(t, filepath.Join(docs, "Contracts")) {
		t.Fatal("Undo removed the wrong folders")
	}
	if again, replay := undo(t, f, answer.MoveID); again.Code != http.StatusOK || !replay.Replayed || len(f.lines(t)) != 0 {
		t.Fatalf("a second Undo: %d %+v", again.Code, replay)
	}
}

// A folder the move made keeps whatever was put in it since, and stays.
func TestChosenFolderUndoKeepsAMadeFolderThatIsNoLongerEmpty(t *testing.T) {
	requireMacMove(t)
	f, _, docs := chosenFixture(t)
	answer := movedIntoDocuments(t, f)
	if err := os.WriteFile(filepath.Join(docs, "Brand plan", "Later.txt"), []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, back := undo(t, f, answer.MoveID)
	if back.Back != 3 || !exists(t, filepath.Join(docs, "Brand plan", "Later.txt")) || !strings.Contains(back.Message, "The new folder “Brand plan” stays because something else is in it now.") {
		t.Fatalf("undo: %+v", back)
	}
}

// After the chosen folder is unlinked, its move is not offered for Undo and
// says why; Undo refuses without claiming the record, and relinking the same
// folder (a new link) does not bring it back: the record never reaches a
// folder through what it remembers.
func TestChosenFolderUndoAfterUnlinkIsNotOffered(t *testing.T) {
	requireMacMove(t)
	f, _, docs := chosenFixture(t)
	answer := movedIntoDocuments(t, f)
	f.unlink(t, "documents")
	const why = "Documents is no longer linked, so this move can’t be undone here."
	if lines := f.lines(t); len(lines) != 1 || lines[0].Blocked != why {
		t.Fatalf("line after unlink: %+v", lines)
	}
	out, _ := undo(t, f, answer.MoveID)
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), why) || strings.Contains(out.Body.String(), docs) {
		t.Fatalf("undo after unlink: %d %s", out.Code, out.Body.String())
	}
	ref, _ := f.h.linkedFileSource(f.id, "project")
	if record, ok, _ := f.h.linkedMoves.Get(ref); !ok || record.UndoClaimedAt != nil {
		t.Fatalf("a refused Undo claimed the record: %+v", record)
	}
	f.link(t, "documents-again", "Documents", docs)
	if lines := f.lines(t); len(lines) != 1 || lines[0].Blocked != why {
		t.Fatalf("relinking brought the Undo back: %+v", lines)
	}
	if out, _ := undo(t, f, answer.MoveID); out.Code != http.StatusConflict {
		t.Fatalf("undo after relinking: %d", out.Code)
	}
	if !exists(t, filepath.Join(docs, "Music", "Demos", "Song.rpp")) || exists(t, filepath.Join(f.root, "Song.rpp")) {
		t.Fatal("a refused Undo moved something")
	}
}

// Unlinking the chosen folder (or Downloads) while a proposal for it is open
// ends the proposal in both views; unlinking another folder does not.
func TestUnlinkingEndsAnOpenProposalForThatFolder(t *testing.T) {
	f, _, _ := chosenFixture(t)
	view := proposedIn(t, f)
	other := t.TempDir()
	f.link(t, "other", "Other", other)
	unlinkByHand := func(id string) {
		t.Helper()
		req := httptest.NewRequest("DELETE", "http://localhost/directories", nil)
		req.SetPathValue("workspaceID", f.id)
		req.SetPathValue("dirId", id)
		out := httptest.NewRecorder()
		f.h.DeleteDirectory(out, req)
		if out.Code != http.StatusOK {
			t.Fatalf("unlink %s: %d %s", id, out.Code, out.Body.String())
		}
	}
	unlinkByHand("other")
	if _, still := proposalCall(t, f, f.h.GetFolderProposal, view.ID, nil); still.State != proposalReady {
		t.Fatalf("another folder's unlink ended the proposal: %+v", still)
	}
	unlinkByHand("documents")
	_, ended := proposalCall(t, f, f.h.GetFolderProposal, view.ID, nil)
	if ended.State != proposalCancelled || ended.Notice != "Documents is no longer linked. Nothing was moved." {
		t.Fatalf("ended: %+v", ended)
	}
	if out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a", "revision": ended.Revision, "items": []moveItem{}}); out.Code != http.StatusConflict {
		t.Fatalf("Move after unlink: %d", out.Code)
	}
}

// A record stored before moves could reach a second link has no "into": it
// reads as a move inside one link, with its Undo line, as before.
func TestUndoRecordsStoredBeforeIntoStillRead(t *testing.T) {
	var record LinkedMoveRecord
	legacy := `{"id":"m-1","request_id":"r","workspace_id":"ws","link_id":"l","link_path":"/x","link_created":1,"root_identity":"1:2","destination":"Albums","destination_label":"Albums","created_at":"2026-12-01T00:00:00Z","items":[{"name":"a.txt","from":"a.txt","to":"Albums/a.txt","witness":"1:3"}],"answer":{"moved":1,"total":1,"destination_label":"Albums","message":"","outcomes":[]}}`
	if err := json.Unmarshal([]byte(legacy), &record); err != nil {
		t.Fatal(err)
	}
	if record.Into != nil || record.Line() == nil || record.Line().Text != "Moved 1 item to Albums" {
		t.Fatalf("legacy record: %+v", record)
	}
	again, _ := json.Marshal(record)
	if strings.Contains(string(again), `"into"`) {
		t.Fatalf("a one-link record grew an into: %s", again)
	}
}
