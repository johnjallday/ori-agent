package workspace

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func (f *linkedOpenFixture) inbox(t *testing.T, req inboxRequest, answer any) {
	t.Helper()
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
	decodeAnswer(t, out, answer)
}
func (f *linkedOpenFixture) inboxPreview(t *testing.T, items ...inboxChoice) inboxRequest {
	t.Helper()
	req := inboxRequest{Action: "preview", ID: uuid.NewString(), Items: items}
	var p struct {
		Confirmation string `json:"confirmation"`
	}
	f.inbox(t, req, &p)
	if p.Confirmation == "" {
		t.Fatal("missing preview")
	}
	req.Confirmation = p.Confirmation
	req.Action = "confirm"
	return req
}
func (f *linkedOpenFixture) inboxChoices(t *testing.T) []inboxChoice {
	t.Helper()
	rows, _ := f.listAt(t)
	var dest []inboxDestination
	f.inbox(t, inboxRequest{Action: "destinations", Scope: []string{"documents"}}, &dest)
	var choices []inboxChoice
	for i, name := range []string{"Notes.txt", "Alternate.RPP", "Song.rpp", "Song.als"} {
		choices = append(choices, inboxChoice{linkedMoveBodyItem: linkedMoveBodyItem{name, rows[name].MoveSelection}, Decision: []string{"move", "trash", "keep", "later"}[i]})
	}
	choices[0].Into = "documents"
	choices[0].Destination = dest[0].Selection
	return choices
}
func putDownload(t *testing.T, filename, s string) {
	t.Helper()
	if err := os.WriteFile(filename, []byte(s), 0600); err != nil {
		t.Fatal(err)
	}
}
func TestInboxMixedBatchReloadUndoAndReplay(t *testing.T) {
	requireMacMove(t)
	home := t.TempDir()
	f, docs, _ := mailroomFixture(t)
	t.Setenv("HOME", home)
	trash := filepath.Join(home, ".Trash")
	if err := os.Mkdir(trash, 0700); err != nil {
		t.Fatal(err)
	}
	putDownload(t, filepath.Join(trash, "Alternate.RPP"), "unrelated")
	entries := f.inboxChoices(t)
	req := f.inboxPreview(t, entries...)
	if exists(t, filepath.Join(docs, entries[0].Path)) || !exists(t, filepath.Join(f.root, entries[1].Path)) {
		t.Fatal("preview changed a file")
	}
	req.Items[2].Decision = "trash"
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
	if out.Code != 409 {
		t.Fatal("accepted edited confirmation")
	}
	req.Items[2].Decision = "keep"
	var r inboxReceipt
	f.inbox(t, req, &r)
	f.inbox(t, req, &r)
	if !r.CanUndo || len(r.Outcomes) != 4 || !exists(t, filepath.Join(trash, "Alternate (1).RPP")) {
		t.Fatalf("bad receipt %+v", r)
	}
	for i, want := range []string{"moved", "trashed", "kept", "later"} {
		if r.Outcomes[i].Result != want {
			t.Fatalf("%+v", r)
		}
	}
	f.h.linkedMoves = NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.path))
	asks, reviewed, _ := f.asking(t)
	if !reviewed || asks["Song.rpp"] || !asks["Song.als"] {
		t.Fatalf("asking %+v", asks)
	}
	var history []inboxReceipt
	f.inbox(t, inboxRequest{Action: "history"}, &history)
	if len(history) != 1 || history[0].ID != r.ID {
		t.Fatal("missing history")
	}
	undo := inboxRequest{Action: "undo", ID: r.ID}
	f.inbox(t, undo, &r)
	f.inbox(t, undo, &r)
	f.inbox(t, req, &r)
	asks, reviewed, _ = f.asking(t)
	if r.CanUndo || reviewed {
		t.Fatalf("unexpected replay %+v", r)
	}
	for _, entry := range entries {
		if !asks[entry.Path] {
			t.Fatalf("not restored: %v %+v", asks, r)
		}
	}
	if bytes, err := os.ReadFile(filepath.Join(trash, "Alternate.RPP")); err != nil || string(bytes) != "unrelated" {
		t.Fatal("touched someone else's Trash")
	}
}
func TestInboxPartialUndoRefusesChangedTrashAndCollision(t *testing.T) {
	requireMacMove(t)
	home := t.TempDir()
	f, docs, _ := mailroomFixture(t)
	t.Setenv("HOME", home)
	req := f.inboxPreview(t, f.inboxChoices(t)...)
	var r inboxReceipt
	f.inbox(t, req, &r)
	putDownload(t, filepath.Join(f.root, "Notes.txt"), "occupied")
	putDownload(t, filepath.Join(home, ".Trash", "Alternate.RPP"), "edited")
	f.inbox(t, inboxRequest{Action: "undo", ID: req.ID}, &r)
	if !exists(t, filepath.Join(docs, "Notes.txt")) || exists(t, filepath.Join(f.root, "Alternate.RPP")) || r.CanUndo || r.Outcomes[2].Undo != "back" {
		t.Fatalf("unsafe undo %+v", r)
	}
	for _, o := range r.Outcomes[:2] {
		if o.Undo == "" || o.Undo == "back" {
			t.Fatalf("missing refusal %+v", r)
		}
	}
}
func TestInboxStaleAndFailedFilesRemainPending(t *testing.T) {
	requireMacMove(t)
	t.Setenv("HOME", t.TempDir())
	for _, scenario := range []string{"unlink", "collision", "replace", "different disk"} {
		t.Run(scenario, func(t *testing.T) {
			f, docs, _ := mailroomFixture(t)
			req := f.inboxPreview(t, f.inboxChoices(t)[:1]...)
			switch scenario {
			case "unlink":
				f.unlink(t, "documents")
			case "collision":
				putDownload(t, filepath.Join(docs, "Notes.txt"), "occupied")
			case "replace":
				putDownload(t, filepath.Join(f.root, "Notes.txt"), "changed")
			case "different disk":
				old := sameDisk
				defer func() { sameDisk = old }()
				sameDisk = func(string, string) bool { return false }
			}
			var r inboxReceipt
			f.inbox(t, req, &r)
			asks, reviewed, _ := f.asking(t)
			if reviewed || !asks["Notes.txt"] || r.CanUndo || r.Outcomes[0].Result != "failed" {
				t.Fatalf("%+v %+v", asks, r)
			}
		})
	}
}
func TestInboxUnreadableJournalStopsBeforeMutation(t *testing.T) {
	requireMacMove(t)
	f, docs, _ := mailroomFixture(t)
	req := f.inboxPreview(t, f.inboxChoices(t)[:1]...)
	putDownload(t, f.h.linkedMoves.path, "incomplete")
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
	if out.Code != 503 || exists(t, filepath.Join(docs, "Notes.txt")) || !exists(t, filepath.Join(f.root, "Notes.txt")) {
		t.Fatal("mutated without reliable history")
	}
	if data, err := os.ReadFile(f.h.linkedMoves.path); err != nil || string(data) != "incomplete" {
		t.Fatal("overwrote unreadable history")
	}
}

func TestInboxCompareOnlyExplicitOriginals(t *testing.T) {
	requireMacMove(t)
	f, _, _ := mailroomFixture(t)
	paths := []string{"Notes.txt", "Alternate.RPP"}
	for _, want := range []string{"identical", "different", "inconclusive"} {
		putDownload(t, filepath.Join(f.root, paths[0]), "AA")
		data := "AA"
		if want == "different" {
			data = "AB"
		}
		putDownload(t, filepath.Join(f.root, paths[1]), data)
		req := inboxRequest{Action: "compare", Items: f.inboxChoices(t)[:2]}
		if want == "inconclusive" {
			putDownload(t, filepath.Join(f.root, paths[1]), "changed")
		}
		var result map[string]string
		f.inbox(t, req, &result)
		if result["comparison"] != want || len(result) != 1 {
			t.Fatal(result)
		}
	}
}
