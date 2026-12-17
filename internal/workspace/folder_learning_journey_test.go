package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// recordingLead is a fixture lead: it records the exact input of every ask and
// answers with the next scripted choices.
type recordingLead struct {
	mu      sync.Mutex
	inputs  []FolderSuggestionInput
	answers []map[string]string
}

func (l *recordingLead) ask(_ context.Context, _, _ string, input FolderSuggestionInput) (FolderSuggestionAnswer, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.inputs = append(l.inputs, input)
	choices := map[string]string{}
	if len(l.answers) > 0 {
		choices, l.answers = l.answers[0], l.answers[1:]
	}
	for _, f := range input.Files {
		if _, ok := choices[f.Name]; !ok {
			choices[f.Name] = ""
		}
	}
	return FolderSuggestionAnswer{Lead: "Avery", Choices: choices}, nil
}

func (l *recordingLead) last(t *testing.T) string {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.inputs) == 0 {
		t.Fatal("the lead was never asked")
	}
	data, err := json.Marshal(l.inputs[len(l.inputs)-1])
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// waitForCalls waits for a Files ask, which runs detached from its request.
func waitForCalls(t *testing.T, l *recordingLead, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for l.calls() < n {
		if time.Now().After(deadline) {
			t.Fatalf("%d asks, want %d", l.calls(), n)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (l *recordingLead) calls() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.inputs)
}

// approveRule gives the fixture's workspace one approved rule.
func approveRule(t *testing.T, f *linkedOpenFixture, text string) {
	t.Helper()
	SetRuleApprovals(NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { SetRuleApprovals(nil) })
	memory := NewMemoryStore(f.store)
	view, err := memory.RuleView(f.id)
	if err != nil {
		t.Fatal(err)
	}
	if err := memory.AddRule(f.id, view.Revision, text); err != nil {
		t.Fatal(err)
	}
}

func (f *linkedOpenFixture) learnedNow(t *testing.T) learnedFolder {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := ws.GetDirectoryReference("project")
	if err != nil {
		t.Fatal(err)
	}
	_, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		t.Fatal(err)
	}
	l, err := f.h.linkedMoves.learned(*ref, rootID)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func (f *linkedOpenFixture) applyProposal(t *testing.T, view folderProposalView, request string) LinkedMoveAnswer {
	t.Helper()
	fresh, _ := f.listAt(t)
	var items []moveItem
	for _, p := range view.Paths {
		items = append(items, moveItem{p, fresh[p].MoveSelection})
	}
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": request, "revision": view.Revision, "items": items})
	var answer LinkedMoveAnswer
	decodeAnswer(t, out, &answer)
	return answer
}

func (f *linkedOpenFixture) proposalFor(t *testing.T, request string, names ...string) folderProposalView {
	t.Helper()
	rows, _ := f.listAt(t)
	var items []moveItem
	for _, name := range names {
		items = append(items, moveItem{name, rows[name].MoveSelection})
	}
	out, created := suggest(t, f, request, items)
	if out.Code != http.StatusOK {
		t.Fatalf("suggest: %d %s", out.Code, out.Body.String())
	}
	return settled(t, f, created.ID)
}

// A confirmed Files review reaches the lead's next ask as examples beside the
// workspace's rules, the changed one first; the outcomes are counted against
// the answer the proposal kept; Undo takes them all back.
func TestFilesReviewTeachesTheNextAskAndUndoForgets(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	approveRule(t, f, "Put finished songs in Albums.")
	lead := &recordingLead{answers: []map[string]string{{"Song.rpp": "Albums", "Notes.txt": "Notes", "Song.als": "Albums"}}}
	f.h.folderSuggester = lead.ask

	// The first ask carries the rule and nothing learned yet.
	view := f.proposalFor(t, "r-1", "Song.rpp", "Notes.txt", "Song.als")
	if got := lead.last(t); got != `{"files":[{"name":"Song.rpp","type":".rpp"},{"name":"Notes.txt","type":".txt"},{"name":"Song.als","type":".als"}],"existing_folders":["Albums","Bundle.rpp"],"rules":["Put finished songs in Albums."]}` {
		t.Fatalf("first ask: %s", got)
	}
	if view.Shared == nil || view.Shared.Examples != 0 || view.Shared.Rules != 1 || view.Shared.Text != "Also sent: 1 rule." {
		t.Fatalf("shared: %+v", view.Shared)
	}
	// The person keeps one answer, changes one and leaves one in place. The
	// page's edit changes only their choice, never the lead's answer.
	out, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", "Albums", ""}})
	if out.Code != http.StatusOK {
		t.Fatalf("edit: %d", out.Code)
	}
	if answer := f.applyProposal(t, edited, "a-1"); answer.Moved != 2 {
		t.Fatalf("moved %+v", answer)
	}
	learned := f.learnedNow(t)
	results := []string{}
	for _, o := range learned.Outcomes {
		results = append(results, o.Result)
	}
	if !slices.Equal(results, []string{outcomeKept, outcomeChanged, outcomeLeft}) || len(learned.Examples) != 2 {
		t.Fatalf("learned %+v", learned)
	}

	// The next ask carries both examples, the changed one first, and still
	// only folders it lists today.
	view = f.proposalFor(t, "r-2", "Alternate.RPP")
	if got := lead.last(t); got != `{"files":[{"name":"Alternate.RPP","type":".rpp"}],"existing_folders":["Albums","Bundle.rpp"],"rules":["Put finished songs in Albums."],"examples":[{"name":"Notes.txt","type":".txt","folder":"Albums","changed":true},{"name":"Song.rpp","type":".rpp","folder":"Albums","changed":false}]}` {
		t.Fatalf("second ask: %s", got)
	}
	if view.Shared == nil || view.Shared.Text != "Also sent: 2 earlier decisions from this folder and 1 rule." {
		t.Fatalf("shared: %+v", view.Shared)
	}
	// A reply carries the same rules and examples.
	proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": "Only use existing folders"})
	settled(t, f, view.ID)
	var revision FolderSuggestionInput
	if err := json.Unmarshal([]byte(lead.last(t)), &revision); err != nil || len(revision.Examples) != 2 || len(revision.Rules) != 1 || revision.Instruction == "" {
		t.Fatalf("revision: %s", lead.last(t))
	}

	// Undo the review: its examples and outcomes go in the same write.
	record, found, err := f.h.linkedMoves.Get(f.projectRef(t))
	if err != nil || !found {
		t.Fatal("no record")
	}
	if out, _ := undo(t, f, record.ID); out.Code != http.StatusOK {
		t.Fatalf("undo: %d %s", out.Code, out.Body.String())
	}
	if l := f.learnedNow(t); len(l.Examples) != 0 || len(l.Outcomes) != 0 {
		t.Fatalf("undo kept %+v", l)
	}
	f.proposalFor(t, "r-3", "Song.rpp")
	if got := lead.last(t); got != `{"files":[{"name":"Song.rpp","type":".rpp"}],"existing_folders":["Albums","Bundle.rpp"],"rules":["Put finished songs in Albums."]}` {
		t.Fatalf("after undo: %s", got)
	}
}

func (f *linkedOpenFixture) projectRef(t *testing.T) DirectoryReference {
	t.Helper()
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := ws.GetDirectoryReference("project")
	if err != nil {
		t.Fatal(err)
	}
	return *ref
}

// With no lead, a review still leaves examples (unanswered) and no outcome;
// a name that looks like a secret is never stored; with nothing learned and no
// rules, an ask is exactly today's.
func TestManualFilesReviewTeachesWithoutCounting(t *testing.T) {
	requireMacMove(t)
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
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	putDownload(t, filepath.Join(f.root, "sk-abcdefghijklmnop.txt"), "key")
	view := f.proposalFor(t, "r-1", "Notes.txt", "sk-abcdefghijklmnop.txt")
	if view.State != proposalUnavailable || view.Shared != nil {
		t.Fatalf("%+v", view)
	}
	_, edited := proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": []string{"Albums", "Albums"}})
	if answer := f.applyProposal(t, edited, "a-1"); answer.Moved != 2 {
		t.Fatalf("moved %+v", answer)
	}
	l := f.learnedNow(t)
	if len(l.Outcomes) != 0 || len(l.Examples) != 1 || l.Examples[0].Name != "Notes.txt" || l.Examples[0].Answered || l.Examples[0].Changed {
		t.Fatalf("learned %+v", l)
	}
}

// The Inbox compares Confirm batch with the answer the server kept, lists
// exactly what an ask will send, refuses an ask whose lists changed, and an
// Undo takes back what the batch taught.
func TestInboxTeachesFromTheKeptAnswer(t *testing.T) {
	requireMacMove(t)
	f, docs, _ := mailroomFixture(t)
	lead := &recordingLead{answers: []map[string]string{{"Notes.txt": "Documents/Music/Demos", "Alternate.RPP": "Documents/Contracts", "Song.rpp": "Documents/Receipts"}}}
	f.h.SetFolderSuggester(lead.ask)
	scope := []string{"documents"}
	var dest []inboxDestination
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	rows, _ := f.listAt(t)
	pick := func(names ...string) []inboxChoice {
		var out []inboxChoice
		for _, n := range names {
			out = append(out, inboxChoice{linkedMoveBodyItem: linkedMoveBodyItem{n, rows[n].MoveSelection}})
		}
		return out
	}
	items := pick("Notes.txt", "Alternate.RPP", "Song.rpp", "Song.als")
	var share inboxShare
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: items}, &share)
	if len(share.Examples) != 0 || len(share.Rules) != 0 {
		t.Fatalf("share %+v", share)
	}
	var answer struct {
		Suggestions []inboxSuggestion `json:"suggestions"`
		AnswerID    string            `json:"answer_id"`
	}
	f.inbox(t, inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: items}, &answer)
	if answer.AnswerID == "" || len(answer.Suggestions) != 4 {
		t.Fatalf("answer %+v", answer)
	}
	byFolder := map[string]inboxDestination{}
	for _, d := range dest {
		byFolder[d.Folder] = d
	}
	// Kept as answered, Trash instead, Keep here instead, Decide later.
	demos := byFolder["Music/Demos"]
	items[0].Decision, items[0].Into, items[0].Folder, items[0].Destination = "move", demos.Into, demos.Folder, demos.Selection
	items[1].Decision = "trash"
	items[2].Decision = "keep"
	items[3].Decision = "later"
	req := f.inboxPreview(t, items...)
	req.AnswerID = answer.AnswerID
	var receipt inboxReceipt
	f.inbox(t, req, &receipt)
	if receipt.Outcomes[0].Result != "moved" || receipt.Outcomes[2].Result != "kept" {
		t.Fatalf("receipt %+v", receipt)
	}
	l := f.learnedNow(t)
	results := []string{}
	for _, o := range l.Outcomes {
		results = append(results, o.Result)
	}
	if !slices.Equal(results, []string{outcomeKept, outcomeChanged, outcomeLeft}) || len(l.Examples) != 2 {
		t.Fatalf("learned %+v", l)
	}
	// The same confirm again is a replay: nothing is counted twice.
	f.inbox(t, req, &receipt)
	if n := len(f.learnedNow(t).Outcomes); n != 3 {
		t.Fatalf("a replay counted again: %d", n)
	}

	// The next ask's list is exactly what it carries; an ask that sends an
	// older list is refused and nothing reaches the lead.
	next := pick("Song.als")
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: next}, &share)
	want := []FolderSuggestionExample{{Name: "Song.rpp", Type: ".rpp", Folder: "", Changed: true}, {Name: "Notes.txt", Type: ".txt", Folder: "Documents/Music/Demos"}}
	if !slices.Equal(share.Examples, want) {
		t.Fatalf("share %+v", share.Examples)
	}
	calls := lead.calls()
	if out, _ := proposalCall(t, f, f.h.DownloadBatch, "", inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: next}); out.Code != http.StatusConflict || lead.calls() != calls {
		t.Fatalf("an ask without the listed decisions: %d", out.Code)
	}
	f.inbox(t, inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: next, Examples: share.Examples, Rules: share.Rules}, &answer)
	if got := lead.last(t); got != `{"files":[{"name":"Song.als","type":".als"}],"existing_folders":["Documents","Documents/Contracts","Documents/Music","Documents/Receipts","Documents/Music/Demos","Documents/Music/Stems"],"inbox_roots":["Documents"],"examples":[{"name":"Song.rpp","type":".rpp","folder":"","changed":true},{"name":"Notes.txt","type":".txt","folder":"Documents/Music/Demos","changed":false}]}` {
		t.Fatalf("ask: %s", got)
	}

	// The same examples in Files' own labels: inside Documents the folder is
	// written as Documents lists it; beside the files it cannot be written.
	rows, _ = f.listAt(t)
	if out, _ := suggestIn(t, f, "r-in", "documents", []moveItem{{"Song.als", rows["Song.als"].MoveSelection}}); out.Code != http.StatusOK {
		t.Fatalf("suggest in Documents: %d", out.Code)
	}
	waitForCalls(t, lead, calls+2)
	if got := lead.last(t); got != `{"files":[{"name":"Song.als","type":".als"}],"chosen_folder":"Documents","existing_folders":["Contracts","Music","Receipts","Music/Demos","Music/Stems"],"examples":[{"name":"Song.rpp","type":".rpp","folder":"","changed":true},{"name":"Notes.txt","type":".txt","folder":"Music/Demos","changed":false}]}` {
		t.Fatalf("Files ask in Documents: %s", got)
	}
	if out, _ := suggest(t, f, "r-beside", []moveItem{{"Song.als", rows["Song.als"].MoveSelection}}); out.Code != http.StatusOK {
		t.Fatalf("suggest beside: %d", out.Code)
	}
	waitForCalls(t, lead, calls+3)
	if got := lead.last(t); got != `{"files":[{"name":"Song.als","type":".als"}],"existing_folders":["Albums","Bundle.rpp"],"examples":[{"name":"Song.rpp","type":".rpp","folder":"","changed":true}]}` {
		t.Fatalf("Files ask beside the files: %s", got)
	}

	// A Documents link that now points at another folder no longer names the
	// example's destination, even with the same folders inside.
	moved := t.TempDir()
	if err := os.MkdirAll(filepath.Join(moved, "Music", "Demos"), 0o700); err != nil {
		t.Fatal(err)
	}
	f.unlink(t, "documents")
	f.link(t, "documents", "Documents", moved)
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: next}, &share)
	if !slices.Equal(share.Examples, want[:1]) {
		t.Fatalf("an example for a re-pointed folder: %+v", share.Examples)
	}
	f.unlink(t, "documents")
	f.link(t, "documents", "Documents", docs)

	// Undo the batch: what it taught goes with it.
	f.inbox(t, inboxRequest{Action: "undo", ID: req.ID}, &receipt)
	if l := f.learnedNow(t); len(l.Examples) != 0 || len(l.Outcomes) != 0 {
		t.Fatalf("undo kept %+v", l)
	}
}

