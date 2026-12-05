package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// home-songs-folders 2.0: a move the server names, several folders bound for
// several folders, as one move with one record and one Undo.

func plannedRequest(remote, origin string) *http.Request {
	req := httptest.NewRequest("POST", "http://localhost/folders/match", strings.NewReader("{}"))
	req.RemoteAddr = remote
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	return req
}

// songFolder makes a project folder in the linked folder and returns its
// identity, as the Home's scan records it.
func songFolder(t *testing.T, f *linkedOpenFixture, rel string) string {
	t.Helper()
	dir := filepath.Join(f.root, filepath.FromSlash(rel))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filepath.Base(rel)+".rpp"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	return witnessOf(t, dir)
}

func witnessOf(t *testing.T, path string) string {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	return directoryid.Witness(info)
}

func plannedItem(from, identity, into string) LinkedFolderMoveItem {
	return LinkedFolderMoveItem{From: from, Identity: identity, Into: into, Home: json.RawMessage(fmt.Sprintf(`{"into":%q}`, into))}
}

func (f *linkedOpenFixture) movePlanned(t *testing.T, request string, move LinkedFolderMove, draws *int) (LinkedMoveAnswer, error) {
	t.Helper()
	answer, err := f.h.MoveLinkedFolders(plannedRequest("127.0.0.1:1234", "http://localhost"), f.id, "project", witnessOf(t, f.root), request,
		func() (LinkedFolderMove, error) {
			if draws != nil {
				*draws++
			}
			return move, nil
		})
	data, _ := json.Marshal(answer)
	if strings.Contains(string(data), f.root) {
		t.Fatal("leaked the linked folder's path")
	}
	return answer, err
}

