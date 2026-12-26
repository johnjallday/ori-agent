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
	"sync"
	"testing"
	"time"
)

// ticketMove is one move ticket on the move fixture, in Backlog.
type ticketMove struct {
	*linkedOpenFixture
	ticket string
}

func newTicketMoveFixture(t *testing.T, groups ...MoveGroup) *ticketMove {
	t.Helper()
	f := &ticketMove{linkedOpenFixture: newMoveFixture(t)}
	f.ticket = f.addTicket(t, &MissionMove{Groups: groups})
	return f
}

func (f *ticketMove) addTicket(t *testing.T, move *MissionMove) string {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	s := MissionTaskSuggestion{Title: "Sort the songs", Why: "So they are easy to find."}
	context := map[string]any{MissionSuggestionContextKey: MissionSuggestionContext(s, "run")}
	if move != nil {
		context[TicketMoveContextKey] = NewTicketMove(move, WorkFolders(f.store, ws)).Context()
	}
	created, err := f.h.ticketService().Create(TicketCreateInput{WorkspaceID: f.id, State: TicketStateBacklog, Title: s.Title,
		Description: MissionSuggestionDetails(s, "run", time.Now()), Source: TicketSourceGoalSuggestion, SourceID: "run", Context: context, Actor: TicketActorSystem})
	if err != nil {
		t.Fatal(err)
	}
	return created.ID
}

func (f *ticketMove) folders(t *testing.T, names ...string) {
	t.Helper()
	for _, name := range names {
		if err := os.MkdirAll(filepath.Join(f.root, filepath.FromSlash(name)), 0o700); err != nil {
			t.Fatal(err)
		}
	}
}

func (f *ticketMove) request(t *testing.T, method, query, body string, edit func(*http.Request)) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, "http://localhost/move"+query, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://localhost")
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("ticketID", f.ticket)
	if edit != nil {
		edit(req)
	}
	out := httptest.NewRecorder()
	if method == http.MethodGet {
		f.h.GetTicketMove(out, req)
	} else {
		f.h.RunTicketMove(out, req)
	}
	text := out.Body.String()
	if strings.Contains(text, f.root) || strings.Contains(text, witnessOf(t, f.root)) || strings.Contains(text, "witness") {
		t.Fatalf("leaked a path or an identity: %s", text)
	}
	var answer map[string]any
	_ = json.Unmarshal(out.Body.Bytes(), &answer)
	return out, answer
}

func (f *ticketMove) review(t *testing.T) (string, map[string]any) {
	t.Helper()
	out, answer := f.request(t, "GET", "?review=1", "", nil)
	token, _ := answer["review"].(string)
	if out.Code != http.StatusOK || (token == "") != (answer["runnable"] != true) {
		t.Fatalf("review: %d %s", out.Code, out.Body.String())
	}
	return token, answer
}

func (f *ticketMove) press(t *testing.T, token string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	return f.request(t, "POST", "", fmt.Sprintf(`{"review":%q}`, token), nil)
}

func (f *ticketMove) undo(t *testing.T, moveID any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	return f.send(t, f.h.UndoLinkedMove, map[string]any{"move_id": moveID})
}

func (f *ticketMove) read(t *testing.T) *Ticket {
	t.Helper()
	ticket, err := f.h.ticketService().Get(f.id, f.ticket)
	if err != nil {
		t.Fatal(err)
	}
	return ticket
}

func (f *ticketMove) record(t *testing.T) (LinkedMoveRecord, bool) {
	t.Helper()
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	record, ok, err := f.h.linkedMoves.Get(ref)
	if err != nil {
		t.Fatal(err)
	}
	return record, ok
}

func (f *ticketMove) wants(t *testing.T, there []string, gone ...string) {
	t.Helper()
	for _, name := range there {
		if !exists(t, filepath.Join(f.root, filepath.FromSlash(name))) {
			t.Errorf("%s is not there", name)
		}
	}
	for _, name := range gone {
		if exists(t, filepath.Join(f.root, filepath.FromSlash(name))) {
			t.Errorf("%s is there", name)
		}
	}
}

