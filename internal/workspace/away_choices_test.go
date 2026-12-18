package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAwayDesktopRespectsRealPins(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	name := "Export-poster.pdf"
	if err := os.WriteFile(filepath.Join(f.root, name), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	advice := func() string {
		title, _ := f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root, name)
		return title
	}
	if advice() != "Review temporary clutter" {
		t.Fatal(advice())
	}
	row := desktopRead(t, f, 200).Rows[0]
	if res, _ := f.send(t, f.h.DesktopAction, desktopRequest{Action: "keep", Items: []linkedMoveBodyItem{{row.Name, row.Selection}}}); res.Code != 200 {
		t.Fatal(res.Body)
	}
	if advice() != "Keep visible" || !desktopRead(t, f, 200).Rows[0].Kept {
		t.Fatal(advice())
	}
}

func TestAwayDownloadNeedsLiveApprovedDestinationAndLearning(t *testing.T) {
	f := desktopFixture(t)
	f.h.SetOwnDownloads(func(p string) bool { return p == f.root })
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	root, witness, err := openLinkedRoot(f.root)
	if err != nil {
		t.Fatal(err)
	}
	_ = root.Close()
	folder := filepath.Join(f.root, "Manuals")
	if err := os.Mkdir(folder, 0750); err != nil {
		t.Fatal(err)
	}
	set := func(off bool) {
		t.Helper()
		if err := f.h.linkedMoves.changeLearned(ref, witness, func(l *learnedFolder) {
			l.Off = off
			l.Examples = []folderExample{{Name: "Handbook 1.pdf", Type: ".pdf", Into: intoLink(ref, witness), Folder: "Manuals"}}
		}); err != nil {
			t.Fatal(err)
		}
	}
	check := func(allowed, want bool) {
		t.Helper()
		dest, why, _ := f.h.AwayDownload(f.id, "project", f.root, "Handbook 2.pdf", func(string) bool { return allowed })
		if (dest == "Downloads / Manuals" && strings.Contains(why, "Handbook 1.pdf")) != want {
			t.Fatal(dest, why)
		}
	}
	set(false)
	check(true, true)
	check(false, false)
	set(true)
	check(true, false)
	set(false)
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}
	check(true, false)
}
