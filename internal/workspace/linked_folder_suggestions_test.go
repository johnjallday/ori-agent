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

func decodeAnswer(t *testing.T, out *httptest.ResponseRecorder, v any) {
	t.Helper()
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), v) != nil {
		t.Fatalf("response: %d %s", out.Code, out.Body.String())
	}
}

// downloadsFixture is a linked Downloads folder in a workspace led by Avery,
// whose conversation turns are recorded.
func downloadsFixture(t *testing.T) (*linkedOpenFixture, *recordedChat) {
	t.Helper()
	f := newMoveFixture(t)
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		r, err := ws.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		r.Name = "Downloads"
		if err := ws.AddAgent("Avery"); err != nil {
			return err
		}
		return ws.UpdateDirectoryReference(*r)
	}); err != nil {
		t.Fatal(err)
	}
	chat := &recordedChat{}
	f.h.SetFolderProposalChat(chat)
	return f, chat
}

type chatTurn struct{ session, role, content string }

// recordedChat is the lead's conversation: the first turn opens "s-1".
type recordedChat struct {
	mu    sync.Mutex
	turns []chatTurn
	// during runs once, while the next turn of that role is being posted
	// (outside the store's lock).
	during     func(content string)
	duringRole string
}

func (c *recordedChat) Post(_ context.Context, workspaceID, lead, sessionID, role, content string) (string, string, error) {
	c.mu.Lock()
	during := c.during
	if during != nil && c.duringRole == role {
		c.during = nil
	} else {
		during = nil
	}
	c.mu.Unlock()
	if during != nil {
		during(content)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if lead != "Avery" || workspaceID == "" {
		return "", "", fmt.Errorf("posted for %q in %q", lead, workspaceID)
	}
	if sessionID == "" {
		sessionID = "s-1"
	}
	c.turns = append(c.turns, chatTurn{sessionID, role, content})
	return sessionID, fmt.Sprintf("m-%d", len(c.turns)), nil
}

func (c *recordedChat) all() []chatTurn {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]chatTurn(nil), c.turns...)
}

// proposalCall sends one proposal action with its path values.
func proposalCall(t *testing.T, f *linkedOpenFixture, handler http.HandlerFunc, id string, body any) (*httptest.ResponseRecorder, folderProposalView) {
	t.Helper()
	method, data := "GET", ""
	if body != nil {
		raw, _ := json.Marshal(body)
		method, data = "POST", string(raw)
	}
	req := httptest.NewRequest(method, "http://localhost/proposal", strings.NewReader(data))
	req.RemoteAddr = "127.0.0.1:1234"
	// Like the browser: a same-origin read carries no Origin header.
	if method == "POST" {
		req.Header.Set("Origin", "http://localhost")
		req.Header.Set("Content-Type", "application/json")
	} else {
		req.Header.Set("Sec-Fetch-Site", "same-origin")
	}
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	req.SetPathValue("proposalID", id)
	out := httptest.NewRecorder()
	handler(out, req)
	if strings.Contains(out.Body.String(), f.root) {
		t.Fatal("leaked the linked folder's path")
	}
	var view folderProposalView
	var conflict struct {
		Proposal folderProposalView `json:"proposal"`
	}
	if out.Code == http.StatusConflict && json.Unmarshal(out.Body.Bytes(), &conflict) == nil {
		view = conflict.Proposal
	} else {
		_ = json.Unmarshal(out.Body.Bytes(), &view)
	}
	return out, view
}

