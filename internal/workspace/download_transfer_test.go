package workspace

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func mailroomFixture(t *testing.T) (*linkedOpenFixture, string, downloadTransfer) {
	t.Helper()
	f, _, docs := chosenFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	f.h.SetDownloadOwner(func(context.Context) (string, error) { return "local", nil })
	rows, _ := f.listAt(t)
	return f, docs, downloadTransfer{linkedMoveBodyItem: linkedMoveBodyItem{"Notes.txt", rows["Notes.txt"].MoveSelection}, Into: "documents"}
}

func previewTransfer(t *testing.T, f *linkedOpenFixture, body downloadTransfer) downloadPreview {
	t.Helper()
	out, _ := f.send(t, f.h.PreviewDownload, body)
	var preview downloadPreview
	decodeAnswer(t, out, &preview)
	if preview.Name != body.Path || preview.Into != body.Into || preview.Confirmation == "" {
		t.Fatalf("bad preview %+v", preview)
	}
	return preview
}

func TestMailroomTransferRefusesChangedAuthority(t *testing.T) {
	for _, change := range []string{"unlink", "new root", "collision", "different file", "different link", "lookalike", "tamper", "missing preview"} {
		t.Run(change, func(t *testing.T) {
			f, docs, body := mailroomFixture(t)
			preview := previewTransfer(t, f, body)
			if preview.Destination != filepath.Join(docs, body.Path) || exists(t, preview.Destination) {
				t.Fatal("preview was not read only")
			}
			body.Confirmation = preview.Confirmation
			switch change {
			case "unlink":
				f.unlink(t, body.Into)
			case "new root":
				if err := os.Rename(docs, filepath.Join(t.TempDir(), "old")); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(docs, 0750); err != nil {
					t.Fatal(err)
				}
			case "collision":
				if err := os.WriteFile(preview.Destination, []byte("occupied"), 0600); err != nil {
					t.Fatal(err)
				}
			case "different file":
				rows, _ := f.listAt(t)
				body.Path = "Alternate.RPP"
				body.Selection = rows[body.Path].MoveSelection
			case "different link":
				f.link(t, "other", "Documents", t.TempDir())
				body.Into = "other"
			case "lookalike":
				f.h.SetOwnDownloads(func(string) bool { return false })
			case "tamper":
				body.Confirmation += "x"
			case "missing preview":
				body.Confirmation = ""
			}
			out, _ := f.send(t, f.h.MoveDownload, body)
			if out.Code < 400 || !exists(t, filepath.Join(f.root, body.Path)) {
				t.Fatalf("accepted stale transfer: %d %s", out.Code, out.Body.String())
			}
			if change == "collision" {
				if b, err := os.ReadFile(preview.Destination); err != nil || string(b) != "occupied" {
					t.Fatal("replaced destination")
				}
			}
			if change != "lookalike" {
				_, reviewed, last := f.asking(t)
				if reviewed || last != nil {
					t.Fatal("refusal recorded as handoff")
				}
			}
		})
	}
}