// The whole journey: 41 folders into two new ones and a file into one that is
// there, one press, one record, one Undo, and the ticket goes and comes back.
func TestTicketMove_OnePressAndUndo(t *testing.T) {
	requireMacMove(t)
	groups := []MoveGroup{{Into: "Finished"}, {Into: "In progress"}, {Into: "Albums", Items: []string{"Notes.txt"}}}
	f := newTicketMoveFixture(t)
	for i := range 41 {
		name := []string{"Song %d", "Song [%d] (live)", "노래 %d é"}[i%3]
		name = fmt.Sprintf(name, i)
		songFolder(t, f.linkedOpenFixture, name)
		groups[i%2].Items = append(groups[i%2].Items, name)
	}
	f.ticket = f.addTicket(t, &MissionMove{Groups: groups})
	before := f.read(t)
	if before.Kind != TicketKindMove || before.Move == nil || before.Move.Folder != "Original" || before.Move.Moved != "" {
		t.Fatalf("ticket = %+v %+v", before.Kind, before.Move)
	}
	token, view := f.review(t)
	if view["total"] != "42 items" || len(view["items"].([]any)) != 42 {
		t.Fatalf("view = %v", view["total"])
	}
	lines, _ := json.Marshal(view["lines"])
	if string(lines) != `[{"into":"Finished","new":true,"what":"21 folders"},{"into":"In progress","new":true,"what":"20 folders"},{"into":"Albums","what":"1 file"}]` {
		t.Fatalf("lines = %s", lines)
	}
	f.wants(t, []string{"Song 0", "Notes.txt"}, "Finished", "In progress")
	if again := f.read(t); again.Version != before.Version {
		t.Fatal("a review changed the ticket")
	}

	out, answer := f.press(t, token)
	if out.Code != http.StatusOK || answer["moved"] != float64(42) || answer["in_review"] != true {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	line, _ := answer["undo"].(map[string]any)
	named, _ := line["ticket"].(map[string]any)
	if line["text"] != "Moved 42 items to Finished, In progress, Albums" || named["id"] != f.ticket || named["number"] != before.DisplayNumber {
		t.Fatalf("undo line = %v", line)
	}
	f.wants(t, []string{"Finished/Song 0", "In progress/Song [1] (live)", "Finished/노래 2 é", "Albums/Notes.txt"}, "Song 0", "Notes.txt")
	in := f.read(t)
	if in.State != TicketStateReview || in.Move.Moved != "21 folders to Finished, 20 folders to In progress, 1 file to Albums." {
		t.Fatalf("ticket = %s %+v", in.State, in.Move)
	}
	last := in.StateHistory[len(in.StateHistory)-1]
	if last.From != TicketStateBacklog || last.Actor != TicketActorUser || !strings.HasPrefix(last.Reason, "You pressed Move in Files. 21 folders to Finished") {
		t.Fatalf("history = %+v", last)
	}

	// A retry with the same review, and one from another tab: the first answer.
	for _, again := range []string{token, "another tab"} {
		out, replay := f.press(t, again)
		if out.Code != http.StatusOK || replay["move_id"] != answer["move_id"] || replay["message"] != answer["message"] || replay["undo"] == nil {
			t.Fatalf("again: %d %s", out.Code, out.Body.String())
		}
	}
	if _, view := f.request(t, "GET", "", "", nil); view["runnable"] == true {
		t.Fatal("a moved ticket still offers its move")
	}

	out, undone := f.undo(t, answer["move_id"])
	if out.Code != http.StatusOK || undone["back"] != float64(42) || undone["message"] != "Put back 42 items. Ticket "+before.DisplayNumber+" is in Backlog." {
		t.Fatalf("undo: %d %s", out.Code, out.Body.String())
	}
	f.wants(t, []string{"Song 0", "Notes.txt", "Albums"}, "Finished", "In progress")
	back := f.read(t)
	if back.State != TicketStateBacklog || back.StateRank != before.StateRank || back.Move.Moved != "" || back.StateHistory[len(back.StateHistory)-1].Actor != TicketActorUser {
		t.Fatalf("back = %+v", back)
	}
	// The old review cannot run it again; a new one can.
	if out, _ := f.press(t, token); out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "review_again") {
		t.Fatalf("a used review: %d %s", out.Code, out.Body.String())
	}
	if token, _ := f.review(t); token == "" {
		t.Fatal("the move is not offered again")
	}
}

