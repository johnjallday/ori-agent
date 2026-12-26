package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func desktopPreview(t *testing.T, f *linkedOpenFixture, action string) desktopRequest {
	t.Helper()
	view := desktopRead(t, f, 200)
	req := desktopRequest{Action: action}
	for _, row := range view.Rows {
		if !row.Kept {
			req.Items = append(req.Items, linkedMoveBodyItem{row.Name, row.Selection})
		}
	}
	if action == "move" {
		if len(view.Places) == 0 {
			t.Fatalf("no destinations: %+v", view)
		}
		req.Place = &view.Places[0]
	}
	res, body := f.send(t, f.h.DesktopAction, req)
	if res.Code != 200 || body["approval"] == nil {
		t.Fatalf("preview %d %s", res.Code, res.Body)
	}
	req.Approval = body["approval"].(string)
	return req
}

func desktopFile(t *testing.T, root, name, text string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

// desktopOldFile is old enough for a suggestion under the starting style.
func desktopOldFile(t *testing.T, root, name, text string) {
	t.Helper()
	desktopFile(t, root, name, text)
	desktopAge(t, root, name, 60*day)
}
func desktopExpect(t *testing.T, root, name, text string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, name)) // #nosec G304 G703 -- test fixtures
	if err != nil || string(data) != text {
		t.Fatalf("%s: %s %v", name, data, err)
	}
}

func TestDesktopPreviewBindsDestinationAndOnlySuccessfulMovesUndo(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	docs := t.TempDir()
	f.link(t, "docs", "Documents", docs)
	desktopOldFile(t, f.root, "A.pdf", "approved")
	desktopOldFile(t, f.root, "B.pdf", "blocked")
	req := desktopPreview(t, f, "move")
	desktopExpect(t, f.root, "A.pdf", "approved")
	tampered := req
	tampered.Items = req.Items[:1]
	if res, _ := f.send(t, f.h.DesktopAction, tampered); res.Code != 409 {
		t.Fatal(res.Body)
	}
	desktopFile(t, docs, "B.pdf", "already here")
	res, body := f.send(t, f.h.DesktopAction, req)
	if res.Code != 200 || body["moved"] != float64(1) || body["undo"] == nil {
		t.Fatal(res.Body)
	}
	desktopExpect(t, docs, "A.pdf", "approved")
	desktopExpect(t, f.root, "B.pdf", "blocked")
	desktopExpect(t, docs, "B.pdf", "already here")
	if _, answer := undo(t, f, body["move_id"].(string)); answer.Back != 1 {
		t.Fatal(answer)
	}
	desktopExpect(t, f.root, "A.pdf", "approved")
	req = desktopPreview(t, f, "move")
	f.unlink(t, "docs")
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal(res.Body)
	}
	desktopExpect(t, f.root, "A.pdf", "approved")
}

func TestDesktopUndoRequiresTheOriginalDestination(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	docs := desktopFolderAt(t, t.TempDir(), "Documents")
	f.link(t, "docs", "Documents", docs)
	desktopOldFile(t, f.root, "Record.pdf", "original")
	req := desktopPreview(t, f, "move")
	res, body := f.send(t, f.h.DesktopAction, req)
	if res.Code != 200 || desktopRead(t, f, 200).Undo == nil {
		t.Fatal(res.Body)
	}
	if err := os.Rename(docs, docs+"-old"); err != nil {
		t.Fatal(err)
	}
	desktopFolderAt(t, filepath.Dir(docs), "Documents")
	desktopFile(t, docs, "Record.pdf", "replacement")
	if desktopRead(t, f, 200).Undo != nil {
		t.Fatal("offered Undo from a replaced destination")
	}
	if response, _ := undo(t, f, body["move_id"].(string)); response.Code != 409 {
		t.Fatal("accepted Undo from a replaced destination")
	}
	desktopExpect(t, docs, "Record.pdf", "replacement")
	desktopExpect(t, docs+"-old", "Record.pdf", "original")
}

func TestDesktopRechecksSourceAndDestinationAccess(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	docs := t.TempDir()
	f.link(t, "docs", "Documents", docs)
	desktopOldFile(t, f.root, "A.pdf", "unchanged")
	req := desktopPreview(t, f, "move")
	if err := os.Chmod(docs, 0500); err != nil {
		t.Fatal(err)
	}
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal(res.Body)
	}
	if view := desktopRead(t, f, 200); len(view.Places) != 0 {
		t.Fatal("read-only destination offered")
	}
	req = desktopPreview(t, f, "trash")
	if err := os.Chmod(f.root, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(f.root, 0700) })
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 403 {
		t.Fatal(res.Body)
	}
	desktopExpect(t, f.root, "A.pdf", "unchanged")
}

func TestDesktopTrashRejectsReplacementAndRecoversFromSystemTrash(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	desktopOldFile(t, f.root, "A.pdf", "old")
	req := desktopPreview(t, f, "trash")
	desktopOldFile(t, f.root, "A.pdf", "replacement")
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal(res.Body)
	}
	desktopExpect(t, f.root, "A.pdf", "replacement")
	req = desktopPreview(t, f, "trash")
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 200 || !strings.Contains(res.Body.String(), "Finder") {
		t.Fatal(res.Body)
	}
	desktopExpect(t, filepath.Join(os.Getenv("HOME"), ".Trash"), "A.pdf", "replacement")
}