// A confirm after its answer expired moves the files and records examples,
// and adds nothing to the tally; so does a confirm with an unknown id.
func TestInboxExpiredAnswerStillTeachesButIsNotCounted(t *testing.T) {
	requireMacMove(t)
	for _, scenario := range []string{"expired", "unknown"} {
		t.Run(scenario, func(t *testing.T) {
			f, docs, _ := mailroomFixture(t)
			f.h.SetFolderSuggester((&recordingLead{answers: []map[string]string{{"Notes.txt": "Documents/Contracts"}}}).ask)
			scope := []string{"documents"}
			var dest []inboxDestination
			f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
			rows, _ := f.listAt(t)
			items := []inboxChoice{{linkedMoveBodyItem: linkedMoveBodyItem{"Notes.txt", rows["Notes.txt"].MoveSelection}}}
			var answer struct {
				AnswerID string `json:"answer_id"`
			}
			f.inbox(t, inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: items}, &answer)
			if scenario == "expired" {
				f.h.inboxAnswers.mu.Lock()
				a := f.h.inboxAnswers.byID[answer.AnswerID]
				a.expires = time.Now().Add(-time.Second)
				f.h.inboxAnswers.byID[answer.AnswerID] = a
				f.h.inboxAnswers.mu.Unlock()
			} else {
				answer.AnswerID = "not-an-answer"
			}
			var contracts inboxDestination
			for _, d := range dest {
				if d.Folder == "Contracts" {
					contracts = d
				}
			}
			items[0].Decision, items[0].Into, items[0].Folder, items[0].Destination = "move", contracts.Into, contracts.Folder, contracts.Selection
			req := f.inboxPreview(t, items...)
			req.AnswerID = answer.AnswerID
			var receipt inboxReceipt
			f.inbox(t, req, &receipt)
			l := f.learnedNow(t)
			if receipt.Outcomes[0].Result != "moved" || !exists(t, filepath.Join(docs, "Contracts", "Notes.txt")) || len(l.Outcomes) != 0 || len(l.Examples) != 1 || l.Examples[0].Answered {
				t.Fatalf("%+v %+v", receipt, l)
			}
		})
	}
}

