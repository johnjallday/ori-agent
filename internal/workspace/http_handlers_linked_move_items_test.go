package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// home-songs-move: one confirmation is one move, the last move in a linked
// folder can be undone, a move can make its folder, and a move takes a Home's
// set-up songs along only when the Home says it can carry them.

func requireMacMove(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("requires exclusive Mac rename")
	}
}

func newMoveFixture(t *testing.T) *linkedOpenFixture {
	t.Helper()
	f := newLinkedOpenFixture(t, "downloads")
	t.Setenv("HOME", t.TempDir())
	f.h.typedFolderPaths = testLinkedPathChecker{}
	f.h.linkedMoves = NewLinkedMoveStore(t.TempDir())
	if err := os.Mkdir(filepath.Join(f.root, "Albums"), 0o700); err != nil {
		t.Fatal(err)
	}
	return f
}

// listAt lists the top of the fixture's link with its selections.
func (f *linkedOpenFixture) listAt(t *testing.T) (map[string]linkedActions, string) {
	t.Helper()
	req := httptest.NewRequest("GET", "http://localhost/entries", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	out := httptest.NewRecorder()
	f.h.ListLinkedFilePage(out, req)
	if out.Code != http.StatusOK {
		t.Fatalf("list: %d %s", out.Code, out.Body.String())
	}
	var body struct {
		Entries []struct {
			RelativePath string `json:"path"`
			linkedActions
		} `json:"entries"`
		DestinationSelection string `json:"destination_selection"`
	}
	if err := json.Unmarshal(out.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	rows := map[string]linkedActions{}
	for _, entry := range body.Entries {
		rows[entry.RelativePath] = entry.linkedActions
	}
	return rows, body.DestinationSelection
}

func (f *linkedOpenFixture) send(t *testing.T, handler http.HandlerFunc, body any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	data, _ := json.Marshal(body)
	req := httptest.NewRequest("POST", "http://localhost/move", strings.NewReader(string(data)))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://localhost")
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	out := httptest.NewRecorder()
	handler(out, req)
	if strings.Contains(out.Body.String(), f.root) {
		t.Fatal("leaked the linked folder's path")
	}
	var answer map[string]any
	_ = json.Unmarshal(out.Body.Bytes(), &answer)
	return out, answer
}

type moveItem struct {
	Path      string `json:"path"`
	Selection string `json:"selection"`
}

func moveBody(request string, items []moveItem, destination, token string) map[string]any {
	return map[string]any{"request_id": request, "items": items, "destination": destination, "destination_selection": token}
}

func lineJSON(t *testing.T, line *LinkedMoveLine) []byte {
	t.Helper()
	data, err := json.Marshal(line)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func exists(t *testing.T, path string) bool {
	t.Helper()
	_, err := os.Lstat(path)
	return err == nil
}

func TestLinkedMoveItems_OneMoveOneUndoPutsEveryItemBackOnce(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}}
	out, answer := f.send(t, f.h.MoveLinkedItems, moveBody("req-1", items, "Albums", rows["Albums"].DestinationSelection))
	if out.Code != http.StatusOK || answer["moved"] != float64(2) {
		t.Fatalf("move: %d %s", out.Code, out.Body.String())
	}
	if answer["message"] != "Moved 2 items to Albums." || !exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) || exists(t, filepath.Join(f.root, "Song.rpp")) {
		t.Fatalf("not moved: %v", answer)
	}
	undo, _ := answer["undo"].(map[string]any)
	if undo == nil || undo["text"] != "Moved 2 items to Albums" || undo["move_id"] == "" {
		t.Fatalf("no Undo line: %v", answer)
	}
	// A retry after a lost answer replays the first one and moves nothing.
	again, replay := f.send(t, f.h.MoveLinkedItems, moveBody("req-1", items, "Albums", rows["Albums"].DestinationSelection))
	if again.Code != http.StatusOK || replay["move_id"] != answer["move_id"] {
		t.Fatalf("retry was not a replay: %d %s", again.Code, again.Body.String())
	}
	// The line is still there after a reload: it is read with the layout.
	record, ok, err := f.h.linkedMoves.Get(DirectoryReference{ID: "project", WorkspaceID: f.id, Path: f.root})
	if err != nil || ok {
		t.Fatalf("a record matched a link that is not the stored one: %v %v", ok, err)
	}
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	if record, ok, _ = f.h.linkedMoves.Get(ref); !ok || len(record.Items) != 2 || strings.Contains(string(lineJSON(t, record.Line())), "witness") {
		t.Fatalf("record: %+v", record)
	}
	back, result := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": record.ID})
	if back.Code != http.StatusOK || result["back"] != float64(2) || !exists(t, filepath.Join(f.root, "Song.rpp")) || !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatalf("undo: %d %s", back.Code, back.Body.String())
	}
	second, replayed := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": record.ID})
	if second.Code != http.StatusOK || replayed["replayed"] != true || replayed["back"] != float64(2) {
		t.Fatalf("second press: %d %s", second.Code, second.Body.String())
	}
	if !exists(t, filepath.Join(f.root, "Song.rpp")) || exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) {
		t.Fatal("a second press moved something")
	}
	if record, _, _ := f.h.linkedMoves.Get(ref); record.Line() != nil {
		t.Fatal("an undone move still offers Undo")
	}
}