// Anything in the way takes the button away and names what it is.
func TestTicketMove_ReviewSaysWhatIsInTheWay(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t)
	f.folders(t, "Loose", "Albums/Loose", "Kept", "Repo/.git", "Track.logicx")
	songFolder(t, f.linkedOpenFixture, "Song A")
	for _, c := range []struct {
		name string
		move MissionMove
		want string
	}{
		{"gone", MissionMove{Groups: []MoveGroup{{"New", []string{"Kept", "Away"}}}}, "“Away” is not there now."},
		{"other letter case", MissionMove{Groups: []MoveGroup{{"New", []string{"kept"}}}}, "“kept” is not there now."},
		{"several", MissionMove{Groups: []MoveGroup{{"New", []string{"Away", "Gone", "Lost"}}}}, "“Away” is not there now. 2 more things are in the way too."},
		{"a link", MissionMove{Groups: []MoveGroup{{"New", []string{"Pointer.rpp"}}}}, "“Pointer.rpp” is a kind of item Files does not move."},
		{"a bundle", MissionMove{Groups: []MoveGroup{{"New", []string{"Track.logicx"}}}}, "“Track.logicx” is a kind of item Files does not move."},
		{"name taken", MissionMove{Groups: []MoveGroup{{"Albums", []string{"Loose"}}}}, "“Loose” has the name of something already in “Albums”."},
		{"into a file", MissionMove{Groups: []MoveGroup{{"Notes.txt", []string{"Kept"}}}}, "“Notes.txt” is not a folder."},
		{"into a song", MissionMove{Groups: []MoveGroup{{"Song A", []string{"Kept"}}}}, "“Song A” is one project’s own folder"},
		{"into a repository", MissionMove{Groups: []MoveGroup{{"Repo", []string{"Kept"}}}}, "“Repo” is one project’s own folder"},
		{"a folder in other letter case", MissionMove{Groups: []MoveGroup{{"albums", []string{"Kept"}}}}, "A folder named “Albums” is there already, and the ticket says “albums”."},
		{"outside", MissionMove{Cannot: "“../Out” is outside the work folder."}, "“../Out” is outside the work folder."},
	} {
		t.Run(c.name, func(t *testing.T) {
			f.ticket = f.addTicket(t, &c.move)
			token, view := f.review(t)
			reason, _ := view["reason"].(string)
			if token != "" || !strings.HasPrefix(reason, c.want) || view["items"] != nil {
				t.Fatalf("view = %v", view)
			}
			if out, _ := f.press(t, "made up"); out.Code != http.StatusConflict {
				t.Fatalf("press: %d %s", out.Code, out.Body.String())
			}
		})
	}
	// The songs' own review has the last word.
	f.h.linkedMoveSongs = &fakeMoveSongs{refusal: "“Song A” cannot follow. Nothing was moved."}
	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"New", []string{"Song A"}}}})
	if _, view := f.review(t); view["reason"] != "“Song A” cannot move. “Song A” cannot follow." {
		t.Fatalf("songs = %v", view)
	}
	f.h.linkedMoveSongs = nil
	// Another request, or a folder that is away, or not this workspace's any more.
	if _, view := f.request(t, "GET", "?review=1", "", func(r *http.Request) { r.RemoteAddr = "192.0.2.1:9" }); view["runnable"] == true || view["reason"] != "Files moves things only from Ori on the Mac that holds them." {
		t.Fatalf("remote = %v", view)
	}
	aside := f.root + "-aside"
	if err := os.Rename(f.root, aside); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(f.root+"-x", 0o700); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "http://localhost/move?review=1", nil)
	req.RemoteAddr = "127.0.0.1:1"
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("ticketID", f.ticket)
	out := httptest.NewRecorder()
	f.h.GetTicketMove(out, req)
	if !strings.Contains(out.Body.String(), "is not there now. Connect its disk") {
		t.Fatalf("away = %s", out.Body.String())
	}
	if err := os.Rename(aside, f.root); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Update(f.id, func(w *Workspace) error { return w.DeleteDirectoryReference("project") }); err != nil {
		t.Fatal(err)
	}
	if _, view := f.review(t); view["reason"] != "“Original” is not this workspace’s work folder any more." {
		t.Fatalf("unlinked = %v", view)
	}
}