// Learned in Downloads: Forget and Forget all never move a file; switching
// learning off stops recording and sending examples at once and leaves rules
// alone; switching it on again sends what was kept.
func TestLearnedInDownloadsForgetsAndSwitchesOff(t *testing.T) {
	requireMacMove(t)
	f, docs, _ := mailroomFixture(t)
	approveRule(t, f, "Never file receipts in Contracts.")
	scope := []string{"documents"}
	var dest []inboxDestination
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	var contracts inboxDestination
	for _, d := range dest {
		if d.Folder == "Contracts" {
			contracts = d
		}
	}
	batch := func(move, keep string) {
		t.Helper()
		f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
		for _, d := range dest {
			if d.Folder == "Contracts" {
				contracts = d
			}
		}
		rows, _ := f.listAt(t)
		items := []inboxChoice{
			{linkedMoveBodyItem: linkedMoveBodyItem{move, rows[move].MoveSelection}, Decision: "move", Into: contracts.Into, Folder: contracts.Folder, Destination: contracts.Selection},
			{linkedMoveBodyItem: linkedMoveBodyItem{keep, rows[keep].MoveSelection}, Decision: "keep"},
		}
		var receipt inboxReceipt
		f.inbox(t, f.inboxPreview(t, items...), &receipt)
	}
	batch("Notes.txt", "Song.rpp")
	var view learnedView
	f.inbox(t, inboxRequest{Action: "learned"}, &view)
	if !view.On || len(view.Examples) != 2 || !slices.Equal(view.Rules, []string{"Never file receipts in Contracts."}) || view.Tally.Line != "" {
		t.Fatalf("learned %+v", view)
	}
	if view.Examples[0].Name != "Song.rpp" || view.Examples[0].Destination != "Kept in Downloads" || view.Examples[1].Destination != "Documents / Contracts" {
		t.Fatalf("rows %+v", view.Examples)
	}
	f.inbox(t, inboxRequest{Action: "forget", Example: view.Examples[1].ID}, &view)
	if len(view.Examples) != 1 || !exists(t, filepath.Join(docs, "Contracts", "Notes.txt")) {
		t.Fatalf("forget %+v", view)
	}
	off := false
	f.inbox(t, inboxRequest{Action: "learning", On: &off}, &view)
	rows, _ := f.listAt(t)
	next := []inboxChoice{{linkedMoveBodyItem: linkedMoveBodyItem{"Song.als", rows["Song.als"].MoveSelection}}}
	var share inboxShare
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: next}, &share)
	if view.On || len(share.Examples) != 0 || len(share.Rules) != 1 {
		t.Fatalf("off: %+v %+v", view, share)
	}
	batch("Alternate.RPP", "Song.als")
	if l := f.learnedNow(t); len(l.Examples) != 1 {
		t.Fatalf("recorded while off: %+v", l.Examples)
	}
	// On again: what was kept is sent again (Song.als is reviewed now, so the
	// ask is about another file).
	on := true
	f.inbox(t, inboxRequest{Action: "learning", On: &on}, &view)
	rows, _ = f.listAt(t)
	other := []inboxChoice{{linkedMoveBodyItem: linkedMoveBodyItem{"Beat.flp", rows["Beat.flp"].MoveSelection}}}
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: other}, &share)
	if len(share.Examples) != 1 || share.Examples[0].Name != "Song.rpp" {
		t.Fatalf("on again: %+v", share.Examples)
	}
	f.inbox(t, inboxRequest{Action: "forget-all"}, &view)
	if len(view.Examples) != 0 || !view.On || !exists(t, filepath.Join(docs, "Contracts", "Alternate.RPP")) {
		t.Fatalf("forget all %+v", view)
	}
}

