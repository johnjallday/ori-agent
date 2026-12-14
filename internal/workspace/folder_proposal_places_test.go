package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// chosenFixture is a linked Downloads folder and, on the same disk, a second
// folder linked read only as "Documents": Contracts, Receipts and Music with
// Demos and Stems below it, plus what must never be listed.
func chosenFixture(t *testing.T) (*linkedOpenFixture, *recordedChat, string) {
	t.Helper()
	f, chat := downloadsFixture(t)
	docs := t.TempDir()
	for _, dir := range []string{"Contracts", "Receipts", "Music/Demos", "Music/Stems", "Music/Demos/Old takes", ".private"} {
		if err := os.MkdirAll(filepath.Join(docs, filepath.FromSlash(dir)), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(docs, "Budget.xlsx"), []byte("numbers"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.link(t, "documents", "Documents", docs)
	return f, chat, docs
}

func (f *linkedOpenFixture) link(t *testing.T, id, name, path string) {
	t.Helper()
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: id, Name: name, Path: path})
	}); err != nil {
		t.Fatal(err)
	}
}

// accessOf is the sign Files shows for a link: what agents may do there.
func (f *linkedOpenFixture) accessOf(t *testing.T, id string) string {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := ws.GetDirectoryReference(id)
	if err != nil {
		t.Fatal(err)
	}
	return ws.ViewLinkedFolder(*ref, "").Access
}

func (f *linkedOpenFixture) unlink(t *testing.T, id string) {
	t.Helper()
	if err := f.store.Update(f.id, func(ws *Workspace) error { return ws.DeleteDirectoryReference(id) }); err != nil {
		t.Fatal(err)
	}
}

func suggestIn(t *testing.T, f *linkedOpenFixture, request, place string, items []moveItem) (*httptest.ResponseRecorder, folderProposalView) {
	t.Helper()
	out, _ := f.send(t, f.h.SuggestLinkedFolders, map[string]any{"request_id": request, "items": items, "place_dir_id": place})
	var view folderProposalView
	_ = json.Unmarshal(out.Body.Bytes(), &view)
	return out, view
}

// proposedIn asks for folders in Documents for three files and answers with
// one folder one level down, one at the top and one new folder.
func proposedIn(t *testing.T, f *linkedOpenFixture) folderProposalView {
	t.Helper()
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	out, created := suggestIn(t, f, "r", "documents", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}})
	if out.Code != http.StatusOK {
		t.Fatalf("suggest: %d %s", out.Code, out.Body.String())
	}
	<-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "music/demos", "Notes.txt": "Contracts", "Song.als": "Brand plan"},
		Reasons: map[string]string{"Music/Demos": "A demo goes with the demos.", "Contracts": "Notes on the contract.", "Brand plan": "Its own project."}}
	return settled(t, f, created.ID)
}