// settled waits for the lead's turn to finish.
func settled(t *testing.T, f *linkedOpenFixture, id string) folderProposalView {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		_, view := proposalCall(t, f, f.h.GetFolderProposal, id, nil)
		if view.State != proposalAsking && view.State != proposalRevising {
			return view
		}
		if time.Now().After(deadline) {
			t.Fatalf("still %s", view.State)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func suggest(t *testing.T, f *linkedOpenFixture, request string, items []moveItem) (*httptest.ResponseRecorder, folderProposalView) {
	t.Helper()
	out, _ := f.send(t, f.h.SuggestLinkedFolders, map[string]any{"request_id": request, "items": items})
	var view folderProposalView
	_ = json.Unmarshal(out.Body.Bytes(), &view)
	return out, view
}

func TestSuggestFoldersAsksOnceAboutTheSelectionAndMovesNothing(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}}
	var calls int
	var mu sync.Mutex
	f.h.folderSuggester = func(_ context.Context, id, lead string, input FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		mu.Lock()
		calls++
		mu.Unlock()
		if id != f.id || lead != "Avery" || input.Current != nil || input.Instruction != "" ||
			!slices.Equal(input.Files, []FolderSuggestionFile{{"Song.rpp", ".rpp"}, {"Notes.txt", ".txt"}, {"Song.als", ".als"}}) || !slices.Contains(input.Folders, "Albums") {
			t.Errorf("unexpected input: %#v", input)
		}
		return FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "albums", "Notes.txt": "Notes", "Song.als": "../unsafe", "unselected": "Spurious"},
			Reasons: map[string]string{"albums": "A finished song belongs with the albums.", "Notes": "Loose notes in one place.", "../unsafe": "Not a folder.", "": "Unused here."}}, nil
	}
	// Both views see "ready" only once the answer is in the conversation, so
	// a view that stops polling then already has the message it hangs under.
	var whilePosting string
	chat.mu.Lock()
	chat.duringRole = "assistant"
	chat.during = func(string) {
		f.h.proposals.mu.Lock()
		for _, rec := range f.h.proposals.byID {
			whilePosting = rec.view.State
		}
		f.h.proposals.mu.Unlock()
	}
	chat.mu.Unlock()
	out, first := suggest(t, f, "r-1", items)
	if out.Code != http.StatusOK || first.State != proposalAsking || first.Lead != "Avery" || !slices.Equal(first.Files, []string{"Song.rpp", "Notes.txt", "Song.als"}) {
		t.Fatalf("created: %d %+v", out.Code, first)
	}
	view := settled(t, f, first.ID)
	// The new folder waits for its tick, so its file counts as staying.
	if view.State != proposalReady || view.Advice != "move" || view.Rejected != 1 || !slices.Equal(view.Choices, []string{"Albums", "Notes", ""}) || view.Moves != 1 || view.Stays != 2 || view.Unticked != 1 {
		t.Fatalf("ready: %+v", view)
	}
	if !slices.ContainsFunc(view.Folders, func(f proposalFolderView) bool { return f.Name == "Notes" && !f.Existing }) {
		t.Fatalf("new folder not marked new: %+v", view.Folders)
	}
	// Reasons follow the destinations Files resolved; the one for a folder it
	// could not use goes with it. A file still stays, so "" keeps its reason.
	if len(view.Reasons) != 3 || view.Reasons["Albums"] != "A finished song belongs with the albums." || view.Reasons["Notes"] != "Loose notes in one place." || view.Reasons[""] != "Unused here." {
		t.Fatalf("reasons: %#v", view.Reasons)
	}
	if strings.Contains(out.Body.String(), "selection") {
		t.Fatalf("a selection reached the page: %s", out.Body.String())
	}
	if _, err := os.Stat(filepath.Join(f.root, "Notes")); !os.IsNotExist(err) {
		t.Fatal("asking created a folder")
	}
	// Asking again with the same request, or opening either view, sends nothing.
	if _, again := suggest(t, f, "r-1", items); again.ID != first.ID {
		t.Fatalf("a repeated request made a second proposal")
	}
	proposalCall(t, f, f.h.GetFolderProposal, first.ID, nil)
	// Another site cannot read it.
	cross := httptest.NewRequest("GET", "http://localhost/proposal", nil)
	cross.RemoteAddr = "127.0.0.1:1234"
	cross.Header.Set("Sec-Fetch-Site", "cross-site")
	cross.SetPathValue("workspaceID", f.id)
	cross.SetPathValue("dirId", "project")
	cross.SetPathValue("proposalID", first.ID)
	refused := httptest.NewRecorder()
	f.h.GetFolderProposal(refused, cross)
	if refused.Code != http.StatusForbidden {
		t.Fatalf("a cross-site read: %d", refused.Code)
	}
	mu.Lock()
	if calls != 1 {
		t.Fatalf("%d model calls", calls)
	}
	mu.Unlock()

	// The conversation holds the request and the answer, names only.
	turns := chat.all()
	if len(turns) != 2 || turns[0].role != "user" || turns[1].role != "assistant" || turns[0].session != "s-1" || turns[1].session != "s-1" {
		t.Fatalf("turns: %+v", turns)
	}
	if !strings.Contains(turns[0].content, "3 files I selected in Downloads") || !strings.Contains(turns[1].content, "Albums: Song.rpp — A finished song belongs with the albums.") || !strings.Contains(turns[1].content, "Notes (new folder): Notes.txt — Loose notes in one place.") {
		t.Fatalf("turn words: %+v", turns)
	}
	for _, turn := range turns {
		if strings.Contains(turn.content, f.root) || strings.Contains(turn.content, rows["Song.rpp"].MoveSelection) {
			t.Fatalf("a path or selection reached the conversation: %q", turn.content)
		}
	}
	if view.SessionID != "s-1" || view.MessageID != "m-2" || whilePosting != proposalAsking {
		t.Fatalf("the card is not under the newest turn (state while posting %q): %+v", whilePosting, view)
	}

	// A selection that no longer proves its file asks nothing.
	items[0].Selection = rows["Notes.txt"].MoveSelection
	if bad, _ := suggest(t, f, "r-2", items); bad.Code != http.StatusConflict {
		t.Fatalf("invalid selection: %d", bad.Code)
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Fatalf("an invalid selection was sent: %d calls", calls)
	}
}