func outcomesOf(answer LinkedMoveAnswer) string {
	var parts []string
	for _, outcome := range answer.Outcomes {
		part := outcome.Name + "=" + outcome.Result
		if outcome.Result != "moved" {
			part += " (" + outcome.Message + ")"
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, ", ")
}

func TestPlannedMove_SeveralFoldersOneMoveOneUndo(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	songs := &fakeMoveSongs{}
	f.h.linkedMoveSongs = songs
	a, b, older := songFolder(t, f, "Song A"), songFolder(t, f, "Song B"), songFolder(t, f, "Song B v1")
	if err := os.Mkdir(filepath.Join(f.root, "2025"), 0o700); err != nil {
		t.Fatal(err)
	}
	move := LinkedFolderMove{Label: "2025, 2024 and Older versions", Items: []LinkedFolderMoveItem{
		plannedItem("Song B", b, "2025"), plannedItem("Song A", a, "2024"), plannedItem("Song B v1", older, "Older versions")}}
	draws := 0
	answer, err := f.movePlanned(t, "folders-1", move, &draws)
	if err != nil || answer.Moved != 3 || answer.Total != 3 {
		t.Fatalf("move: %v %+v", err, answer)
	}
	for _, at := range []string{"2025/Song B", "2024/Song A", "Older versions/Song B v1"} {
		if !exists(t, filepath.Join(f.root, filepath.FromSlash(at))) {
			t.Fatalf("%s is not there", at)
		}
	}
	if answer.Message != "Moved 3 items to 2025, 2024 and Older versions." || answer.Undo == nil ||
		answer.Undo.Text != "Moved 3 items to 2025, 2024 and Older versions" {
		t.Fatalf("answer: %q %+v", answer.Message, answer.Undo)
	}
	// The Home followed each folder, with its note.
	if len(songs.follows) != 3 || string(songs.follows[1].Home) != `{"into":"2024"}` || songs.follows[1].To != "2024/Song A" || songs.follows[1].Undo {
		t.Fatalf("follows: %+v", songs.follows)
	}
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	record, ok, _ := f.h.linkedMoves.Get(ref)
	if !ok || len(record.Items) != 3 || len(record.CreatedFolders) != 2 || record.CreatedFolders[0].To != "2024" || record.CreatedFolders[1].To != "Older versions" {
		t.Fatalf("record: %+v", record)
	}
	// A second press, a second tab or a retry: the first answer, no new draw.
	again, err := f.movePlanned(t, "folders-1", move, &draws)
	if err != nil || again.MoveID != answer.MoveID || draws != 1 {
		t.Fatalf("retry: %v %+v (draws %d)", err, again, draws)
	}
	// Files offers the same Undo: it puts every folder back and removes the
	// folders the move made, and the Home is told on the way back.
	songs.follows = nil
	back, result := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": record.ID})
	if back.Code != http.StatusOK || result["back"] != float64(3) {
		t.Fatalf("undo: %d %s", back.Code, back.Body.String())
	}
	for _, at := range []string{"Song A", "Song B", "Song B v1", "2025"} {
		if !exists(t, filepath.Join(f.root, at)) {
			t.Fatalf("%s is not back", at)
		}
	}
	if exists(t, filepath.Join(f.root, "2024")) || exists(t, filepath.Join(f.root, "Older versions")) {
		t.Fatal("Undo left a folder the move made")
	}
	if len(songs.follows) != 3 || !songs.follows[0].Undo || string(songs.follows[0].Home) != `{"into":"Older versions"}` {
		t.Fatalf("Undo follows: %+v", songs.follows)
	}
	// After an Undo the same press is answered with no Undo, and moves nothing.
	replay, err := f.movePlanned(t, "folders-1", move, &draws)
	if err != nil || replay.Undo != nil || !exists(t, filepath.Join(f.root, "Song A")) {
		t.Fatalf("press after Undo: %v %+v", err, replay)
	}
}

func TestPlannedMove_AFolderThatChangedStaysAndIsNamedWhileTheOthersMove(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	a, b := songFolder(t, f, "Song A"), songFolder(t, f, "Song B")
	c := songFolder(t, f, "Song C")
	// Song A was replaced in Finder since the picture; Song C is now a file.
	if err := os.RemoveAll(filepath.Join(f.root, "Song A")); err != nil {
		t.Fatal(err)
	}
	songFolder(t, f, "Song A")
	if err := os.RemoveAll(filepath.Join(f.root, "Song C")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Song C"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Song B's name is already taken in its year folder.
	if err := os.MkdirAll(filepath.Join(f.root, "2025", "Song B"), 0o700); err != nil {
		t.Fatal(err)
	}
	d := songFolder(t, f, "Song D")
	answer, err := f.movePlanned(t, "folders-2", LinkedFolderMove{Label: "2025 and 2024", Items: []LinkedFolderMoveItem{
		plannedItem("Song A", a, "2024"), plannedItem("Song B", b, "2025"), plannedItem("Song C", c, "2024"),
		plannedItem("Song D", d, "2024")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := "Song A=stayed (It was renamed, moved or replaced since the picture was drawn.), " +
		"Song C=stayed (It was renamed, moved or replaced since the picture was drawn.), " +
		"Song B=stayed (An item with that name is already there. Nothing was replaced.), Song D=moved"
	if got := outcomesOf(answer); got != want || answer.Moved != 1 || answer.Total != 4 {
		t.Fatalf("outcomes = %s\nwant       %s", got, want)
	}
	if !strings.HasPrefix(answer.Message, "Moved 1 of 4 items to 2025 and 2024.") || !strings.Contains(answer.Message, "“Song B” stayed where it is") {
		t.Fatalf("message = %q", answer.Message)
	}
	if !exists(t, filepath.Join(f.root, "2024", "Song D")) || !exists(t, filepath.Join(f.root, "Song A")) || !exists(t, filepath.Join(f.root, "Song B")) {
		t.Fatal("the wrong folders moved")
	}
}

func TestPlannedMove_AFolderNothingWentIntoIsNotLeftBehind(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	a := songFolder(t, f, "Song A")
	if err := os.MkdirAll(filepath.Join(f.root, "Song A Again"), 0o700); err != nil {
		t.Fatal(err)
	}
	// The only folder bound for 2024 cannot go (its name is taken there once
	// the folder exists, so it fails at the rename): no 2024 is left behind.
	if err := os.Rename(filepath.Join(f.root, "Song A"), filepath.Join(f.root, "Song A Moved")); err != nil {
		t.Fatal(err)
	}
	answer, err := f.movePlanned(t, "folders-3", LinkedFolderMove{Label: "2024", Items: []LinkedFolderMoveItem{
		plannedItem("Song A", a, "2024")}}, nil)
	if err != nil || answer.Moved != 0 || answer.Undo != nil || answer.Message == "" {
		t.Fatalf("answer: %v %+v", err, answer)
	}
	if exists(t, filepath.Join(f.root, "2024")) {
		t.Fatal("a folder nothing moved into was left behind")
	}
	ref, _ := f.h.linkedFileSource(f.id, "project")
	if _, ok, _ := f.h.linkedMoves.Get(ref); ok {
		t.Fatal("a move that moved nothing replaced the Undo")
	}
}

func TestPlannedMove_SomethingWithTheFolderNameInTheWayKeepsItsFoldersWhereTheyAre(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	a, b := songFolder(t, f, "Song A"), songFolder(t, f, "Song B")
	if err := os.WriteFile(filepath.Join(f.root, "2024"), []byte("a file"), 0o600); err != nil {
		t.Fatal(err)
	}
	answer, err := f.movePlanned(t, "folders-4", LinkedFolderMove{Label: "2024 and 2025", Items: []LinkedFolderMoveItem{
		plannedItem("Song A", a, "2024"), plannedItem("Song B", b, "2025")}}, nil)
	if err != nil || answer.Moved != 1 || !strings.Contains(outcomesOf(answer), "Song A=stayed (Something else named “2024” is in the way") {
		t.Fatalf("answer: %v %s", err, outcomesOf(answer))
	}
}

func TestPlannedMove_AFolderAnotherWorkspaceLinksStaysWhileTheOthersMove(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	songID, ref := songFixture(t, f)
	f.h.linkedMoveSongs = &fakeMoveSongs{}
	a := songFolder(t, f, "Song A")
	answer, err := f.movePlanned(t, "folders-5", LinkedFolderMove{Label: "2024", Items: []LinkedFolderMoveItem{
		plannedItem("Night Drive", witnessOf(t, ref.Path), "2024"), plannedItem("Song A", a, "2024")}}, nil)
	if err != nil || answer.Moved != 1 || !exists(t, ref.Path) || !exists(t, filepath.Join(f.root, "2024", "Song A")) {
		t.Fatalf("answer: %v %s", err, outcomesOf(answer))
	}
	if !strings.Contains(outcomesOf(answer), "Night Drive=stayed (This folder is protected or in use by a workspace.)") {
		t.Fatalf("outcomes: %s", outcomesOf(answer))
	}
	if song, _ := f.store.Get(songID); song == nil {
		t.Fatal("the song workspace is gone")
	}
}

func TestPlannedMove_ADrawThatFailsOrAnotherFolderMovesNothing(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	a := songFolder(t, f, "Song A")
	changed := errors.New("the picture changed")
	_, err := f.h.MoveLinkedFolders(plannedRequest("127.0.0.1:1234", "http://localhost"), f.id, "project", witnessOf(t, f.root), "folders-6",
		func() (LinkedFolderMove, error) { return LinkedFolderMove{}, changed })
	if !errors.Is(err, changed) || !exists(t, filepath.Join(f.root, "Song A")) {
		t.Fatalf("a failed draw = %v", err)
	}
	// The linked folder replaced since the Home approved it.
	_, err = f.h.MoveLinkedFolders(plannedRequest("127.0.0.1:1234", "http://localhost"), f.id, "project", "1:2", "folders-7",
		func() (LinkedFolderMove, error) {
			return LinkedFolderMove{Label: "2024", Items: []LinkedFolderMoveItem{plannedItem("Song A", a, "2024")}}, nil
		})
	if refusal, ok := AsLinkedMoveRefusal(err); !ok || refusal.Status != http.StatusConflict || !exists(t, filepath.Join(f.root, "Song A")) {
		t.Fatalf("another linked folder = %v", err)
	}
	// Another machine, or another site's page, moves nothing.
	for _, req := range []*http.Request{plannedRequest("10.0.0.2:1234", "http://localhost"), plannedRequest("127.0.0.1:1234", "http://evil.test")} {
		_, err := f.h.MoveLinkedFolders(req, f.id, "project", witnessOf(t, f.root), "folders-8",
			func() (LinkedFolderMove, error) {
				t.Fatal("drew a move for a refused request")
				return LinkedFolderMove{}, nil
			})
		if refusal, ok := AsLinkedMoveRefusal(err); !ok || refusal.Status != http.StatusForbidden {
			t.Fatalf("refused request = %v", err)
		}
	}
	if f.h.LinkedMoveUnable(plannedRequest("10.0.0.2:1234", ""), f.id, "project") != LinkedMoveNotThisMac {
		t.Fatal("another machine may move folders")
	}
	if reason := f.h.LinkedMoveUnable(plannedRequest("127.0.0.1:1234", ""), f.id, "project"); reason != "" {
		t.Fatalf("the Mac's own page may not move folders: %s", reason)
	}
	if f.h.LinkedMoveUnable(plannedRequest("127.0.0.1:1234", ""), f.id, "missing") != LinkedMoveNotBrowsable {
		t.Fatal("a link Files cannot list may move folders")
	}
}

// 2.0 b: five hundred folders are one move, one record and one Undo.
func TestPlannedMove_FiveHundredFoldersAreOneMoveAndOneUndo(t *testing.T) {
	requireMacMove(t)
	if testing.Short() {
		t.Skip("measures five hundred renames")
	}
	f := newMoveFixture(t)
	move := LinkedFolderMove{Label: "five years"}
	for i := range maxPlannedMoveItems {
		name := fmt.Sprintf("Song %03d", i)
		move.Items = append(move.Items, plannedItem(name, songFolder(t, f, name), fmt.Sprint(2021+i%5)))
	}
	start := time.Now()
	answer, err := f.movePlanned(t, "folders-500", move, nil)
	took := time.Since(start)
	if err != nil || answer.Moved != maxPlannedMoveItems || answer.Undo == nil {
		t.Fatalf("move: %v moved %d", err, answer.Moved)
	}
	ref, _ := f.h.linkedFileSource(f.id, "project")
	record, _, _ := f.h.linkedMoves.Get(ref)
	start = time.Now()
	back, result := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": record.ID})
	if back.Code != http.StatusOK || result["back"] != float64(maxPlannedMoveItems) {
		t.Fatalf("undo: %d", back.Code)
	}
	t.Logf("500 folders: move %s, Undo %s", took, time.Since(start))
	if one := move; len(one.Items) == maxPlannedMoveItems {
		one.Items = append(one.Items, plannedItem("Extra", "", "2021"))
		if _, err := f.movePlanned(t, "folders-501", one, nil); err == nil {
			t.Fatal("a move took more folders than one move holds")
		}
	}
}