// A press moves only what its review showed. What changed since stays and is
// named, and a press that moves nothing leaves the ticket where it was, saying why.
func TestTicketMove_PressHoldsToItsReview(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A", "B", "C"}}, MoveGroup{"Albums", []string{"D"}}, MoveGroup{"Later", []string{"E"}})
	f.folders(t, "A", "B", "C", "D", "E")
	token, _ := f.review(t)
	rename := func(from, to string) {
		t.Helper()
		if err := os.Rename(filepath.Join(f.root, from), filepath.Join(f.root, to)); err != nil {
			t.Fatal(err)
		}
	}
	rename("B", "B2")
	rename("C", "C old")
	rename("Albums", "Albums old")
	f.folders(t, "C", "Albums", "Later")
	out, answer := f.press(t, token)
	if out.Code != http.StatusOK || answer["moved"] != float64(1) || answer["in_review"] != true {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	f.wants(t, []string{"New/A", "B2", "C", "C old", "D", "E"}, "A", "New/C", "Albums/D", "Later/E")
	text := f.read(t).Move.Moved
	for _, want := range []string{"1 folder to New.", "“B” stayed where it was: It was renamed", "“C” stayed where it was: It was renamed, moved or replaced since the review.",
		"“D” stayed where it was: “Albums” was replaced since the review.", "“E” stayed where it was: Something named “Later” is there now"} {
		if !strings.Contains(text, want) {
			t.Errorf("%q lacks %q", text, want)
		}
	}

	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"Empty", []string{"B2"}}}})
	token, _ = f.review(t)
	rename("B2", "B3")
	kept, _ := f.record(t)
	out, answer = f.press(t, token)
	ticket := f.read(t)
	if out.Code != http.StatusOK || answer["moved"] != float64(0) || answer["undo"] != nil || ticket.State != TicketStateBacklog || !strings.Contains(ticket.Move.Note, "“B2” stayed where it is") {
		t.Fatalf("nothing: %s %+v", out.Body.String(), ticket.Move)
	}
	f.wants(t, []string{"B3"}, "Empty")
	if after, ok := f.record(t); !ok || after.ID != kept.ID || after.Line() == nil {
		t.Fatal("a move that moved nothing took the last move's Undo")
	}
}

func TestTicketMove_OnlyAPersonHereCanPress(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A"}})
	f.folders(t, "A")
	token, _ := f.review(t)
	body := fmt.Sprintf(`{"review":%q}`, token)
	for name, c := range map[string]struct {
		body string
		edit func(*http.Request)
		code int
	}{
		"another site":       {body, func(r *http.Request) { r.Header.Set("Origin", "http://example.com") }, http.StatusForbidden},
		"no origin":          {body, func(r *http.Request) { r.Header.Del("Origin") }, http.StatusForbidden},
		"another machine":    {body, func(r *http.Request) { r.RemoteAddr = "192.0.2.1:9" }, http.StatusForbidden},
		"an agent":           {fmt.Sprintf(`{"review":%q,"actor":"agent"}`, token), nil, http.StatusForbidden},
		"a run":              {fmt.Sprintf(`{"review":%q,"run_id":"r"}`, token), nil, http.StatusForbidden},
		"items of its own":   {fmt.Sprintf(`{"review":%q,"items":["B"]}`, token), nil, http.StatusBadRequest},
		"no review":          {`{}`, nil, http.StatusBadRequest},
		"a review elsewhere": {`{"review":"x"}`, nil, http.StatusConflict},
	} {
		if out, _ := f.request(t, "POST", "", c.body, c.edit); out.Code != c.code {
			t.Errorf("%s: %d %s", name, out.Code, out.Body.String())
		}
	}
	other := f.ticket
	f.ticket = f.addTicket(t, nil)
	if out, _ := f.press(t, token); out.Code != http.StatusConflict || !strings.Contains(out.Body.String(), "not_move_ticket") {
		t.Errorf("an ordinary ticket: %d %s", out.Code, out.Body.String())
	}
	if ticket := f.read(t); ticket.Kind != TicketKindList || ticket.Move != nil {
		t.Errorf("an ordinary suggestion = %+v", ticket)
	}
	f.ticket = other
	if _, err := f.h.ticketService().Transition(f.id, f.ticket, TicketTransitionInput{To: TicketStateCancelled, Actor: TicketActorUser}); err != nil {
		t.Fatal(err)
	}
	if out, _ := f.press(t, token); out.Code != http.StatusConflict {
		t.Errorf("a cancelled ticket: %d", out.Code)
	}
	f.wants(t, []string{"A"}, "New")
}