func TestSuggestFoldersKeepsVerifiedPickerButDoesNotInventAgentAdvice(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"explicitly stay", nil, ""},
		{"unsupported", ErrFolderSuggestionUnsupported, "Codex can’t run a names-only suggestion for Avery"},
		{"output limit", ErrFolderSuggestionCap, "Codex can’t hold Avery to the output limit set for it, so nothing was sent"},
		{"user instructions", ErrFolderSuggestionUserInstructions, "Codex would add your global AGENTS.md instructions to the request, so nothing was sent"},
		{"failed", ErrFolderSuggestionCall, "Avery couldn’t complete the request with Codex"},
		{"unusable", ErrFolderSuggestionReply, "Avery didn’t return a usable folder proposal"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, chat := downloadsFixture(t)
			rows, _ := f.listAt(t)
			items := []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}
			f.h.folderSuggester = func(context.Context, string, string, FolderSuggestionInput) (FolderSuggestionAnswer, error) {
				answer := FolderSuggestionAnswer{Lead: "Avery", Provider: "Codex"}
				if tc.err == nil {
					answer.Choices = map[string]string{"Notes.txt": ""}
					answer.Reasons = map[string]string{"": "The name gives nothing to go on."}
				}
				return answer, tc.err
			}
			_, created := suggest(t, f, "r", items)
			draft := settled(t, f, created.ID)
			if draft.Lead != "Avery" || !slices.Equal(draft.Choices, []string{""}) || !slices.ContainsFunc(draft.Folders, func(f proposalFolderView) bool { return f.Name == "Albums" && f.Existing }) {
				t.Fatalf("unexpected draft: %+v", draft)
			}
			// An explicit stay is the lead's advice; no answer is not advice.
			if tc.err == nil && (draft.State != proposalReady || draft.Advice != "stay" || draft.Notice != "") {
				t.Fatalf("stay advice: %+v", draft)
			}
			if tc.err != nil && (draft.State != proposalUnavailable || draft.Advice != "" || !strings.Contains(draft.Notice, tc.want)) {
				t.Fatalf("no proposal: %+v", draft)
			}
			// Manual filing still works on the same draft.
			if out, edited := proposalCall(t, f, f.h.EditFolderProposal, draft.ID, map[string]any{"revision": draft.Revision, "choices": []string{"Albums"}}); out.Code != http.StatusOK || edited.Moves != 1 {
				t.Fatalf("manual choice: %d %+v", out.Code, edited)
			}
			turns := chat.all()
			if len(turns) != 2 || (tc.err != nil && !strings.Contains(turns[1].content, tc.want)) || (tc.err == nil && !strings.Contains(turns[1].content, "leave this file where it is in Downloads. The name gives nothing to go on.")) {
				t.Fatalf("turns: %+v", turns)
			}
		})
	}
}