// A reply carries the same examples less any forgotten since, and none once
// learning is off; the review's result carries the tally once it has 5.
func TestFilesReplyAndResultFollowLearnedInDownloads(t *testing.T) {
	requireMacMove(t)
	f, _ := downloadsFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	ref := f.projectRef(t)
	_, rootID, err := openLinkedRoot(ref.Path)
	if err != nil {
		t.Fatal(err)
	}
	into := intoLink(ref, rootID)
	if err := f.h.linkedMoves.changeLearned(ref, rootID, func(l *learnedFolder) {
		l.learn("earlier", learnedAt(1), &learnedMove{
			examples: []folderExample{{Name: "Song v1.rpp", Type: ".rpp", Into: into, Folder: "Albums"}, {Name: "Mix.als", Type: ".als", Into: into, Folder: "Albums", Changed: true}},
			outcomes: []string{outcomeKept, outcomeKept, outcomeChanged, outcomeLeft},
		})
	}); err != nil {
		t.Fatal(err)
	}
	lead := &recordingLead{answers: []map[string]string{{"Song.rpp": "Albums"}, {"Song.rpp": "Albums"}, {"Song.rpp": "Albums"}}}
	f.h.folderSuggester = lead.ask
	view := f.proposalFor(t, "r-1", "Song.rpp")
	if view.Shared == nil || view.Shared.Examples != 2 {
		t.Fatalf("shared %+v", view.Shared)
	}
	var learned learnedView
	f.inbox(t, inboxRequest{Action: "learned"}, &learned)
	f.inbox(t, inboxRequest{Action: "forget", Example: learned.Examples[0].ID}, &learned) // Mix.als, the newest
	reply := func(v folderProposalView) folderProposalView {
		t.Helper()
		if out, _ := proposalCall(t, f, f.h.ReviseFolderProposal, v.ID, map[string]any{"revision": v.Revision, "instruction": "Only use existing folders"}); out.Code != http.StatusOK {
			t.Fatalf("reply: %d %s", out.Code, out.Body.String())
		}
		return settled(t, f, v.ID)
	}
	view = reply(view)
	var input FolderSuggestionInput
	if err := json.Unmarshal([]byte(lead.last(t)), &input); err != nil || len(input.Examples) != 1 || input.Examples[0].Name != "Song v1.rpp" || view.Shared == nil || view.Shared.Examples != 1 {
		t.Fatalf("after forget: %s %+v", lead.last(t), view.Shared)
	}
	off := false
	f.inbox(t, inboxRequest{Action: "learning", On: &off}, &learned)
	view = reply(view)
	var after FolderSuggestionInput
	if err := json.Unmarshal([]byte(lead.last(t)), &after); err != nil || len(after.Examples) != 0 || view.Shared != nil {
		t.Fatalf("after off: %s %+v", lead.last(t), view.Shared)
	}
	// The fifth outcome: the lead's answer kept.
	fresh, _ := f.listAt(t)
	out, _ := proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-1", "revision": view.Revision, "items": []moveItem{{"Song.rpp", fresh["Song.rpp"].MoveSelection}}})
	var answer struct {
		Moved   int            `json:"moved"`
		Learned *learnedResult `json:"learned"`
	}
	decodeAnswer(t, out, &answer)
	if answer.Moved != 1 || answer.Learned == nil || answer.Learned.Tally.Line != "Last 5 suggestions: 3 kept, 1 changed, 1 left in place." {
		t.Fatalf("result %+v", answer.Learned)
	}
}

