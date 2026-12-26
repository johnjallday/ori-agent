package workspace

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDesktopClassification(t *testing.T) {
	now := time.Now()
	pref := desktopPreference{Minutes: 30, Wait: "30 minutes", Style: "pile"}
	cutoff := pref.screenshotCutoff(now)
	for name, want := range map[string]bool{
		"Screen Shot 2025-02-18 at 1.02.03\u202fPM.png": true,
		"Screenshot 2025-02-18 at 17.56.59.png":         true,
		"screenshot of the team.jpg":                    false, "photo.png": false, "Screenshot 2025-02-18 at 17.56.59.png.exe": false,
		"export-data.pdf": false, "notes.PDF": false,
		"Screenshot 2025-18-95 at 63.41.02.png": false,
	} {
		row := desktopRow{Name: name, Capture: desktopCapture.MatchString(name), entry: DirectoryEntry{Name: name, ModTime: cutoff.Add(-time.Second)}}
		if pref.suggest(&row, now); row.Suggest != want || (row.Group == "Screenshots") != want {
			t.Errorf("%s: %q", name, row.Group)
		}
		row.entry.ModTime = cutoff
		if pref.suggest(&row, now); row.Suggest {
			t.Error("recent screenshot suggested")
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
		desktopAge(t, f.root, name, 60*day)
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