func TestFolderProposalWithoutALeadOffersManualFilingOnly(t *testing.T) {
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
	chat := &recordedChat{}
	f.h.SetFolderProposalChat(chat)
	f.h.folderSuggester = func(context.Context, string, string, FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		t.Error("asked without a lead")
		return FolderSuggestionAnswer{}, nil
	}
	rows, _ := f.listAt(t)
	_, view := suggest(t, f, "r", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}})
	if view.State != proposalUnavailable || view.SessionID != "" || !strings.Contains(view.Notice, "No workspace lead") || len(chat.all()) != 0 {
		t.Fatalf("%+v, %d turns", view, len(chat.all()))
	}
}

// gate holds a model call until the test releases it.
type gate struct {
	started chan FolderSuggestionInput
	release chan FolderSuggestionAnswer
}

func newGate() *gate {
	return &gate{started: make(chan FolderSuggestionInput, 4), release: make(chan FolderSuggestionAnswer, 4)}
}

func (g *gate) ask(ctx context.Context, _, _ string, input FolderSuggestionInput) (FolderSuggestionAnswer, error) {
	g.started <- input
	select {
	case answer := <-g.release:
		return answer, nil
	case <-ctx.Done():
		return FolderSuggestionAnswer{}, ctx.Err()
	}
}

func readyProposal(t *testing.T, f *linkedOpenFixture, g *gate, rows map[string]linkedActions) folderProposalView {
	t.Helper()
	f.h.folderSuggester = g.ask
	_, created := suggest(t, f, "r", []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}})
	<-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Albums", "Notes.txt": "Notes"}}
	return settled(t, f, created.ID)
}

func TestFolderProposalRevisesFromTheConversationWithTheSameSelection(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := readyProposal(t, f, g, rows)
	out, revising := proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Only use existing folders"})
	if out.Code != http.StatusOK || revising.State != proposalRevising {
		t.Fatalf("revise: %d %+v", out.Code, revising)
	}
	input := <-g.started
	if !slices.Equal(input.Files, []FolderSuggestionFile{{"Song.rpp", ".rpp"}, {"Notes.txt", ".txt"}}) || input.Instruction != "Only use existing folders" ||
		input.Current["Song.rpp"] != "Albums" || input.Current["Notes.txt"] != "Notes" {
		t.Fatalf("revision input: %#v", input)
	}
	// Only one call at a time.
	if busy, _ := proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "again"}); busy.Code != http.StatusConflict {
		t.Fatalf("a second revision while revising: %d", busy.Code)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Albums", "Notes.txt": ""}}
	revised := settled(t, f, view.ID)
	if revised.State != proposalReady || revised.Revision != view.Revision+1 || !slices.Equal(revised.Choices, []string{"Albums", ""}) || revised.Moves != 1 || revised.Late {
		t.Fatalf("revised: %+v", revised)
	}
	turns := chat.all()
	if len(turns) != 4 || turns[2].role != "user" || turns[2].content != "Only use existing folders" || !strings.HasPrefix(turns[3].content, "Here’s the revised proposal") {
		t.Fatalf("turns: %+v", turns)
	}
}