// Many presses at once are one move.
func TestTicketMove_PressesTogetherMoveOnce(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A", "B"}})
	f.folders(t, "A", "B")
	first, _ := f.review(t)
	second, _ := f.review(t)
	ids := make([]any, 6)
	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() {
			_, answer := f.press(t, []string{first, second}[i%2])
			ids[i] = answer["move_id"]
		})
	}
	wg.Wait()
	for _, id := range ids {
		if id == nil || id != ids[0] {
			t.Fatalf("ids = %v", ids)
		}
	}
	history := f.read(t).StateHistory
	if len(history) == 0 || history[len(history)-1].To != TicketStateReview {
		t.Fatalf("history = %+v", history)
	}
}

func (f *ticketMove) backlogRank(t *testing.T) int64 {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	task, err := ws.GetTask(f.ticket)
	if err != nil {
		t.Fatal(err)
	}
	return task.BacklogRank
}

// Undo returns the ticket to its place in the older Backlog list too.
func TestTicketMove_UndoReturnsTheBacklogPlace(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t)
	f.folders(t, "A")
	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"New", []string{"A"}}}})
	before := f.backlogRank(t)
	token, _ := f.review(t)
	_, answer := f.press(t, token)
	if before == 0 || f.backlogRank(t) != 0 {
		t.Fatalf("rank before %d, in Review %d", before, f.backlogRank(t))
	}
	f.undo(t, answer["move_id"])
	if after := f.backlogRank(t); after != before {
		t.Fatalf("rank = %d, was %d", after, before)
	}
}

// A ticket's words go out with every list, so many things that stayed are counted.
func TestTicketMove_NamesAFewThingsThatStayed(t *testing.T) {
	requireMacMove(t)
	names := []string{"A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"}
	f := newTicketMoveFixture(t, MoveGroup{"Albums", names})
	f.folders(t, names...)
	token, _ := f.review(t)
	if err := os.Rename(filepath.Join(f.root, "Albums"), filepath.Join(f.root, "Albums old")); err != nil {
		t.Fatal(err)
	}
	f.folders(t, "Albums")
	f.press(t, token)
	if note := f.read(t).Move.Note; strings.Count(note, "stayed") != 5 || !strings.HasSuffix(note, " And 3 more.") {
		t.Fatalf("note = %q", note)
	}
	token, _ = f.review(t)
	_, answer := f.press(t, token)
	f.folders(t, names...) // every old place is taken
	f.undo(t, answer["move_id"])
	if text := f.read(t).Move.Moved; strings.Count(text, "stayed") != 5 || !strings.HasSuffix(text, " And 3 more.") {
		t.Fatalf("moved = %q", text)
	}
}

// A new folder Ori cannot write down is not left behind, and nothing goes into it.
func TestTicketMove_AFolderThatCannotBeRecordedIsNotKept(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t)
	root, _, err := openLinkedRoot(f.root)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	f.h.linkedMoves = nil
	into, record := &plannedInto{exact: true, made: true}, &LinkedMoveRecord{Ticket: &LinkedMoveTicket{}}
	if message := f.h.openPlannedDestination(root, "New", into, record); message == "" || into.dir != nil || len(record.CreatedFolders) != 0 {
		t.Fatalf("message = %q, into = %+v", message, into)
	}
	f.wants(t, nil, "New")
}

// A move from the Desktop board replaces the folder's record as well, so a ticket
// that has not heard of its own move hears first.
func TestTicketMove_ADesktopMoveTellsTheTicketFirst(t *testing.T) {
	requireMacMove(t)
	f := &ticketMove{linkedOpenFixture: desktopFixture(t)}
	f.link(t, "docs", "Documents", t.TempDir())
	f.folders(t, "A")
	f.ticket = f.addTicket(t, &MissionMove{Folder: "Work surface", Groups: []MoveGroup{{"New", []string{"A"}}}})
	token, view := f.review(t)
	if token == "" {
		t.Fatalf("view = %v", view)
	}
	f.press(t, token)
	f.rewrite(t, func(r *LinkedMoveRecord) { r.Ticket.Settled = false })
	f.unheard(t)
	desktopOldFile(t, f.root, "Loose.pdf", "loose")
	desk := desktopRead(t, f.linkedOpenFixture, 200)
	req := desktopRequest{Action: "move", Place: &desk.Places[0]}
	for _, row := range desk.Rows {
		if row.Name == "Loose.pdf" {
			req.Items = append(req.Items, linkedMoveBodyItem{row.Name, row.Selection})
		}
	}
	_, preview := f.send(t, f.h.DesktopAction, req)
	req.Approval, _ = preview["approval"].(string)
	if out, answer := f.send(t, f.h.DesktopAction, req); out.Code != http.StatusOK || answer["moved"] != float64(1) {
		t.Fatalf("desktop move: %d %s", out.Code, out.Body.String())
	}
	if ticket := f.read(t); ticket.State != TicketStateReview || ticket.Move.Moved != "1 folder to New." {
		t.Fatalf("ticket = %s %+v", ticket.State, ticket.Move)
	}
}

