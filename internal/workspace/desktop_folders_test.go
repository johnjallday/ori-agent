package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func desktopFolderAt(t *testing.T, root, name string) string {
	t.Helper()
	p := filepath.Join(root, name)
	if err := os.MkdirAll(p, 0700); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDesktopFolderProtectionIncludesNewDescendantsAndUndo(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	docs := t.TempDir()
	f.link(t, "docs", "Documents", docs)
	child := desktopFolderAt(t, f.root, "Exports/Project")
	desktopFile(t, child, "data.txt", "first")
	req := desktopPreview(t, f, "move")
	desktopFile(t, child, "data.txt", "changed")
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatalf("nested content changed: %s", res.Body)
	}
	req = desktopPreview(t, f, "move")
	f.link(t, "nested", "Song", child)
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatalf("workspace added: %s", res.Body)
	}
	view := desktopRead(t, f, 200)
	if !view.Rows[0].Folder.Protected || view.Status != "Clear" {
		t.Fatal(view)
	}
	f.unlink(t, "nested")
	req = desktopPreview(t, f, "move")
	res, body := f.send(t, f.h.DesktopAction, req)
	if body["moved"] != float64(1) {
		t.Fatal(res.Body)
	}
	moved := filepath.Join(docs, "Exports/Project")
	desktopExpect(t, moved, "data.txt", "changed")
	f.link(t, "nested", "Song", moved)
	if _, answer := undo(t, f, body["move_id"].(string)); answer.Back != 0 || answer.NotBack != 1 {
		t.Fatal(answer)
	}
	desktopExpect(t, moved, "data.txt", "changed")
}

func TestDesktopKeepFollowsAnEditedFolderButNotANewFolderAtTheSamePath(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	folder := desktopFolderAt(t, f.root, "Exports")
	row := desktopRead(t, f, 200).Rows[0]
	req := desktopRequest{Action: "keep", Items: []linkedMoveBodyItem{{row.Name, row.Selection}}}
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 200 {
		t.Fatal(res.Body)
	}
	desktopFile(t, folder, "mix.wav", "new work")
	if view := desktopRead(t, f, 200); view.Status != "Clear" || !view.Rows[0].Kept {
		t.Fatal(view)
	}
	if err := os.Rename(folder, filepath.Join(f.root, "Archive")); err != nil {
		t.Fatal(err)
	}
	desktopFolderAt(t, f.root, "Exports")
	view := desktopRead(t, f, 200)
	if view.Suggestions != 1 || !view.Rows[0].Kept || view.Rows[1].Kept {
		t.Fatal(view)
	}
}

func TestDesktopTrashRequiresOneCompletelyEmptyFolder(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	folder := desktopFolderAt(t, f.root, "Empty")
	req := desktopPreview(t, f, "trash")
	desktopFile(t, folder, ".hidden", "invisible")
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal(res.Body)
	}
	view := desktopRead(t, f, 200)
	row := view.Rows[0]
	if row.Folder.Empty || row.Folder.Count != 1 || len(row.Folder.Contents) != 0 {
		t.Fatal(row)
	}
	req.Approval = ""
	req.Items[0].Selection = row.Selection
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal(res.Body)
	}
	desktopFile(t, f.root, "doc.pdf", "safe")
	for _, item := range desktopRead(t, f, 200).Rows {
		if item.Folder == nil {
			req.Items = append(req.Items, linkedMoveBodyItem{item.Name, item.Selection})
		}
	}
	req.Action = "keep"
	if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != 409 {
		t.Fatal("bulk included a folder")
	}
	desktopExpect(t, folder, ".hidden", "invisible")
}

func TestDesktopFolderReviewDetectsProjectsCopiesAndUnregisteredWorkspaces(t *testing.T) {
	f := desktopFixture(t)
	song := desktopFolderAt(t, f.root, "Song")
	desktopFile(t, song, "Demo.RPP", "project")
	desktopFile(t, f.root, "Bundle.zip", "archive")
	copyDir := desktopFolderAt(t, f.root, "Bundle/nested")
	desktopFile(t, copyDir, "workspace.json", "{}")
	view := desktopRead(t, f, 200)
	if len(view.Rows) != 3 || !strings.Contains(view.Rows[0].Folder.Note, "extracted copy") || view.Rows[0].Suggest || view.Rows[1].Name != "Bundle.zip" || view.Rows[1].Group != "" || view.Rows[2].Folder.Project == "" {
		t.Fatal(view)
	}
	root, err := os.OpenRoot(f.root)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	if _, err := desktopTree(root, "Bundle"); err == nil {
		t.Fatal("moved workspace")
	}
	budget := 0
	if scan := inspectDesktopFolder(root, DirectoryEntry{Name: "Bundle", folderVerified: true}, false, nil, &budget); !scan.Incomplete || scan.Empty {
		t.Fatal(scan)
	}
}