type reviewResult struct {
	Moved   int            `json:"moved"`
	MoveID  string         `json:"move_id"`
	Learned *learnedResult `json:"learned"`
}

// reviewIn asks for folders in Documents for names, lets the person choose
// choices, and applies them.
func reviewIn(t *testing.T, f *linkedOpenFixture, lead *recordingLead, request string, names []string, choices []string, reply string) reviewResult {
	t.Helper()
	f.h.folderSuggester = lead.ask
	rows, _ := f.listAt(t)
	var items []moveItem
	for _, n := range names {
		items = append(items, moveItem{n, rows[n].MoveSelection})
	}
	out, created := suggestIn(t, f, request, "documents", items)
	if out.Code != http.StatusOK {
		t.Fatalf("suggest: %d %s", out.Code, out.Body.String())
	}
	view := settled(t, f, created.ID)
	if reply != "" {
		if out, _ := proposalCall(t, f, f.h.ReviseFolderProposal, view.ID, map[string]any{"revision": view.Revision, "instruction": reply}); out.Code != http.StatusOK {
			t.Fatalf("reply: %d", out.Code)
		}
		view = settled(t, f, view.ID)
	}
	if choices != nil {
		var edited folderProposalView
		if out, edited = proposalCall(t, f, f.h.EditFolderProposal, view.ID, map[string]any{"revision": view.Revision, "choices": choices}); out.Code != http.StatusOK {
			t.Fatalf("edit: %d %s", out.Code, out.Body.String())
		}
		view = edited
	}
	fresh, _ := f.listAt(t)
	items = nil
	for _, n := range names {
		items = append(items, moveItem{n, fresh[n].MoveSelection})
	}
	out, _ = proposalCall(t, f, f.h.ApplyFolderProposalDraft, view.ID, map[string]any{"request_id": "a-" + request, "revision": view.Revision, "items": items})
	var result reviewResult
	decodeAnswer(t, out, &result)
	return result
}