// A Base's ticket moves things in the folder its station links, and Undo there
// returns the Base's own ticket.
func TestTicketMove_BaseMovesInItsStationsFolder(t *testing.T) {
	requireMacMove(t)
	t.Setenv("HOME", t.TempDir())
	store, root := baseFixture(t)
	h := NewHTTPHandler(store, nil, nil)
	h.linkedDesktop, h.typedFolderPaths, h.linkedMoves = true, testLinkedPathChecker{}, NewLinkedMoveStore(t.TempDir())
	f := &ticketMove{linkedOpenFixture: &linkedOpenFixture{h: h, store: store, id: "home", root: root}}
	f.ticket = f.addTicket(t, &MissionMove{Groups: []MoveGroup{{"Done", []string{"Song A", "Song B"}}}})
	token, view := f.review(t)
	if folder, _ := view["folder"].(map[string]any); token == "" || folder["workspace_id"] != "station" || folder["dir_id"] != "anchor" {
		t.Fatalf("view = %v", view)
	}
	out, answer := f.press(t, token)
	if out.Code != http.StatusOK || answer["moved"] != float64(2) || f.read(t).State != TicketStateReview {
		t.Fatalf("press: %d %s", out.Code, out.Body.String())
	}
	f.wants(t, []string{"Done/Song A", "Done/Song B/stems"}, "Song A", "Song B")
	line, _ := answer["undo"].(map[string]any)
	req := httptest.NewRequest("POST", "http://localhost/undo", strings.NewReader(fmt.Sprintf(`{"move_id":%q}`, line["move_id"])))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Origin", "http://localhost")
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("workspaceID", "station")
	req.SetPathValue("dirId", "anchor")
	undo := httptest.NewRecorder()
	h.UndoLinkedMove(undo, req)
	if undo.Code != http.StatusOK || f.read(t).State != TicketStateBacklog {
		t.Fatalf("undo: %d %s", undo.Code, undo.Body.String())
	}
	f.wants(t, []string{"Song A", "Song B/stems"}, "Done")
}

// Backlog to Review stays illegal for this ticket on every ordinary path.
func TestTicketMove_WorkflowTableIsUnchanged(t *testing.T) {
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A"}})
	var illegal *IllegalTicketTransitionError
	if _, err := f.h.ticketService().Transition(f.id, f.ticket, TicketTransitionInput{To: TicketStateReview, Actor: TicketActorUser}); !errors.As(err, &illegal) {
		t.Fatalf("err = %v", err)
	}
	if CanTransitionTicket(TicketStateReview, TicketStateBacklog) {
		t.Fatal("Review to Backlog became legal")
	}
}

// Undo restores the files whatever became of the ticket.
func TestTicketMove_UndoAfterTheTicketMovedOn(t *testing.T) {
	requireMacMove(t)
	for name, c := range map[string]struct {
		change func(*testing.T, *ticketMove)
		state  TicketState // "" when it is deleted
		note   bool
	}{
		"done": {func(t *testing.T, f *ticketMove) {
			if _, err := f.h.ticketService().Transition(f.id, f.ticket, TicketTransitionInput{To: TicketStateDone, Actor: TicketActorUser}); err != nil {
				t.Fatal(err)
			}
		}, TicketStateDone, true},
		"cancelled": {func(t *testing.T, f *ticketMove) {
			if _, err := f.h.ticketService().Transition(f.id, f.ticket, TicketTransitionInput{To: TicketStateCancelled, Actor: TicketActorUser}); err != nil {
				t.Fatal(err)
			}
		}, TicketStateCancelled, true},
		"deleted": {func(t *testing.T, f *ticketMove) {
			if err := f.h.ticketService().Delete(f.id, f.ticket, 0); err != nil {
				t.Fatal(err)
			}
		}, "", false},
		"given to someone": {func(t *testing.T, f *ticketMove) {
			if err := f.store.Update(f.id, func(w *Workspace) error {
				return mutateTicket(w, f.ticket, func(task *Task) error { task.To = "Writer"; return nil })
			}); err != nil {
				t.Fatal(err)
			}
		}, TicketStateReady, false},
	} {
		t.Run(name, func(t *testing.T) {
			f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A"}})
			f.folders(t, "A")
			token, _ := f.review(t)
			_, answer := f.press(t, token)
			c.change(t, f)
			out, undone := f.undo(t, answer["move_id"])
			if out.Code != http.StatusOK || undone["back"] != float64(1) {
				t.Fatalf("undo: %d %s", out.Code, out.Body.String())
			}
			f.wants(t, []string{"A"}, "New")
			if record, _ := f.record(t); record.ticketPending() {
				t.Fatal("the ticket is still owed something")
			}
			if c.state == "" {
				return
			}
			if ticket := f.read(t); ticket.State != c.state || ticket.Move.Moved != "" || (ticket.Move.Note != "") != c.note {
				t.Fatalf("ticket = %s %+v", ticket.State, ticket.Move)
			}
		})
	}
}