func TestLinkedMoveItems_UndoLeavesTakenAndReplacedItemsWhereTheyAre(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}}
	out, answer := f.send(t, f.h.MoveLinkedItems, moveBody("req-2", items, "Albums", rows["Albums"].DestinationSelection))
	if out.Code != http.StatusOK || answer["moved"] != float64(3) {
		t.Fatalf("move: %d %s", out.Code, out.Body.String())
	}
	// Its old place is taken.
	if err := os.WriteFile(filepath.Join(f.root, "Song.rpp"), []byte("a new file"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Replaced since: same name, another file.
	if err := os.Remove(filepath.Join(f.root, "Albums", "Song.als")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Albums", "Song.als"), []byte("replacement"), 0o600); err != nil {
		t.Fatal(err)
	}
	undo := answer["undo"].(map[string]any)
	back, result := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": undo["move_id"].(string)})
	if back.Code != http.StatusOK || result["back"] != float64(1) || result["not_back"] != float64(2) {
		t.Fatalf("undo: %d %s", back.Code, back.Body.String())
	}
	message := result["message"].(string)
	if !strings.Contains(message, "“Song.rpp” stayed where it is: Its old place is taken.") ||
		!strings.Contains(message, "“Song.als” stayed where it is: It was replaced since.") {
		t.Fatalf("message did not name the items: %s", message)
	}
	if !exists(t, filepath.Join(f.root, "Notes.txt")) || !exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) {
		t.Fatal("the free item did not go back, or the taken one was moved")
	}
	if body, _ := os.ReadFile(filepath.Join(f.root, "Song.rpp")); string(body) != "a new file" {
		t.Fatal("Undo overwrote a file")
	}
}

