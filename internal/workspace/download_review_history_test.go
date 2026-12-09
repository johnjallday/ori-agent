package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func (f *linkedOpenFixture) asking(t *testing.T) (map[string]bool, bool, *downloadResult) {
	t.Helper()
	out, _ := proposalCall(t, f, f.h.ListAskingDownloads, "", nil)
	var page askingPage
	decodeAnswer(t, out, &page)
	asks := map[string]bool{}
	for _, e := range page.Entries {
		asks[e.Path] = e.Asks
	}
	return asks, page.Reviewed, page.LastReview
}
func TestReviewRemembersOriginalsAcrossRenameReplacementAndUndo(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	body := f.reviewed(t)
	out, _ := f.send(t, f.h.ApplyFolderProposal, body)
	var a LinkedMoveAnswer
	decodeAnswer(t, out, &a)
	// The attempted review left one file where it was. Renaming it does not
	// revoke the answer, and a replacement with its old name is not that file.
	old := filepath.Join(f.root, "Alternate.RPP")
	if err := os.Rename(old, old+".renamed"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(old, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	f.h.linkedMoves = NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.path))
	asks, reviewed, last := f.asking(t)
	if !reviewed || last == nil || last.Moved != 3 || last.Left != 1 || last.Undo == nil || asks["Alternate.RPP.renamed"] || !asks["Alternate.RPP"] {
		t.Fatalf("renamed: %v %+v", asks, last)
	}
	out, _ = f.send(t, f.h.ApplyFolderProposal, body)
	var replay LinkedMoveAnswer
	decodeAnswer(t, out, &replay)
	if replay.MoveID != a.MoveID {
		t.Fatal("replay made a new review")
	}
	// A collision prevents one file going back, but consumes the whole review.
	if err := os.WriteFile(filepath.Join(f.root, "Song.als"), []byte("occupied"), 0600); err != nil {
		t.Fatal(err)
	}
	out, _ = f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": a.MoveID})
	var undo LinkedUndoAnswer
	decodeAnswer(t, out, &undo)
	asks, reviewed, last = f.asking(t)
	if undo.NotBack == 0 || reviewed || last != nil || !asks["Alternate.RPP.renamed"] || !asks["Song.rpp"] {
		t.Fatalf("undo: %+v %v", undo, asks)
	}
}

func TestReviewMemorySurvivesReplacementOfUndoRecordButNotUnlink(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	rows, parent := f.listAt(t)
	// All stayed: no physical move to undo, but the reviewed files stop asking.
	body := reviewedDownloads{RequestID: "first", ParentSelection: parent, Items: []reviewedDownload{{linkedMoveBodyItem: linkedMoveBodyItem{"Notes.txt", rows["Notes.txt"].MoveSelection}}}}
	out, _ := f.send(t, f.h.ApplyFolderProposal, body)
	var a LinkedMoveAnswer
	decodeAnswer(t, out, &a)
	asks, reviewed, last := f.asking(t)
	if !reviewed || asks["Notes.txt"] || last == nil || last.Left != 1 || last.Undo != nil {
		t.Fatal("lost all-stayed result")
	}
	out, _ = f.send(t, f.h.MoveLinkedItems, moveBody("manual", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection))
	decodeAnswer(t, out, &a)
	asks, reviewed, last = f.asking(t)
	if !reviewed || asks["Notes.txt"] || last != nil {
		t.Fatal("manual move replaced history")
	}
	if err := f.h.linkedMoves.Forget(f.id, "project"); err != nil {
		t.Fatal(err)
	}
	asks, reviewed, last = f.asking(t)
	if reviewed || last != nil || !asks["Notes.txt"] {
		t.Fatal("unlink retained history")
	}
}

func TestDownloadHistoryEvictsOldestAndKeepsNewestReviewOfAFile(t *testing.T) {
	var h downloadHistory
	ids := make([]string, maxReviewedFiles)
	for i := range ids {
		ids[i] = fmt.Sprint(i)
	}
	review := func(move string, stayed []string, moved ...string) LinkedMoveRecord {
		r := LinkedMoveRecord{ID: move, reviewedIDs: map[string]string{}}
		for _, id := range stayed {
			r.reviewedIDs[id] = id
			r.Answer.Outcomes = append(r.Answer.Outcomes, LinkedMoveOutcome{Path: id, Result: "stayed"})
		}
		for _, id := range moved {
			r.reviewedIDs[id] = id
			r.Answer.Outcomes = append(r.Answer.Outcomes, LinkedMoveOutcome{Path: id, Result: "moved"})
		}
		return r
	}
	h.remember(review("old", ids))
	h.remember(review("new", []string{"0", "new file"}))
	if len(h.Files) != maxReviewedFiles || h.Files[0].Identity != "2" || h.Files[len(h.Files)-2] != (reviewedFile{"0", "new"}) {
		t.Fatal("did not evict oldest file")
	}
	h.remember(review("moved", nil, "0"))
	for _, f := range h.Files {
		if f.Identity == "0" {
			t.Fatal("a moved original is not a reviewed loose file")
		}
	}
}