// With something that cannot go back, the ticket stays in Review and says so.
func TestTicketMove_PartUndoStaysInReview(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A", "B"}})
	f.folders(t, "A", "B")
	token, _ := f.review(t)
	_, answer := f.press(t, token)
	f.folders(t, "A") // its old place is taken
	out, undone := f.undo(t, answer["move_id"])
	if out.Code != http.StatusOK || undone["not_back"] != float64(1) {
		t.Fatalf("undo: %s", out.Body.String())
	}
	if ticket := f.read(t); ticket.State != TicketStateReview || !strings.Contains(ticket.Move.Moved, "Undo: Put back 1 of 2 items. “A” stayed where it is: Its old place is taken.") {
		t.Fatalf("ticket = %s %+v", ticket.State, ticket.Move)
	}
}

// The next move in the folder replaces the record; the ticket stays in Review.
func TestTicketMove_AMoveByHandAfterwardsLeavesTheTicket(t *testing.T) {
	requireMacMove(t)
	f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A"}})
	f.folders(t, "A", "B")
	token, _ := f.review(t)
	_, first := f.press(t, token)
	version := f.read(t).Version
	rows, _ := f.listAt(t)
	out, by := f.send(t, f.h.MoveLinkedItems, moveBody("hand", []moveItem{{"B", rows["B"].MoveSelection}}, "Albums", rows["Albums"].DestinationSelection))
	if out.Code != http.StatusOK || by["undo"].(map[string]any)["ticket"] != nil {
		t.Fatalf("by hand: %d %s", out.Code, out.Body.String())
	}
	if out, _ := f.undo(t, first["move_id"]); out.Code != http.StatusConflict {
		t.Fatalf("the replaced move: %d", out.Code)
	}
	if out, _ := f.undo(t, by["move_id"]); out.Code != http.StatusOK {
		t.Fatalf("by hand undo: %d", out.Code)
	}
	if ticket := f.read(t); ticket.State != TicketStateReview || ticket.Version != version {
		t.Fatalf("a move by hand changed the ticket: %+v", ticket)
	}
}

// forget puts the ticket back to before the press, as if Ori had stopped before it
// could tell it anything.
func (f *ticketMove) unheard(t *testing.T) {
	t.Helper()
	if err := f.store.Update(f.id, func(w *Workspace) error {
		return mutateTicket(w, f.ticket, func(task *Task) error {
			move := ticketMoveOf(task)
			move.Done, move.Undone = nil, ""
			setTicketMove(task, move)
			task.applyTicketState(TicketStateBacklog)
			return nil
		})
	}); err != nil {
		t.Fatal(err)
	}
}

func (f *ticketMove) rewrite(t *testing.T, change func(*LinkedMoveRecord)) {
	t.Helper()
	record, _ := f.record(t)
	ticket := *record.Ticket
	record.Ticket = &ticket
	change(&record)
	if err := f.h.saveMoveRecord(record); err != nil {
		t.Fatal(err)
	}
}