func TestLinkedMoveItems_NewFolderIsMadeByTheMoveAndRemovedByUndo(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, rootToken := f.listAt(t)
	body := moveBody("req-3", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Alternate.RPP", rows["Alternate.RPP"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection)
	// A name that differs only by letter case from one already there.
	if err := os.Mkdir(filepath.Join(f.root, "Albums", "older versions"), 0o700); err != nil {
		t.Fatal(err)
	}
	body["new_folder"] = "Older Versions"
	if out, _ := f.send(t, f.h.MoveLinkedItems, body); out.Code != http.StatusConflict {
		t.Fatalf("case-insensitive name taken: %d %s", out.Code, out.Body.String())
	}
	for _, bad := range []string{"", "  ", "a/b", ".hidden"} {
		body["new_folder"] = bad
		if out, _ := f.send(t, f.h.MoveLinkedItems, body); out.Code != http.StatusBadRequest {
			t.Fatalf("name %q accepted: %d", bad, out.Code)
		}
	}
	if err := os.Remove(filepath.Join(f.root, "Albums", "older versions")); err != nil {
		t.Fatal(err)
	}
	body["new_folder"] = "Older versions"
	out, answer := f.send(t, f.h.MoveLinkedItems, body)
	made := filepath.Join(f.root, "Albums", "Older versions")
	if out.Code != http.StatusOK || answer["moved"] != float64(2) || !exists(t, filepath.Join(made, "Song.rpp")) || answer["destination_label"] != "Older versions" {
		t.Fatalf("move into new folder: %d %s", out.Code, out.Body.String())
	}
	undo := answer["undo"].(map[string]any)
	if back, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": undo["move_id"].(string)}); back.Code != http.StatusOK {
		t.Fatalf("undo: %d", back.Code)
	}
	if exists(t, made) || !exists(t, filepath.Join(f.root, "Song.rpp")) {
		t.Fatal("Undo left the new folder or did not put the items back")
	}
	// A refused move makes no folder.
	stale := moveBody("req-4", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}, "", rootToken)
	stale["new_folder"] = "Kept"
	if err := os.WriteFile(filepath.Join(f.root, "Notes.txt"), []byte("changed since it was listed"), 0o600); err != nil {
		t.Fatal(err)
	}
	if out, _ := f.send(t, f.h.MoveLinkedItems, stale); out.Code != http.StatusConflict || exists(t, filepath.Join(f.root, "Kept")) {
		t.Fatalf("a refused move left its folder: %d", out.Code)
	}
	// A move in which nothing moved, after every check passed, leaves no folder
	// behind either: the item changes between the checks and the rename.
	fresh, freshRoot := f.listAt(t)
	stale = moveBody("req-5", []moveItem{{"Notes.txt", fresh["Notes.txt"].MoveSelection}}, "", freshRoot)
	stale["new_folder"] = "Kept"
	data, _ := json.Marshal(stale)
	req := httptest.NewRequest("POST", "http://localhost/move", strings.NewReader(string(data)))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://localhost")
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	plan, _, err := f.h.prepareLinkedMove(httptest.NewRecorder(), req, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Notes.txt"), []byte("changed again"), 0o600); err != nil {
		t.Fatal(err)
	}
	nothing, err := f.h.runLinkedMove(plan, "req-5")
	if err != nil || nothing.Moved != 0 || exists(t, filepath.Join(f.root, "Kept")) || nothing.Undo != nil {
		t.Fatalf("a move that moved nothing left its folder: %+v %v", nothing, err)
	}
}

