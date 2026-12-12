package workspace

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDesktopClassification(t *testing.T) {
	cutoff := time.Now().Add(-7 * 24 * time.Hour)
	for name, want := range map[string]string{
		"Screen Shot 2025-02-18 at 1.02.03\u202fPM.png": "Screenshots",
		"Screenshot 2025-02-18 at 17.56.59.png":         "Screenshots",
		"screenshot of the team.jpg":                    "", "photo.png": "", "Screenshot 2025-02-18 at 17.56.59.png.exe": "",
		"export-data.pdf": "Temporary exports", "notes.PDF": "Loose documents",
		"Screenshot 2025-18-95 at 63.41.02.png": "",
	} {
		entry := DirectoryEntry{Name: name, ModTime: cutoff.Add(-time.Second)}
		if got := desktopFileGroup(entry, cutoff); got != want {
			t.Errorf("%s: %q", name, got)
		}
		if want == "Screenshots" {
			entry.ModTime = cutoff
			if desktopFileGroup(entry, cutoff) != "" {
				t.Error("recent screenshot suggested")
			}
		}
	}
}

func TestDesktopKeepSurvivesRestartAndRenameNotReplacement(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	put := func(name string) {
		if err := os.WriteFile(filepath.Join(f.root, name), []byte("file"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("one.pdf")
	put("two.pdf")
	request := func(action string, rows []desktopRow, want int) {
		req := desktopRequest{Action: action}
		for _, row := range rows {
			req.Items = append(req.Items, linkedMoveBodyItem{row.Name, row.Selection})
		}
		if res, _ := f.send(t, f.h.DesktopAction, req); res.Code != want {
			t.Fatalf("%s: %d %s", action, res.Code, res.Body)
		}
	}
	view := desktopRead(t, f, 200)
	request("keep", view.Rows, 200)
	request("keep", view.Rows, 409)
	f.h.linkedMoves = NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.path))
	if err := os.Rename(filepath.Join(f.root, "one.pdf"), filepath.Join(f.root, "renamed.pdf")); err != nil {
		t.Fatal(err)
	}
	view = desktopRead(t, f, 200)
	if view.Status != "Clear" || len(view.Rows) != 2 || !view.Rows[0].Kept || !view.Rows[1].Kept {
		t.Fatal(view)
	}
	put("new")
	if err := os.Rename(filepath.Join(f.root, "new"), filepath.Join(f.root, "renamed.pdf")); err != nil {
		t.Fatal(err)
	}
	request("unkeep", view.Rows, 409)
	view = desktopRead(t, f, 200)
	if view.Suggestions != 1 {
		t.Fatal(view)
	}
	for _, row := range view.Rows {
		if row.Kept {
			request("unkeep", []desktopRow{row}, 200)
		}
	}
	if view := desktopRead(t, f, 200); view.Suggestions != 2 {
		t.Fatal(view)
	}
}
