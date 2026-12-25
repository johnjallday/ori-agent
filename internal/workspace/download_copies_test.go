package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/google/uuid"
)

func TestDownloadCopiesOnlyIdenticalLocalFiles(t *testing.T) {
	requireMacMove(t)
	f, _, _ := mailroomFixture(t)
	names := []string{"Bill.pdf", "Bill (1).pdf", "Renamed.txt", "Bill (2).pdf", "Another.pdf", "Empty.txt", "Old.pdf", "Transfer.part"}
	contents := []string{"ABC", "DEF", "ABC", "ABC", "DEF", "", "ABC", "ABC"}
	for i, name := range names {
		putDownload(t, filepath.Join(f.root, name), contents[i])
	}
	rows, _ := f.listAt(t)
	req := inboxRequest{Action: "duplicates"}
	for _, name := range names {
		req.Items = append(req.Items, inboxChoice{linkedMoveBodyItem: linkedMoveBodyItem{name, rows[name].MoveSelection}})
	}
	putDownload(t, filepath.Join(f.root, "Old.pdf"), "stale")
	var report downloadCopies
	f.inbox(t, req, &report)
	if len(report.Groups) != 2 || !slices.Equal(report.Groups[0], []int{0, 2, 3}) || !slices.Equal(report.Groups[1], []int{1, 4}) || !slices.Equal(report.Skipped, []int{5, 6, 7}) {
		t.Fatalf("wrong groups: %+v", report)
	}
	var history []inboxReceipt
	f.inbox(t, inboxRequest{Action: "history"}, &history)
	if len(history) != 0 {
		t.Fatal("scan recorded a decision")
	}
	for _, name := range names {
		if !exists(t, filepath.Join(f.root, name)) {
			t.Fatal("missing", name)
		}
	}
}

func TestDownloadCopiesProtectKeeperAtPreviewConfirmAndUndo(t *testing.T) {
	requireMacMove(t)
	for _, mode := range []string{"different", "cycle", "changed", "missing", "swapped", "undo"} {
		t.Run(mode, func(t *testing.T) {
			f, _, _ := mailroomFixture(t)
			home := t.TempDir()
			t.Setenv("HOME", home)
			original, copyPath := filepath.Join(f.root, "report.pdf"), filepath.Join(f.root, "report (1).pdf")
			putDownload(t, original, "same")
			content := "same"
			if mode == "different" {
				content = "diff"
			}
			putDownload(t, copyPath, content)
			rows, _ := f.listAt(t)
			kept := linkedMoveBodyItem{"report.pdf", rows["report.pdf"].MoveSelection}
			copyFile := linkedMoveBodyItem{"report (1).pdf", rows["report (1).pdf"].MoveSelection}
			item := inboxChoice{linkedMoveBodyItem: copyFile, CopyOf: &kept, Decision: "trash"}
			if mode == "different" || mode == "cycle" {
				req := inboxRequest{Action: "preview", ID: uuid.NewString(), Items: []inboxChoice{item}}
				if mode == "cycle" {
					req.Items = append(req.Items, inboxChoice{linkedMoveBodyItem: kept, Decision: "trash", CopyOf: &copyFile})
				}
				out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
				if out.Code != 409 {
					t.Fatalf("unsafe preview %d", out.Code)
				}
				return
			}
			req := f.inboxPreview(t, item)
			if !exists(t, original) || !exists(t, copyPath) {
				t.Fatal("preview wrote a change")
			}
			switch mode {
			case "missing":
				if err := os.Remove(original); err != nil {
					t.Fatal(err)
				}
			case "changed":
				putDownload(t, original, "edit")
			case "swapped":
				req.Items[0].CopyOf = nil
			case "undo":
				var receipt inboxReceipt
				f.inbox(t, req, &receipt)
				f.inbox(t, req, &receipt)
				if !receipt.CanUndo || !exists(t, original) || exists(t, copyPath) || !exists(t, filepath.Join(home, ".Trash", "report (1).pdf")) {
					t.Fatalf("wrong result %+v", receipt)
				}
				f.inbox(t, inboxRequest{Action: "undo", ID: receipt.ID}, &receipt)
				if !exists(t, original) || !exists(t, copyPath) {
					t.Fatal("undo failed")
				}
				return
			}
			out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
			if out.Code != 409 || !exists(t, copyPath) {
				t.Fatalf("unsafe commit %d", out.Code)
			}
		})
	}
}

func TestDownloadCopiesOppositeKeepersAcrossWorkspaces(t *testing.T) {
	requireMacMove(t)
	first, _, _ := mailroomFixture(t)
	second := newLinkedOpenFixture(t, "other-downloads")
	second.root = first.root
	second.h.typedFolderPaths = first.h.typedFolderPaths
	second.h.linkedMoves = first.h.linkedMoves
	second.h.SetOwnDownloads(func(p string) bool { return p == first.root })
	if err := second.store.Update(second.id, func(w *Workspace) error {
		ref, err := w.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		ref.Path, ref.Name = first.root, "Downloads"
		return w.UpdateDirectoryReference(*ref)
	}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", t.TempDir())
	a, b := "a.txt", "b.txt"
	putDownload(t, filepath.Join(first.root, a), "same")
	putDownload(t, filepath.Join(first.root, b), "same")
	preview := func(f *linkedOpenFixture, target, keeper string) inboxRequest {
		rows, _ := f.listAt(t)
		return f.inboxPreview(t, inboxChoice{
			linkedMoveBodyItem: linkedMoveBodyItem{target, rows[target].MoveSelection},
			CopyOf:             &linkedMoveBodyItem{keeper, rows[keeper].MoveSelection},
			Decision:           "trash",
		})
	}
	start := make(chan struct{})
	results := make(chan int, 2)
	confirm := func(f *linkedOpenFixture, req inboxRequest) {
		<-start
		out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
		var receipt inboxReceipt
		if out.Code == 200 && (json.Unmarshal(out.Body.Bytes(), &receipt) != nil || !receipt.CanUndo) {
			results <- 0
			return
		}
		results <- out.Code
	}
	left, right := preview(first, a, b), preview(second, b, a)
	go confirm(first, left)
	go confirm(second, right)
	close(start)
	codes := []int{<-results, <-results}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) || exists(t, filepath.Join(first.root, a)) == exists(t, filepath.Join(first.root, b)) {
		t.Fatalf("expected one confirmed cleanup and one refusal: %v", codes)
	}
}
