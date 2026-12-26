package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func deskRequest(v desktopView, action string, names ...string) desktopRequest {
	q := desktopRequest{Action: action, Revision: v.Revision}
	for _, name := range names {
		for _, r := range v.Rows {
			if r.Name == name {
				q.Items = append(q.Items, linkedMoveBodyItem{Path: r.Name, Selection: r.Selection})
			}
		}
	}
	return q
}
func sendDesk(t *testing.T, f *linkedOpenFixture, q desktopRequest, want int) map[string]any {
	t.Helper()
	res, body := f.send(t, f.h.DesktopAction, q)
	if res.Code != want {
		t.Fatalf("%s: %d %s", q.Action, res.Code, res.Body)
	}
	return body
}
func TestDesktopBoardFollowsOriginalsExcludesCleanupAndRejectsReplay(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	const first = "Studio Recording v1.wav"
	const second = "Studio Recording v2.wav"
	const note = "Studio Recording Notes.txt"
	for _, name := range []string{first, second, note} {
		desktopFile(t, f.root, name, "track")
	}
	v := desktopRead(t, f, 200)
	if v.LastVisit != "" || len(v.Insight.Members) != 3 {
		t.Fatal(v)
	}
	visit := desktopRequest{Action: "visit", Revision: v.Visit}
	sendDesk(t, f, visit, 200)
	sendDesk(t, f, visit, 409)
	q := deskRequest(v, "group", first, second)
	q.Title = "Sessions"
	sendDesk(t, f, q, 200)
	sendDesk(t, f, q, 409)
	desktopAge(t, f.root, note, 60*day)
	f.h.linkedMoves = NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.path))
	v = desktopRead(t, f, 200)
	if v.LastVisit == "" || len(v.Work) != 1 || v.Work[0].Title != "Sessions" || v.Suggestions != 1 || len(v.Insight.Members) != 0 {
		t.Fatal(v)
	}
	trash := deskRequest(v, "trash", first)
	trash.Revision = ""
	sendDesk(t, f, trash, 409)
	if err := os.Rename(filepath.Join(f.root, first), filepath.Join(f.root, "Latest.wav")); err != nil {
		t.Fatal(err)
	}
	desktopFile(t, f.root, "New.wav", "replacement")
	if err := os.Rename(filepath.Join(f.root, "New.wav"), filepath.Join(f.root, second)); err != nil {
		t.Fatal(err)
	}
	v = desktopRead(t, f, 200)
	if len(v.Work[0].Missing) != 1 || v.Work[0].Missing[0] != second {
		t.Fatal(v)
	}
	for _, r := range v.Rows {
		if (r.Name == "Latest.wav") != (r.WorkID == v.Work[0].ID) {
			t.Fatal(r)
		}
	}
	for _, action := range []string{"finish", "resume", "dissolve"} {
		q = deskRequest(v, action)
		q.WorkID = v.Work[0].ID
		sendDesk(t, f, q, 200)
		sendDesk(t, f, q, 409)
		v = desktopRead(t, f, 200)
	}
	if len(v.Work) != 0 {
		t.Fatal(v)
	}
	desktopExpect(t, f.root, note, "track")
}

func TestDesktopScopedGroupsAndRelink(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	const file = "Notes.pdf"
	desktopOldFile(t, f.root, file, "notes")
	desktopFile(t, f.root, "Mix.wav", "audio")
	v := desktopRead(t, f, 200)
	loose := deskRequest(v, "trash", "Mix.wav")
	loose.Revision = ""
	sendDesk(t, f, loose, 409)
	q := deskRequest(v, "group", file)
	q.Title = "Active"
	sendDesk(t, f, q, 200)
	v = desktopRead(t, f, 200)
	other := newTestWorkspace("second", "Second")
	if err := other.AddDirectoryReference(DirectoryReference{ID: "project", Name: "Desktop", Path: f.root}); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Save(other); err != nil {
		t.Fatal(err)
	}
	original := f.id
	f.id = other.ID
	second := desktopRead(t, f, 200)
	if len(second.Work) != 0 || second.Suggestions != 0 || len(second.History) != 0 {
		t.Fatal(second)
	}
	trash := deskRequest(second, "trash", file)
	trash.Revision = ""
	sendDesk(t, f, trash, 409)
	f.id = original
	q = deskRequest(v, "finish")
	q.WorkID = v.Work[0].ID
	f.unlink(t, "project")
	f.link(t, "project", "Desktop", f.root)
	sendDesk(t, f, q, 409)
	if fresh := desktopRead(t, f, 200); len(fresh.Work) != 0 || len(fresh.History) != 0 || fresh.Suggestions != 1 {
		t.Fatal(fresh)
	}
}

func TestDesktopDismissalAndOwnerBinding(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	for _, name := range []string{"Poster v1.pdf", "Poster v2.pdf"} {
		desktopFile(t, f.root, name, "draft")
	}
	v := desktopRead(t, f, 200)
	sendDesk(t, f, deskRequest(v, "dismiss"), 200)
	// An unchanged file moved away and put back gets a new ctime, but
	// that should invalidate old actions, not revive an old suggestion.
	path := filepath.Join(f.root, "Poster v1.pdf")
	if err := os.Rename(path, path+".away"); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".away", path); err != nil {
		t.Fatal(err)
	}
	desktopFile(t, f.root, "Unrelated.pdf", "other")
	if v = desktopRead(t, f, 200); len(v.Insight.Members) > 0 {
		t.Fatal(v)
	}
	desktopFile(t, f.root, "Poster v3.pdf", "final")
	if v = desktopRead(t, f, 200); len(v.Insight.Members) != 3 {
		t.Fatal(v)
	}
	f.h.SetDownloadOwner(func(context.Context) (string, error) { return "other", nil })
	sendDesk(t, f, deskRequest(v, "dismiss"), 409)
	desktopRead(t, f, 409)
}