// The same correction made twice is offered once as a rule, under the
// result and in Memory's suggested rules. Only accepting it makes a rule,
// and only then does an ask carry it.
func TestCorrectedTwiceIsOfferedAsARule(t *testing.T) {
	requireMacMove(t)
	f, _, _ := mailroomFixture(t)
	approveRule(t, f, "Keep installers where they are.")
	for _, name := range []string{"hotel-receipt.pdf", "hotel-receipt-april.pdf", "hotel-receipt-may.pdf"} {
		putDownload(t, filepath.Join(f.root, name), name)
	}
	lead := &recordingLead{answers: []map[string]string{{"hotel-receipt.pdf": "Contracts", "hotel-receipt-april.pdf": "Contracts"}}}
	result := reviewIn(t, f, lead, "r-1", []string{"hotel-receipt.pdf", "hotel-receipt-april.pdf"}, []string{"Receipts", "Receipts"}, "")
	want := "Put files whose names start with “hotel receipt” in “Documents / Receipts”."
	if result.Moved != 2 || result.Learned == nil || result.Learned.Offer == nil || result.Learned.Offer.Text != want {
		t.Fatalf("offer %+v", result.Learned)
	}
	memory := NewMemoryStore(f.store)
	waiting, err := memory.RuleProposals(f.id)
	if err != nil || len(waiting) != 1 || waiting[0].Source != ProposalFromFolderSuggestions || waiting[0].SourceID != result.MoveID || waiting[0].ID != result.Learned.Offer.ID {
		t.Fatalf("queue %+v %v", waiting, err)
	}
	// Waiting, it changes no suggestion: the next ask's rules are only the
	// approved one.
	f.h.folderSuggester = lead.ask
	rows, _ := f.listAt(t)
	suggestIn(t, f, "r-2", "documents", []moveItem{{"hotel-receipt-may.pdf", rows["hotel-receipt-may.pdf"].MoveSelection}})
	waitForCalls(t, lead, 2)
	var input FolderSuggestionInput
	if err := json.Unmarshal([]byte(lead.last(t)), &input); err != nil || !slices.Equal(input.Rules, []string{"Keep installers where they are."}) || len(input.Examples) != 2 || !input.Examples[0].Changed {
		t.Fatalf("ask with a waiting offer: %s", lead.last(t))
	}
	view, _ := memory.RuleView(f.id)
	if err := memory.AcceptRuleProposals(f.id, view.Revision, "", "", []string{result.Learned.Offer.ID}, nil); err != nil {
		t.Fatal(err)
	}
	if rules, _ := memory.ApprovedRules(f.id); !slices.Contains(rules, want) {
		t.Fatalf("not a rule: %q", rules)
	}
	// The same correction again offers nothing: that rule exists.
	lead.answers = []map[string]string{{"hotel-receipt-may.pdf": "Contracts"}}
	again := reviewIn(t, f, lead, "r-3", []string{"hotel-receipt-may.pdf"}, []string{"Receipts"}, "")
	if again.Learned != nil && again.Learned.Offer != nil {
		t.Fatalf("offered an existing rule: %+v", again.Learned)
	}
}