// What the lead is sent for a chosen folder is exactly: the selected files'
// names and types, the chosen folder's name, and its folders at the top and
// one level down. Nothing from Downloads, no hidden or deeper folders, no
// files, no paths. A revision adds only the draft and the reply.
func TestChosenFolderRequestCarriesOnlyThatFolder(t *testing.T) {
	f, chat, docs := chosenFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	_, created := suggestIn(t, f, "r", "documents", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}})
	sent, err := json.Marshal(<-g.started)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"files":[{"name":"Song.rpp","type":".rpp"},{"name":"Notes.txt","type":".txt"}],"chosen_folder":"Documents","existing_folders":["Contracts","Music","Receipts","Music/Demos","Music/Stems"]}`
	if string(sent) != want {
		t.Fatalf("sent:\n%s\nwant:\n%s", sent, want)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Music/Demos", "Notes.txt": ""}}
	view := settled(t, f, created.ID)
	if view.Place != "Documents" || view.PlaceDirID != "documents" || view.PlaceAccess != f.accessOf(t, "documents") || view.Source != "Downloads" {
		t.Fatalf("view: %+v", view)
	}
	// The revision: the same selection and folders, the draft and the reply.
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Use Receipts"})
	revision, _ := json.Marshal(<-g.started)
	wantRevision := `{"files":[{"name":"Song.rpp","type":".rpp"},{"name":"Notes.txt","type":".txt"}],"chosen_folder":"Documents","existing_folders":["Contracts","Music","Receipts","Music/Demos","Music/Stems"],"current_proposal":{"Notes.txt":"","Song.rpp":"Music/Demos"},"instruction":"Use Receipts"}`
	if string(revision) != wantRevision {
		t.Fatalf("revision sent:\n%s\nwant:\n%s", revision, wantRevision)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Music/Demos", "Notes.txt": ""}}
	settled(t, f, view.ID)
	turns := chat.all()
	if !strings.Contains(turns[0].content, "Suggest folders in Documents for the 2 files I selected in Downloads.") ||
		!strings.Contains(turns[1].content, "Documents › Music › Demos: Song.rpp") {
		t.Fatalf("turns: %+v", turns)
	}
	for _, turn := range turns {
		if strings.Contains(turn.content, docs) {
			t.Fatal("a path reached the conversation")
		}
	}
	// Beside the files, the request is what it was: no chosen folder, the
	// folders beside the files.
	_, beside := suggest(t, f, "r-2", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}})
	besideSent, _ := json.Marshal(<-g.started)
	if string(besideSent) != `{"files":[{"name":"Notes.txt","type":".txt"}],"existing_folders":["Albums","Bundle.rpp"]}` {
		t.Fatalf("beside: %s", besideSent)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Notes.txt": ""}}
	if besideView := settled(t, f, beside.ID); besideView.Place != "Downloads" || besideView.PlaceDirID != "" {
		t.Fatalf("beside view: %+v", besideView)
	}
}

// The lead's answers resolve inside the chosen folder: a listed folder by its
// name one level down in any letter case, a new folder as one free name at its
// top. A path for a new folder, or a name outside, leaves the file in place.
func TestChosenFolderAnswersResolveInsideIt(t *testing.T) {
	f, _, docs := chosenFixture(t)
	view := proposedIn(t, f)
	if !slices.Equal(view.Choices, []string{"Music/Demos", "Contracts", "Brand plan"}) || view.Reasons["Music/Demos"] != "A demo goes with the demos." {
		t.Fatalf("resolved: %+v", view)
	}
	brand, _ := newFolderOf(view, "Brand plan")
	if brand.Existing || brand.Ticked || view.Moves != 2 || view.Unticked != 1 {
		t.Fatalf("new folder: %+v", view)
	}
	if exists(t, filepath.Join(docs, "Brand plan")) {
		t.Fatal("asking made a folder")
	}
	// A typed name is checked against the chosen folder's own top level.
	out, _ := proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": view.Revision, "name": "Brand plan", "rename": "receipts"})
	if out.Code != http.StatusUnprocessableEntity || !strings.Contains(out.Body.String(), "Documents already has a folder called “Receipts”. Pick it with Change folder….") {
		t.Fatalf("rename into a taken name: %d %s", out.Code, out.Body.String())
	}
	out, _ = proposalCall(t, f, f.h.EditFolderProposalNewFolder, view.ID, map[string]any{"revision": view.Revision, "name": "Brand plan", "rename": "budget.XLSX"})
	if out.Code != http.StatusUnprocessableEntity || !strings.Contains(out.Body.String(), "Documents already has a file called “Budget.xlsx”") {
		t.Fatalf("rename onto a file: %d %s", out.Code, out.Body.String())
	}
	// Answers that do not name a listed folder or one new name stay.
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	_, again := suggestIn(t, f, "r-2", "documents", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}})
	<-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Music/New", "Notes.txt": "Albums", "Song.als": "Music/Demos/Old takes"}}
	strays := settled(t, f, again.ID)
	if !slices.Equal(strays.Choices, []string{"", "Albums", ""}) || strays.Rejected != 2 {
		t.Fatalf("strays: %+v", strays)
	}
	if albums, _ := newFolderOf(strays, "Albums"); albums.Existing {
		t.Fatalf("a Downloads folder was offered in Documents: %+v", strays.Folders)
	}
}

// The settle-first proof: a move from the Downloads link into a second link
// that agents may only read, under both links' locks, with the chosen folder
// proved to be the same folder and on the same disk, replacing nothing.
func TestChosenFolderMoveHoldsBothLocksAndReplacesNothing(t *testing.T) {
	requireMacMove(t)
	f, chat, docs := chosenFixture(t)
	view := tick(t, f, proposedIn(t, f), "Brand plan", true)
	// A file already in Contracts under the same name stays there untouched;
	// the one from Downloads stays where it was.
	if err := os.WriteFile(filepath.Join(docs, "Contracts", "Notes.txt"), []byte("earlier notes"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Move waits for whichever lock another move holds: each link's in turn.
	for _, held := range []string{"documents", "project"} {
		unlock := lockLinkedMoveKey(f.id, held)
		done := make(chan struct{})
		go func() {
			defer close(done)
			fresh, _ := f.listAt(t)
			items := []moveItem{}
			for _, p := range view.Paths {
				items = append(items, moveItem{p, fresh[p].MoveSelection})
			}
			// A refused revision answers at once once the locks are taken.
			proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "probe", "revision": view.Revision + 100, "items": items})
		}()
		select {
		case <-done:
			unlock()
			t.Fatalf("Move ran while the %s link's lock was held", held)
		case <-time.After(60 * time.Millisecond):
		}
		unlock()
		<-done
	}
	answer, done := applyDraft(t, f, view)
	if answer.Moved != 2 || answer.DestinationLabel != "Documents" || !slices.Equal(answer.Made, []string{"Documents › Brand plan"}) {
		t.Fatalf("answer: %+v", answer)
	}
	for _, p := range []string{"Music/Demos/Song.rpp", "Brand plan/Song.als"} {
		if !exists(t, filepath.Join(docs, filepath.FromSlash(p))) {
			t.Fatalf("%s did not arrive", p)
		}
	}
	if data, err := os.ReadFile(filepath.Join(docs, "Contracts", "Notes.txt")); err != nil || string(data) != "earlier notes" || !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatal("the collision replaced a file, or the original moved")
	}
	byName := map[string]LinkedMoveOutcome{}
	for _, o := range answer.Outcomes {
		byName[o.Name] = o
	}
	if byName["Song.rpp"].Message != "Moved to “Documents › Music › Demos”." || byName["Notes.txt"].Result != "stayed" || !strings.Contains(byName["Notes.txt"].Message, "Nothing was replaced") {
		t.Fatalf("outcomes: %+v", answer.Outcomes)
	}
	if done.Outcome == nil || done.Outcome.Moved != 2 || done.Outcome.Stayed != 1 {
		t.Fatalf("outcome: %+v", done.Outcome)
	}
	// One record, the Downloads link's last move, naming the second link.
	ref, _ := f.h.linkedFileSource(f.id, "project")
	record, ok, err := f.h.linkedMoves.Get(ref)
	if err != nil || !ok || record.Into == nil || record.Into.LinkID != "documents" || record.Into.Label != "Documents" || len(record.Items) != 2 || len(record.CreatedFolders) != 1 {
		t.Fatalf("record: %+v", record)
	}
	if turns := chat.all(); !strings.Contains(turns[len(turns)-1].content, "Made the folder Documents › Brand plan.") {
		t.Fatalf("outcome turn: %q", turns[len(turns)-1].content)
	}
}

// Before anything moves, the chosen folder must still be linked and be the
// very folder Files listed. Neither refusal moves anything. These checks run
// before the first rename, so they hold on every platform.
func TestChosenFolderMoveRefusesAReplacedOrUnlinkedFolder(t *testing.T) {
	f, _, docs := chosenFixture(t)
	view := proposedIn(t, f)
	moved := filepath.Join(docs, "..", filepath.Base(docs)+" moved")
	if err := os.Rename(docs, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(docs, 0o700); err != nil {
		t.Fatal(err)
	}
	fresh, _ := f.listAt(t)
	items := []moveItem{}
	for _, p := range view.Paths {
		items = append(items, moveItem{p, fresh[p].MoveSelection})
	}
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": view.Revision, "items": items})
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "Documents is not the folder it was when you asked. Nothing was moved.") {
		t.Fatalf("a replaced folder: %d %s", out.Code, out.Body.String())
	}
	f.unlink(t, "documents")
	out, _ = proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-2", "revision": view.Revision, "items": items})
	if out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "Documents is no longer linked. Nothing was moved.") {
		t.Fatalf("an unlinked folder: %d %s", out.Code, out.Body.String())
	}
	for _, name := range []string{"Song.rpp", "Notes.txt", "Song.als"} {
		if !exists(t, filepath.Join(f.root, name)) {
			t.Fatalf("%s moved", name)
		}
	}
	if _, after := proposalCall(t, f, f.h.GetFolderProposal, view.ID, nil); after.State != proposalReady {
		t.Fatalf("a refused Move ended the proposal: %+v", after)
	}
}

// At most 200 folder names go to the lead: the top level first, then one level
// down, each in name order.
func TestChosenFolderSendsAtMost200FolderNames(t *testing.T) {
	f, _ := downloadsFixture(t)
	docs := t.TempDir()
	for i := 0; i < 150; i++ {
		if err := os.MkdirAll(filepath.Join(docs, fmt.Sprintf("Client %03d", i), "Invoices"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	f.link(t, "documents", "Documents", docs)
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	suggestIn(t, f, "r", "documents", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}})
	input := <-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Notes.txt": ""}}
	if len(input.Folders) != 200 || input.Folders[0] != "Client 000" || input.Folders[149] != "Client 149" || input.Folders[150] != "Client 000/Invoices" || input.Folders[199] != "Client 049/Invoices" {
		t.Fatalf("%d folders: %q … %q", len(input.Folders), input.Folders[:2], input.Folders[148:])
	}
}

// The list under Suggest folders… offers the links Files could move a file
// into, on the same disk and not overlapping the Downloads folder, whatever
// agents may do there. Choosing one that does not qualify sends nothing.
func TestSuggestPlacesOffersLinksFilesCanMoveInto(t *testing.T) {
	f, _, docs := chosenFixture(t)
	f.link(t, "inside", "Inside", filepath.Join(f.root, "Albums"))
	gone := t.TempDir()
	f.link(t, "gone", "Gone", gone)
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "http://localhost/places", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	out := httptest.NewRecorder()
	f.h.SuggestPlaces(out, req)
	var body struct {
		Places []suggestPlace `json:"places"`
	}
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &body) != nil {
		t.Fatalf("places: %d %s", out.Code, out.Body.String())
	}
	if !slices.Equal(body.Places, []suggestPlace{{DirID: "documents", Name: "Documents", Access: f.accessOf(t, "documents"), ReadOnly: !desktopWriteAccess(docs)}}) || strings.Contains(out.Body.String(), f.root) {
		t.Fatalf("places: %s", out.Body.String())
	}
	f.h.folderSuggester = func(context.Context, string, string, FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		t.Error("asked about a folder that cannot be chosen")
		return FolderSuggestionAnswer{}, nil
	}
	rows, _ := f.listAt(t)
	if out, _ := suggestIn(t, f, "r", "inside", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}); out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "That folder overlaps Downloads.") {
		t.Fatalf("an overlapping folder: %d %s", out.Code, out.Body.String())
	}
	if out, _ := suggestIn(t, f, "r-2", "nowhere", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}); out.Code != http.StatusConflict {
		t.Fatalf("an unknown folder: %d", out.Code)
	}
}

func TestSameDiskComparesDevices(t *testing.T) {
	for _, tc := range []struct {
		a, b string
		want bool
	}{{"16777234:10", "16777234:99", true}, {"16777234:10", "16777235:10", false}, {"", "16777234:1", false}, {"x", "x", false}} {
		if got := sameDisk(tc.a, tc.b); got != tc.want {
			t.Errorf("sameDisk(%q, %q) = %v", tc.a, tc.b, got)
		}
	}
}

// Moves between two links take both locks in one order: two moves that take
// the same pair from either side never wait on each other forever.
func TestLinkedMovePairLocksNeverDeadlock(t *testing.T) {
	var wg sync.WaitGroup
	finished := make(chan struct{})
	for i := 0; i < 200; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); lockLinkedMovePair("ws-pair", "a", "b")() }()
		go func() { defer wg.Done(); lockLinkedMovePair("ws-pair", "b", "a")() }()
	}
	go func() { wg.Wait(); close(finished) }()
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("moves between the same two links deadlocked")
	}
	lockLinkedMovePair("ws-pair", "a", "")()
	lockLinkedMovePair("ws-pair", "a", "a")()
}