func TestFolderProposalLateRevisionNeverReplacesNewerEdits(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := readyProposal(t, f, g, rows)
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Only use existing folders"})
	<-g.started
	// While the lead revises, the person leaves one file in Downloads in Files.
	out, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"", "Notes"}})
	if out.Code != http.StatusOK || edited.Revision != view.Revision+1 {
		t.Fatalf("edit while revising: %d %+v", out.Code, edited)
	}
	// A stale edit is refused with the current draft.
	if stale, current := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", "Albums"}}); stale.Code != http.StatusConflict || current.Revision != edited.Revision {
		t.Fatalf("stale edit: %d %+v", stale.Code, current)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Albums", "Notes.txt": "Albums"}}
	after := settled(t, f, view.ID)
	if !after.Late || after.Revision != edited.Revision || !slices.Equal(after.Choices, []string{"", "Notes"}) {
		t.Fatalf("a late reply replaced the edits: %+v", after)
	}
	if turns := chat.all(); !strings.Contains(turns[len(turns)-1].content, "kept your changes") {
		t.Fatalf("turns: %+v", turns)
	}
}

// The reply is posted to the conversation before the lead is asked. An edit
// made in Files in that moment is newer than the draft the lead revises.
func TestFolderProposalEditWhileTheReplyIsPostedIsKept(t *testing.T) {
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := readyProposal(t, f, g, rows)
	chat.mu.Lock()
	chat.duringRole = "user"
	chat.during = func(content string) {
		if content != "Only use existing folders" {
			t.Errorf("posted %q first", content)
		}
		if out, _ := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"", "Notes"}}); out.Code != http.StatusOK {
			t.Errorf("edit during the post: %d", out.Code)
		}
	}
	chat.mu.Unlock()
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Only use existing folders"})
	<-g.started
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "Albums", "Notes.txt": ""}}
	after := settled(t, f, view.ID)
	if !after.Late || !slices.Equal(after.Choices, []string{"", "Notes"}) {
		t.Fatalf("the revision replaced an edit made while the reply was posted: %+v", after)
	}
}

func TestFolderProposalCancelledIsHistory(t *testing.T) {
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	f.h.folderSuggester = g.ask
	_, created := suggest(t, f, "r", []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}})
	<-g.started
	out, cancelled := proposalCall(t, f, f.h.CancelFolderProposal, created.ID, map[string]any{})
	if out.Code != http.StatusOK || cancelled.State != proposalCancelled {
		t.Fatalf("cancel: %d %+v", out.Code, cancelled)
	}
	g.release <- FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Notes.txt": "Albums"}}
	time.Sleep(20 * time.Millisecond)
	_, after := proposalCall(t, f, f.h.GetFolderProposal, created.ID, nil)
	if after.State != proposalCancelled || after.Moves != 0 {
		t.Fatalf("an answer revived a cancelled proposal: %+v", after)
	}
	if edit, _ := proposalCall(t, f, f.h.EditFolderProposal, created.ID, map[string]any{"revision": after.Revision, "choices": []string{"Albums"}}); edit.Code != http.StatusConflict {
		t.Fatalf("edit after cancel: %d", edit.Code)
	}
	if apply, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, created.ID, map[string]any{"request_id": "a", "revision": after.Revision, "items": []moveItem{}}); apply.Code != http.StatusConflict {
		t.Fatalf("apply after cancel: %d", apply.Code)
	}
}

// Move applies only the draft both views show: an older revision, or
// originals other than the proposal's, are refused before anything moves.
// No move is made, so this holds on every platform.
func TestFolderProposalApplyRefusesAnOlderRevisionOrOtherOriginals(t *testing.T) {
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := readyProposal(t, f, newGate(), rows)
	_, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", ""}})
	fresh, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", fresh["Song.rpp"].MoveSelection}, {"Notes.txt", fresh["Notes.txt"].MoveSelection}}
	if stale, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": view.Revision, "items": items}); stale.Code != http.StatusConflict {
		t.Fatalf("apply of an older revision: %d", stale.Code)
	}
	if swapped, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": edited.Revision, "items": []moveItem{items[1], items[0]}}); swapped.Code != http.StatusConflict {
		t.Fatalf("apply with other originals: %d", swapped.Code)
	}
	_, after := proposalCall(t, f, f.h.GetFolderProposal, view.ID, nil)
	if after.State != proposalReady || after.Revision != edited.Revision || !exists(t, filepath.Join(f.root, "Song.rpp")) {
		t.Fatalf("a refused Move changed something: %+v", after)
	}
}