// A reply the person gave a proposal they then moved files from is offered,
// in their words; a long reply, a dismissed one, a full queue, a workspace
// with 20 rules and learning switched off offer nothing.
func TestReplyIsOfferedAsARule(t *testing.T) {
	requireMacMove(t)
	for _, scenario := range []string{"offered", "too long", "dismissed", "queue full", "20 rules", "learning off", "nothing moved"} {
		t.Run(scenario, func(t *testing.T) {
			f, _, _ := mailroomFixture(t)
			approveRule(t, f, "Keep installers where they are.")
			memory := NewMemoryStore(f.store)
			reply := "Only use existing folders."
			switch scenario {
			case "too long":
				reply = strings.Repeat("Only use existing folders. ", 12)
			case "dismissed":
				p, err := memory.ProposeRule(f.id, ProposalFromFolderSuggestions, "earlier", RuleDraft{Text: reply, Reason: "r"})
				if err != nil || memory.DismissRuleProposal(f.id, p.ID) != nil {
					t.Fatal(err)
				}
			case "queue full":
				for i := range MaxPendingRules {
					if _, err := memory.ProposeRule(f.id, ProposalFromAgent, "", RuleDraft{Text: fmt.Sprintf("Waiting rule %d.", i), Reason: "r"}); err != nil {
						t.Fatal(err)
					}
				}
			case "20 rules":
				for i := range MaxWorkspaceRules - 1 {
					view, _ := memory.RuleView(f.id)
					if err := memory.AddRule(f.id, view.Revision, fmt.Sprintf("Rule number %d.", i)); err != nil {
						t.Fatal(err)
					}
				}
			case "learning off":
				off := false
				var view learnedView
				f.inbox(t, inboxRequest{Action: "learning", On: &off}, &view)
			}
			choice := "Receipts"
			if scenario == "nothing moved" {
				choice = ""
			}
			lead := &recordingLead{answers: []map[string]string{{"Notes.txt": "Contracts"}, {"Notes.txt": "Receipts"}}}
			result := reviewIn(t, f, lead, "r", []string{"Notes.txt"}, []string{choice}, reply)
			offered := result.Learned != nil && result.Learned.Offer != nil
			if offered != (scenario == "offered") {
				t.Fatalf("offered %v: %+v", offered, result.Learned)
			}
			if offered && (result.Learned.Offer.Text != reply || result.Learned.Offer.Reason != replyOfferReason) {
				t.Fatalf("offer %+v", result.Learned.Offer)
			}
		})
	}
}

