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
	sendDesk(t, f, deskRequest(v, "visit"), 200)
	q := deskRequest(v, "group", first, second)
	q.Title = "Sessions"
	sendDesk(t, f, q, 200)
	sendDesk(t, f, q, 409)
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
func TestDesktopDismissalAndOwnerBinding(t *testing.T) {
	requireMacMove(t)
	f := desktopFixture(t)
	for _, name := range []string{"Poster v1.pdf", "Poster v2.pdf"} {
		desktopFile(t, f.root, name, "draft")
	}
	v := desktopRead(t, f, 200)
	sendDesk(t, f, deskRequest(v, "dismiss"), 200)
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