func TestMailroomLeaveRefusesReplacedFileWithoutCreatingReview(t *testing.T) {
	f, _, body := mailroomFixture(t)
	_, parent := f.listAt(t)
	original := filepath.Join(f.root, body.Path)
	if err := os.Rename(original, original+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(original, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	out, _ := f.send(t, f.h.ApplyFolderProposal, reviewedDownloads{
		RequestID: "leave", ParentSelection: parent,
		Items: []reviewedDownload{{linkedMoveBodyItem: body.linkedMoveBodyItem}},
	})
	asks, reviewed, last := f.asking(t)
	if out.Code != http.StatusConflict || reviewed || last != nil || !asks[body.Path] {
		t.Fatalf("stale Leave returned %d, reviewed=%v last=%+v", out.Code, reviewed, last)
	}
}

func TestMailroomMovesOneFileToTheLinkedRootAndUndoPreservesTicket(t *testing.T) {
	requireMacMove(t)
	f, docs, body := mailroomFixture(t)
	out, _ := proposalCall(t, f, f.h.ListAskingDownloads, "", nil)
	var listing struct {
		Entries []struct {
			Path string             `json:"path"`
			File *downloadTicketRef `json:"ticket"`
		} `json:"entries"`
	}
	decodeAnswer(t, out, &listing)
	var file *downloadTicketRef
	for _, entry := range listing.Entries {
		if entry.Path == body.Path {
			file = entry.File
		}
	}
	if file == nil {
		t.Fatal("missing ticket selection")
	}
	body.Confirmation = previewTransfer(t, f, body).Confirmation
	src, dst := filepath.Join(f.root, body.Path), filepath.Join(docs, body.Path)
	before, err := os.Stat(src)
	if err != nil {
		t.Fatal(err)
	}
	out, _ = f.send(t, f.h.MoveDownload, body)
	var move LinkedMoveAnswer
	decodeAnswer(t, out, &move)
	after, err := os.Stat(dst)
	if err != nil || !os.SameFile(before, after) || exists(t, src) || move.Moved != 1 || move.Undo == nil {
		t.Fatalf("move: %+v %v", move, err)
	}
	_, reviewed, last := f.asking(t)
	if !reviewed || last == nil || last.Into != "Documents" || last.Undo == nil {
		t.Fatalf("history %+v", last)
	}
	ws, err := f.store.Get(f.id)
	if err != nil || len(ws.Tasks) != 0 {
		t.Fatal("move created a ticket")
	}
	draft := map[string]any{"file": file, "workspace_id": f.id, "title": "Mix the new vocals", "description": "Review tomorrow"}
	out, _ = f.send(t, f.h.CreateDownloadTicket, draft)
	var result struct {
		Ticket  Ticket `json:"ticket"`
		Created bool   `json:"created"`
	}
	decodeAnswer(t, out, &result)
	if !result.Created || result.Ticket.Source != TicketSourceDownload || result.Ticket.State != TicketStateBacklog || result.Ticket.Assignee != "" {
		t.Fatalf("first ticket %+v", result)
	}
	out, _ = f.send(t, f.h.UndoLinkedMove, map[string]string{"move_id": move.MoveID})
	var undo LinkedUndoAnswer
	decodeAnswer(t, out, &undo)
	if undo.Back != 1 || !exists(t, src) || exists(t, dst) {
		t.Fatalf("undo %+v", undo)
	}
	first := result.Ticket.ID
	out, _ = f.send(t, f.h.CreateDownloadTicket, draft)
	decodeAnswer(t, out, &result)
	if result.Created || result.Ticket.ID != first {
		t.Fatal("replayed ticket duplicated after Undo")
	}
	file.Proof += "x"
	out, _ = f.send(t, f.h.CreateDownloadTicket, draft)
	if out.Code != http.StatusForbidden {
		t.Fatal("accepted forged ticket")
	}
}

func TestDownloadTicketDestinationsPreferPersonalHQAndExcludeOtherOwners(t *testing.T) {
	f, _, _ := mailroomFixture(t)
	for _, name := range []string{"Zebra", "Foreign", "Group"} {
		ws := newTestWorkspace(name, name)
		switch name {
		case "Zebra":
			ws.Designation = "personal_hq"
		case "Foreign":
			ws.OwnerUserID = "other"
		case "Group":
			ws.Kind = "group"
		}
		if err := f.store.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	out, _ := proposalCall(t, f, f.h.DownloadTicketDestinations, "", nil)
	var result struct {
		Destinations []struct {
			ID string `json:"id"`
			HQ bool   `json:"hq"`
		} `json:"destinations"`
	}
	decodeAnswer(t, out, &result)
	dests := result.Destinations
	if len(dests) != 2 || dests[0].ID != "Zebra" || !dests[0].HQ || dests[1].ID != f.id || dests[1].HQ {
		t.Fatalf("destinations = %+v", dests)
	}
	f.h.SetDownloadOwner(func(context.Context) (string, error) { return "other", nil })
	out, _ = proposalCall(t, f, f.h.DownloadTicketDestinations, "", nil)
	if out.Code != http.StatusForbidden {
		t.Fatalf("read someone else's Downloads destinations: %d", out.Code)
	}
}

func TestDownloadTicketIsOwnerScopedAndAtomic(t *testing.T) {
	store := NewInMemoryStore()
	ws := NewWorkspace(CreateWorkspaceParams{Name: "HQ"})
	ws.OwnerUserID = "local"
	ws.FolderSlug = "hq"
	ws.Status = StatusActive
	ws.Designation = "personal_hq"
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	service := NewTicketService(store)
	input := TicketCreateInput{WorkspaceID: ws.ID, Title: "Mix vocals", State: TicketStateBacklog, Source: TicketSourceDownload, SourceID: "one", Actor: TicketActorUser}
	if _, err := service.Create(input); err == nil {
		t.Fatal("spoofed download source")
	}
	input.inboxOwner = "other"
	if _, _, err := service.CreateWithKey(input); err == nil {
		t.Fatal("foreign workspace accepted")
	}
	input.inboxOwner = "local"
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, _, err := service.CreateWithKey(input); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	saved, err := store.Get(ws.ID)
	if err != nil || len(saved.Tasks) != 1 {
		t.Fatal("expected one ticket")
	}
	for _, kind := range []string{"group", "inactive"} {
		if err := store.Update(ws.ID, func(w *Workspace) error {
			w.Kind = kind
			if kind == "inactive" {
				w.Kind = "workspace"
				w.Status = StatusTrashed
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if _, _, err := service.CreateWithKey(input); err == nil {
			t.Fatal("ineligible destination accepted")
		}
	}
}
