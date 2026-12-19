package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func TestAwayDesktopRespectsRealPins(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	name := "Export-poster.pdf"
	if err := os.WriteFile(filepath.Join(f.root, name), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	advice := func() string {
		return f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root)(name).Title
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

func TestAwayDesktopProtectsRecentScreenshotsFromGrouping(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	name := "Screenshot 2026-12-12 at 12.23.59.png"
	if err := os.WriteFile(filepath.Join(f.root, name), []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := f.h.AwayDesktop(t.Context(), "local", f.id, "project", f.root)(name); got.CanGroup || got.Title != "" {
		t.Fatal(got)
	}
}

func TestAwayDownloadNeedsLiveApprovedDestinationAndLearning(t *testing.T) {
	requireMacMove(t)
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
	path := filepath.Join(folder, "Handbook 1.pdf")
	if err := os.WriteFile(path, []byte("example"), 0600); err != nil {
		t.Fatal(err)
	}
	dir, err := os.Stat(folder)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	entry := inboxEntry{Name: "Handbook 1.pdf", Folder: "Manuals", Result: "moved", Into: intoLink(ref, witness), Witness: directoryid.Witness(dir), Version: sourceVersion(file)}
	if err := f.h.linkedMoves.saveInbox(ref, witness, inboxBatch{ID: "confirmed", Entries: []inboxEntry{entry}}); err != nil {
		t.Fatal(err)
	}
	set := func(off bool) {
		t.Helper()
		if err := f.h.linkedMoves.changeLearned(ref, witness, func(l *learnedFolder) {
			l.Off = off
		}); err != nil {
			t.Fatal(err)
		}
	}
	check := func(allowed, want bool) {
		t.Helper()
		dest, why, _, _ := f.h.AwayDownload(f.id, "project", f.root, "Handbook 2.pdf", func(string) bool { return allowed })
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
	if err := os.Chmod(folder, 0500); err != nil {
		t.Fatal(err)
	}
	check(true, false)
	if err := os.Chmod(folder, 0750); err != nil {
		t.Fatal(err)
	}
	check(true, true)
	if err := os.Rename(folder, folder+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(folder, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("example"), 0600); err != nil {
		t.Fatal(err)
	}
	check(true, false)
}