// Whatever Ori was doing when it stopped, the next start leaves the folder, its
// Undo and the ticket saying the same thing.
func TestTicketMove_StoppedPartWay(t *testing.T) {
	requireMacMove(t)
	moved := func(t *testing.T) (*ticketMove, any) {
		f := newTicketMoveFixture(t, MoveGroup{"New", []string{"A", "B", "C"}})
		f.folders(t, "A", "B", "C")
		token, _ := f.review(t)
		_, answer := f.press(t, token)
		return f, answer["move_id"]
	}
	stopped := func(f *ticketMove, t *testing.T, recorded int, onDisk ...string) {
		here := map[string]bool{}
		for _, name := range onDisk {
			here[name] = true
		}
		f.rewrite(t, func(r *LinkedMoveRecord) {
			r.Ticket.Planned = append([]LinkedMovedEntry(nil), r.Items...)
			r.Ticket.Settled = false
			r.Items, r.Answer = r.Items[:recorded], LinkedMoveAnswer{}
		})
		for _, name := range []string{"A", "B", "C"} {
			if !here[name] {
				if err := os.Rename(filepath.Join(f.root, "New", name), filepath.Join(f.root, name)); err != nil {
					t.Fatal(err)
				}
			}
		}
		f.unheard(t)
	}

	t.Run("before the ticket heard", func(t *testing.T) {
		f, id := moved(t)
		f.rewrite(t, func(r *LinkedMoveRecord) { r.Ticket.Settled = false })
		f.unheard(t)
		f.h.SettleTicketMoves()
		if ticket := f.read(t); ticket.State != TicketStateReview || ticket.Move.Moved != "3 folders to New." {
			t.Fatalf("ticket = %s %+v", ticket.State, ticket.Move)
		}
		if out, _ := f.undo(t, id); out.Code != http.StatusOK || f.read(t).State != TicketStateBacklog {
			t.Fatal("Undo forgot its ticket")
		}
	})
	t.Run("between a rename and its record", func(t *testing.T) {
		f, id := moved(t)
		stopped(f, t, 1, "A", "B")
		if _, view := f.review(t); view["runnable"] == true { // opening the ticket is enough
			t.Fatal("moved folders beside a ticket that still offers the move")
		}
		text := f.read(t).Move.Moved
		if !strings.Contains(text, "2 folders to New.") || !strings.Contains(text, "“B”: Ori stopped just after it moved") || !strings.Contains(text, "“C” stayed where it was: Ori stopped before it moved.") {
			t.Fatalf("text = %q", text)
		}
		if out, undone := f.undo(t, id); out.Code != http.StatusOK || undone["back"] != float64(2) || f.read(t).State != TicketStateBacklog {
			t.Fatalf("undo: %s", out.Body.String())
		}
		f.wants(t, []string{"A", "B", "C"}, "New")
	})
	t.Run("before anything moved", func(t *testing.T) {
		f, _ := moved(t)
		stopped(f, t, 0)
		f.h.SettleTicketMoves()
		if ticket := f.read(t); ticket.State != TicketStateBacklog || ticket.Move.Note != "Ori stopped before it moved anything." {
			t.Fatalf("ticket = %s %+v", ticket.State, ticket.Move)
		}
		f.wants(t, []string{"A", "B", "C"}, "New")
		if _, ok := f.record(t); ok {
			t.Fatal("a move that moved nothing left a record")
		}
	})
	t.Run("in the middle of Undo", func(t *testing.T) {
		f, id := moved(t)
		now := time.Now()
		f.rewrite(t, func(r *LinkedMoveRecord) { r.UndoClaimedAt = &now })
		if err := os.Rename(filepath.Join(f.root, "New", "C"), filepath.Join(f.root, "C")); err != nil {
			t.Fatal(err)
		}
		f.h.SettleTicketMoves()
		if record, _ := f.record(t); record.Line() == nil || record.Line().Count != 2 || f.read(t).State != TicketStateReview {
			t.Fatalf("line = %+v", record.Line())
		}
		if out, _ := f.undo(t, id); out.Code != http.StatusOK || f.read(t).State != TicketStateBacklog {
			t.Fatal("the rest could not go back")
		}
		f.wants(t, []string{"A", "B", "C"}, "New")
	})
	t.Run("after everything was back", func(t *testing.T) {
		f, _ := moved(t)
		now := time.Now()
		f.rewrite(t, func(r *LinkedMoveRecord) { r.UndoClaimedAt = &now })
		for _, name := range []string{"A", "B", "C"} {
			if err := os.Rename(filepath.Join(f.root, "New", name), filepath.Join(f.root, name)); err != nil {
				t.Fatal(err)
			}
		}
		f.h.SettleTicketMoves()
		if f.read(t).State != TicketStateBacklog {
			t.Fatal("the ticket did not come back")
		}
		f.wants(t, []string{"A", "B", "C"}, "New")
	})
}