// Two changed choices to one destination in one Inbox batch are offered as
// a rule on the receipt.
func TestInboxCorrectedTwiceIsOfferedOnTheReceipt(t *testing.T) {
	requireMacMove(t)
	f, _, _ := mailroomFixture(t)
	approveRule(t, f, "Keep installers where they are.")
	for _, name := range []string{"scan-invoice-01.pdf", "scan-invoice-02.pdf"} {
		putDownload(t, filepath.Join(f.root, name), name)
	}
	lead := &recordingLead{answers: []map[string]string{{"scan-invoice-01.pdf": "Documents/Contracts", "scan-invoice-02.pdf": "Documents/Contracts"}}}
	f.h.SetFolderSuggester(lead.ask)
	scope := []string{"documents"}
	var dest []inboxDestination
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	rows, _ := f.listAt(t)
	items := []inboxChoice{
		{linkedMoveBodyItem: linkedMoveBodyItem{"scan-invoice-01.pdf", rows["scan-invoice-01.pdf"].MoveSelection}},
		{linkedMoveBodyItem: linkedMoveBodyItem{"scan-invoice-02.pdf", rows["scan-invoice-02.pdf"].MoveSelection}},
	}
	var answer struct {
		AnswerID string `json:"answer_id"`
	}
	var share inboxShare
	f.inbox(t, inboxRequest{Action: "share", Scope: scope, Approved: dest, Items: items}, &share)
	f.inbox(t, inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: items, Examples: share.Examples, Rules: share.Rules}, &answer)
	for _, d := range dest {
		if d.Folder == "Receipts" {
			for i := range items {
				items[i].Decision, items[i].Into, items[i].Folder, items[i].Destination = "move", d.Into, d.Folder, d.Selection
			}
		}
	}
	req := f.inboxPreview(t, items...)
	req.AnswerID = answer.AnswerID
	var receipt inboxReceipt
	f.inbox(t, req, &receipt)
	if receipt.Offer == nil || receipt.Offer.Text != "Put files whose names start with “scan invoice” in “Documents / Receipts”." {
		t.Fatalf("receipt %+v", receipt)
	}
	// A replay returns the receipt and offers nothing again.
	var replay inboxReceipt
	f.inbox(t, req, &replay)
	if replay.ID != receipt.ID || replay.Offer != nil {
		t.Fatalf("offered twice: %+v", replay.Offer)
	}
}