func TestFolderProposalAppliesTheSharedDraftAndReportsWhatMoved(t *testing.T) {
	requireMacMove(t)
	f, chat := downloadsFixture(t)
	rows, _ := f.listAt(t)
	g := newGate()
	view := readyProposal(t, f, g, rows)
	// Files leaves Notes.txt in Downloads, then moves with fresh selections.
	_, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", ""}})
	fresh, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", fresh["Song.rpp"].MoveSelection}, {"Notes.txt", fresh["Notes.txt"].MoveSelection}}
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": edited.Revision, "items": items})
	var answer struct {
		LinkedMoveAnswer
		Proposal folderProposalView `json:"proposal"`
	}
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &answer) != nil {
		t.Fatalf("apply: %d %s", out.Code, out.Body.String())
	}
	if answer.Moved != 1 || answer.Undo == nil || answer.Proposal.State != proposalCompleted || answer.Proposal.Outcome == nil || answer.Proposal.Outcome.Moved != 1 || answer.Proposal.Outcome.Stayed != 1 {
		t.Fatalf("answer: %+v", answer)
	}
	if !exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) || !exists(t, filepath.Join(f.root, "Notes.txt")) || exists(t, filepath.Join(f.root, "Notes")) {
		t.Fatal("the moves do not match the reviewed draft")
	}
	turns := chat.all()
	last := turns[len(turns)-1].content
	if !strings.Contains(last, "Files moved 1 file and left 1 file in Downloads") || !strings.Contains(last, "Song.rpp: Moved to “Albums”.") || !strings.Contains(last, "Notes.txt: Left in Downloads as reviewed.") {
		t.Fatalf("outcome turn: %q", last)
	}
	// The same Move again returns its record; a new one is refused.
	if again, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": edited.Revision, "items": items}); again.Code != http.StatusOK || len(chat.all()) != len(turns) {
		t.Fatalf("a repeated Move: %d", again.Code)
	}
	if twice, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-2", "revision": edited.Revision, "items": items}); twice.Code != http.StatusConflict {
		t.Fatalf("a completed proposal applied again: %d", twice.Code)
	}
}

// The proposal mints its destinations' selections at Move from the folders it
// saw when Files asked: a folder replaced under the same name is refused.
func TestFolderProposalNeverMovesIntoAFolderReplacedSinceReview(t *testing.T) {
	// Off the Mac nothing moves at all, which would pass without proving the
	// refusal.
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := readyProposal(t, f, newGate(), rows)
	_, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", ""}})
	if err := os.Rename(filepath.Join(f.root, "Albums"), filepath.Join(f.root, "Albums old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(f.root, "Albums"), 0o700); err != nil {
		t.Fatal(err)
	}
	fresh, _ := f.listAt(t)
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a", "revision": edited.Revision,
		"items": []moveItem{{"Song.rpp", fresh["Song.rpp"].MoveSelection}, {"Notes.txt", fresh["Notes.txt"].MoveSelection}}})
	var answer LinkedMoveAnswer
	decodeAnswer(t, out, &answer)
	if answer.Moved != 0 || !exists(t, filepath.Join(f.root, "Song.rpp")) || exists(t, filepath.Join(f.root, "Albums", "Song.rpp")) {
		t.Fatalf("moved into a replaced folder: %+v", answer)
	}
}

func TestFolderProposalExpiresIntoHistory(t *testing.T) {
	f, _ := downloadsFixture(t)
	rows, _ := f.listAt(t)
	view := readyProposal(t, f, newGate(), rows)
	f.h.proposals.mu.Lock()
	f.h.proposals.byID[view.ID].view.ExpiresAt = time.Now().Add(-time.Second)
	f.h.proposals.mu.Unlock()
	_, expired := proposalCall(t, f, f.h.GetFolderProposal, view.ID, nil)
	if expired.State != proposalExpired {
		t.Fatalf("%+v", expired)
	}
	if apply, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a", "revision": expired.Revision, "items": []moveItem{}}); apply.Code != http.StatusConflict {
		t.Fatalf("apply after expiry: %d", apply.Code)
	}
}