func TestLinkedMoveItems_UndoKeepsANewFolderSomethingElseWasPutIn(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, _ := f.listAt(t)
	body := moveBody("req-5", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection)
	body["new_folder"] = "Older versions"
	_, answer := f.send(t, f.h.MoveLinkedItems, body)
	made := filepath.Join(f.root, "Albums", "Older versions")
	if err := os.WriteFile(filepath.Join(made, "mine.txt"), []byte("put here since"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, result := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": answer["undo"].(map[string]any)["move_id"].(string)})
	if result["back"] != float64(1) || !exists(t, filepath.Join(made, "mine.txt")) ||
		!strings.Contains(result["message"].(string), "The new folder “Older versions” stays because something else is in it now.") {
		t.Fatalf("undo: %v", result)
	}
}

func TestLinkedMoveItems_UnlinkDropsTheUndo(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, _ := f.listAt(t)
	_, answer := f.send(t, f.h.MoveLinkedItems, moveBody("req-6", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection))
	if answer["undo"] == nil {
		t.Fatal("no Undo")
	}
	req := httptest.NewRequest("DELETE", "http://localhost/directories/project", nil)
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	out := httptest.NewRecorder()
	f.h.DeleteDirectory(out, req)
	if out.Code != http.StatusOK {
		t.Fatalf("unlink: %d %s", out.Code, out.Body.String())
	}
	doc, err := f.h.linkedMoves.load()
	if err != nil || len(doc.Records) != 0 {
		t.Fatalf("unlinking kept the folder's last move: %+v %v", doc.Records, err)
	}
}

func TestLinkedMoveItems_RefusesRemoteAndCrossOriginRequests(t *testing.T) {
	f := newMoveFixture(t)
	for _, change := range []func(*http.Request){
		func(r *http.Request) { r.RemoteAddr = "192.0.2.1:1234" },
		func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") },
	} {
		for _, handler := range []http.HandlerFunc{f.h.MoveLinkedItems, f.h.ReviewLinkedMove, f.h.UndoLinkedMove} {
			out := f.request(t, handler, map[string]string{"move_id": "x"}, change)
			if out.Code != http.StatusForbidden {
				t.Fatalf("accepted a request from elsewhere: %d", out.Code)
			}
		}
	}
}

// fakeMoveSongs stands in for a Home's song list.
type fakeMoveSongs struct {
	carry    map[string]LinkedMoveCarry
	songs    []LinkedMoveSong
	refusal  string
	err      error
	follows  []LinkedMoveItem
	onFollow func()
}

// ReviewLinkedMove reports the stamp that holds now, as the Home does: the
// song's link as it is at review time.
func (f *fakeMoveSongs) ReviewLinkedMove(req LinkedMoveRequest) LinkedMoveReview {
	carried := map[string]LinkedMoveCarry{}
	for id, carry := range f.carry {
		for _, ref := range req.Occupants[id] {
			if ref.ID == carry.RefID {
				carry.Stamp = ref.AttachedFileStamp
			}
		}
		carried[id] = carry
	}
	return LinkedMoveReview{Carried: carried, Songs: f.songs, Refusal: f.refusal, Home: "Ori Music Demo"}
}

func (f *fakeMoveSongs) FollowLinkedMove(req LinkedMoveRequest, item LinkedMoveItem) LinkedMoveFollowed {
	f.follows = append(f.follows, item)
	if f.onFollow != nil {
		f.onFollow()
	}
	if f.err != nil {
		return LinkedMoveFollowed{Err: f.err}
	}
	// A Home that was handed a note keeps it for the Undo (home-songs-folders).
	return LinkedMoveFollowed{Followed: 1, Home: item.Home}
}

// songFixture links a song folder from a second workspace, with its Open stamp.
func songFixture(t *testing.T, f *linkedOpenFixture) (string, DirectoryReference) {
	t.Helper()
	folder := filepath.Join(f.root, "Night Drive")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "Night Drive.rpp"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	song := newTestWorkspace("song", "Night Drive")
	if err := f.store.Save(song); err != nil {
		t.Fatal(err)
	}
	ref := DirectoryReference{ID: "song-ref", Name: "Night Drive", Path: folder, WorkspaceID: "song"}
	dirID, fileID, ok := AttachedFileWitnesses(folder, "Night Drive.rpp")
	if !ok {
		t.Fatal("no witnesses")
	}
	ref.AttachedFileStamp = AttachedFileStamp(ref, "Night Drive.rpp", dirID, fileID)
	if err := f.store.Update("song", func(ws *Workspace) error { return ws.AddDirectoryReference(ref) }); err != nil {
		t.Fatal(err)
	}
	return "song", ref
}

func TestLinkedMoveItems_AFolderAnotherWorkspaceLinksIsRefusedUnlessTheHomeCarriesIt(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	songID, ref := songFixture(t, f)
	rows, _ := f.listAt(t)
	body := moveBody("req-7", []moveItem{{"Night Drive", rows["Night Drive"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection)
	// No Home: refused, as before.
	if out, _ := f.send(t, f.h.MoveLinkedItems, body); out.Code != http.StatusForbidden || !exists(t, ref.Path) {
		t.Fatalf("moved another workspace's linked folder: %d", out.Code)
	}
	// A Home that does not claim it: refused.
	songs := &fakeMoveSongs{}
	f.h.linkedMoveSongs = songs
	if out, _ := f.send(t, f.h.MoveLinkedItems, body); out.Code != http.StatusForbidden || !exists(t, ref.Path) {
		t.Fatalf("moved an unclaimed linked folder: %d", out.Code)
	}
	// A Home that claims it but cannot record the move: refused with its words.
	songs.carry = map[string]LinkedMoveCarry{songID: {Song: "Night Drive", RefID: ref.ID, File: "Night Drive.rpp", Stamp: ref.AttachedFileStamp}}
	songs.refusal = "“Night Drive” is set up, and Ori Music Demo cannot record moves right now, so its folder cannot move. Nothing was moved."
	if out, answer := f.send(t, f.h.MoveLinkedItems, body); out.Code != http.StatusForbidden || answer["message"] != songs.refusal {
		t.Fatalf("read-only Home: %d %v", out.Code, answer)
	}
	review, words := f.send(t, f.h.ReviewLinkedMove, body)
	if review.Code != http.StatusOK || words["refusal"] != songs.refusal {
		t.Fatalf("review did not carry the refusal: %d %v", review.Code, words)
	}
	// A Home that carries it: the song's link, access and stamp follow.
	songs.refusal = ""
	songs.songs = []LinkedMoveSong{{Item: 0, Name: "Night Drive", SetUp: true}}
	out, answer := f.send(t, f.h.MoveLinkedItems, body)
	if out.Code != http.StatusOK || answer["moved"] != float64(1) || len(songs.follows) != 1 || songs.follows[0].To != "Albums/Night Drive" {
		t.Fatalf("carried move: %d %s %+v", out.Code, out.Body.String(), songs.follows)
	}
	song, err := f.store.Get(songID)
	if err != nil {
		t.Fatal(err)
	}
	moved, err := song.GetDirectoryReference(ref.ID)
	// The link is saved in the resolved spelling of its new place, as roots are.
	if err != nil || moved.Path != canonicalWorkspaceRoot(filepath.Join(f.root, "Albums", "Night Drive")) {
		t.Fatalf("link did not follow: %+v %v", moved, err)
	}
	if moved.AttachedFileStamp == ref.AttachedFileStamp || CurrentAttachedFileStamp(*moved, "Night Drive.rpp") != moved.AttachedFileStamp {
		t.Fatal("the Open stamp was not carried to the new path")
	}
	// Undo carries it back the same way.
	back, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": answer["undo"].(map[string]any)["move_id"].(string)})
	if back.Code != http.StatusOK || !exists(t, ref.Path) {
		t.Fatalf("undo: %d %s", back.Code, back.Body.String())
	}
	song, _ = f.store.Get(songID)
	restored, _ := song.GetDirectoryReference(ref.ID)
	if restored.Path != canonicalWorkspaceRoot(ref.Path) || CurrentAttachedFileStamp(*restored, "Night Drive.rpp") != restored.AttachedFileStamp {
		t.Fatalf("link did not follow back: %+v", restored)
	}
}

func TestLinkedMoveItems_ASongTheHomeCannotRecordGoesBack(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	songID, ref := songFixture(t, f)
	songs := &fakeMoveSongs{err: errors.New("the Home could not be written"),
		carry: map[string]LinkedMoveCarry{songID: {Song: "Night Drive", RefID: ref.ID, File: "Night Drive.rpp", Stamp: ref.AttachedFileStamp}},
		songs: []LinkedMoveSong{{Item: 0, Name: "Night Drive", SetUp: true}}}
	f.h.linkedMoveSongs = songs
	rows, _ := f.listAt(t)
	out, answer := f.send(t, f.h.MoveLinkedItems, moveBody("req-8", []moveItem{{"Night Drive", rows["Night Drive"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection))
	if out.Code != http.StatusOK || answer["moved"] != float64(0) || !exists(t, ref.Path) || exists(t, filepath.Join(f.root, "Albums", "Night Drive")) {
		t.Fatalf("an unrecorded move stayed: %d %s", out.Code, out.Body.String())
	}
	if !strings.Contains(answer["message"].(string), "Ori could not record the move in Ori Music Demo, so it was put back.") {
		t.Fatalf("owner not told: %v", answer["message"])
	}
	song, _ := f.store.Get(songID)
	if live, _ := song.GetDirectoryReference(ref.ID); live.Path != ref.Path || live.AttachedFileStamp != ref.AttachedFileStamp {
		t.Fatalf("the song's link was left at the new place: %+v", live)
	}
	if answer["undo"] != nil {
		t.Fatal("a move that moved nothing offered Undo")
	}
}

// When the Home cannot record a move and the folder's old name was taken in
// the meantime, the folder stays where it went: it is recorded as moved, so
// Undo can reach it, its song's link matches the disk, and the words say what
// did not follow. Nothing is put over the new entry.
func TestLinkedMoveItems_AFolderThatCannotGoBackIsRecordedAsMoved(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	songID, ref := songFixture(t, f)
	songs := &fakeMoveSongs{err: errors.New("the Home could not be written"),
		carry: map[string]LinkedMoveCarry{songID: {Song: "Night Drive", RefID: ref.ID, File: "Night Drive.rpp"}},
		songs: []LinkedMoveSong{{Item: 0, Name: "Night Drive", SetUp: true}},
		onFollow: func() {
			if err := os.Mkdir(ref.Path, 0o700); err != nil {
				t.Fatal(err)
			}
		}}
	f.h.linkedMoveSongs = songs
	rows, _ := f.listAt(t)
	out, answer := f.send(t, f.h.MoveLinkedItems, moveBody("req-9", []moveItem{{"Night Drive", rows["Night Drive"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection))
	if out.Code != http.StatusOK || answer["moved"] != float64(1) || answer["undo"] == nil {
		t.Fatalf("an item that stayed moved was not recorded: %d %s", out.Code, out.Body.String())
	}
	if !strings.Contains(answer["message"].(string), "“Night Drive”: It moved, but Ori could not record it in Ori Music Demo or put it back.") {
		t.Fatalf("the words did not say what did not follow: %v", answer["message"])
	}
	if !exists(t, filepath.Join(f.root, "Albums", "Night Drive", "Night Drive.rpp")) {
		t.Fatal("the folder was moved back over the entry that took its name")
	}
	song, _ := f.store.Get(songID)
	if live, _ := song.GetDirectoryReference(ref.ID); live.Path != canonicalWorkspaceRoot(filepath.Join(f.root, "Albums", "Night Drive")) {
		t.Fatalf("the song's link does not match the disk: %+v", live)
	}
}

// A retry answers from the finished record only: one whose move stopped before
// its answer was saved is refused, and a replay after Undo offers no Undo.
func TestLinkedMoveItems_ARetryAnswersOnlyFromAFinishedMove(t *testing.T) {
	requireMacMove(t)
	f := newMoveFixture(t)
	rows, _ := f.listAt(t)
	body := moveBody("req-10", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection)
	_, answer := f.send(t, f.h.MoveLinkedItems, body)
	moveID := answer["undo"].(map[string]any)["move_id"].(string)
	if out, _ := f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": moveID}); out.Code != http.StatusOK {
		t.Fatalf("undo: %d", out.Code)
	}
	again, replay := f.send(t, f.h.MoveLinkedItems, body)
	if again.Code != http.StatusOK || replay["move_id"] != moveID || replay["undo"] != nil {
		t.Fatalf("a replay after Undo offered Undo again: %d %s", again.Code, again.Body.String())
	}
	if !exists(t, filepath.Join(f.root, "Song.rpp")) {
		t.Fatal("a replay moved something")
	}
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.linkedMoves.Update(ref, func(record LinkedMoveRecord, _ bool) (LinkedMoveRecord, bool, error) {
		record.RequestID, record.Answer, record.UndoClaimedAt = "req-11", LinkedMoveAnswer{}, nil
		return record, true, nil
	}); err != nil {
		t.Fatal(err)
	}
	fresh, _ := f.listAt(t)
	stopped := moveBody("req-11", []moveItem{{"Notes.txt", fresh["Notes.txt"].MoveSelection}}, "Albums", fresh["Albums"].DestinationSelection)
	if out, words := f.send(t, f.h.MoveLinkedItems, stopped); out.Code != http.StatusConflict || !strings.Contains(words["message"].(string), "stopped part-way") {
		t.Fatalf("a half-finished record answered a retry: %d %v", out.Code, words)
	}
	if !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatal("a retry of a half-finished move moved again")
	}
}
