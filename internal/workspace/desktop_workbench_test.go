package workspace

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func desktopFixture(t *testing.T) *linkedOpenFixture {
	t.Helper()
	f := newMoveFixture(t)
	f.root = t.TempDir()
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		ref, err := ws.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		ref.Path, ref.Name = f.root, "Work surface"
		return ws.UpdateDirectoryReference(*ref)
	}); err != nil {
		t.Fatal(err)
	}
	f.h.SetDesktopCheck(func(p string) bool { return p == f.root })
	f.h.SetDownloadOwner(func(context.Context) (string, error) { return "local", nil })
	return f
}

func desktopRead(t *testing.T, f *linkedOpenFixture, want int) desktopView {
	t.Helper()
	return desktopReadQuery(t, f, want, "")
}

func desktopReadQuery(t *testing.T, f *linkedOpenFixture, want int, query string) desktopView {
	t.Helper()
	r := httptest.NewRequest("GET", "http://localhost/desktop"+query, nil)
	r.RemoteAddr = "127.0.0.1:5678"
	r.SetPathValue("workspaceID", f.id)
	r.SetPathValue("dirId", "project")
	w := httptest.NewRecorder()
	f.h.DesktopWorkbench(w, r)
	var view desktopView
	if w.Code != want || json.Unmarshal(w.Body.Bytes(), &view) != nil {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	return view
}

func TestDesktopRequiresLiveIdentityAndShowsCurrentState(t *testing.T) {
	f := desktopFixture(t)
	if view := desktopRead(t, f, 200); view.Status != "Clear" {
		t.Fatal(view)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Screenshot 2026-06-01 at 11.52.05 AM.png"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if view := desktopRead(t, f, 200); view.Status != "In use" {
		t.Fatal(view)
	}
	if err := os.WriteFile(filepath.Join(f.root, "letter.pdf"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if view := desktopRead(t, f, 200); view.Status != "Needs attention" || view.Suggestions != 1 {
		t.Fatal(view)
	}
	f.h.SetDesktopCheck(func(string) bool { return false })
	desktopRead(t, f, 409)
}

func guidedDesktopFixture(t *testing.T) *linkedOpenFixture {
	t.Helper()
	f := desktopFixture(t)
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		ws.SetSharedData(AnchorDirectoryReferenceIDKey, "project")
		ws.SetSharedData(EverydayRootKey, directoryid.At(f.root))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestDesktopScreenshotReviewIsNarrowAndRechecksChoices(t *testing.T) {
	f := guidedDesktopFixture(t)
	const shot = "Screenshot 2026-06-01 at 11.52.05 AM.png"
	desktopFile(t, f.root, shot, "one")
	desktopFile(t, f.root, "other.pdf", "two")
	if err := os.Mkdir(filepath.Join(f.root, "Private"), 0o750); err != nil {
		t.Fatal(err)
	}
	source, _, err := f.h.desktopSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	for _, captures := range []bool{false, true} {
		if _, err := f.h.desktopListing(t.Context(), source, "", 0, nil, captures); err != ErrSourceChanged {
			t.Fatalf("listing without a root witness: %v", err)
		}
	}
	const filter = "view=screenshots"
	desktopReadQuery(t, f, 403, "?"+filter+"&more=1")
	v := desktopReadQuery(t, f, 200, "?"+filter)
	if len(v.Rows) != 1 || v.Rows[0].Name != shot || !v.Rows[0].Capture || v.Revision != "" || v.Visit != "" || len(v.History) > 0 || len(v.Work) > 0 || len(v.Shortcuts) > 0 || v.Undo != nil {
		t.Fatalf("unexpected projection: %+v", v)
	}
	requireMacMove(t)
	keep := func(row desktopRow, want int) {
		req := desktopRequest{Action: "keep", Items: []linkedMoveBodyItem{{row.Name, row.Selection}}}
		res, _ := f.send(t, func(w http.ResponseWriter, r *http.Request) { r.URL.RawQuery = filter; f.h.DesktopAction(w, r) }, req)
		if res.Code != want {
			t.Fatalf("keep %s: %d %s", row.Name, res.Code, res.Body)
		}
	}
	for _, row := range desktopRead(t, f, 200).Rows {
		if row.Name == "other.pdf" {
			keep(row, 409)
		}
	}
	keep(v.Rows[0], 200)
	keep(v.Rows[0], 409)
	again := desktopReadQuery(t, f, 200, "?"+filter)
	if len(again.Rows) != 1 || !again.Rows[0].Kept || len(again.History) != 0 {
		t.Fatalf("stale or broad projection: %+v", again)
	}
}

func TestDesktopGuidedMoveRespectsWorkGroupsAndUndo(t *testing.T) {
	requireMacMove(t)
	f := guidedDesktopFixture(t)
	docs := realDir(t, t.TempDir(), "Documents")
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		_, err := ws.linkFolderForWriting(DirectoryReference{ID: "docs", WorkspaceID: ws.ID, Name: "Documents", Path: docs})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := f.accessOf(t, "docs"); got != LinkedFolderWrite {
		t.Fatalf("destination access: %s", got)
	}
	const shot = "Screenshot 2026-06-01 at 12.10.05.png"
	const grouped = "Screenshot 2026-06-01 at 12.10.06.png"
	desktopFile(t, f.root, shot, "one")
	desktopFile(t, f.root, grouped, "two")
	desktopFile(t, f.root, "note.txt", "other")
	group := deskRequest(desktopRead(t, f, 200), "group", grouped, "note.txt")
	group.Title = "In progress"
	sendDesk(t, f, group, 200)
	const filter = "view=screenshots"
	handler := func(w http.ResponseWriter, r *http.Request) { r.URL.RawQuery = filter; f.h.DesktopAction(w, r) }
	v := desktopReadQuery(t, f, 200, "?"+filter)
	if len(v.Rows) != 1 || v.Rows[0].Name != shot || v.GroupedCaptures != 1 || len(v.Places) != 1 {
		t.Fatalf("unexpected items or destinations: %+v", v)
	}
	req := deskRequest(v, "move", shot)
	req.Place = &v.Places[0]
	res, reply := f.send(t, handler, req)
	if res.Code != 200 || reply["approval"] == nil {
		t.Fatal(res.Body)
	}
	desktopExpect(t, f.root, shot, "one")
	req.Approval = reply["approval"].(string)
	res, reply = f.send(t, handler, req)
	if res.Code != 200 || reply["undo"] == nil {
		t.Fatal(res.Body)
	}
	desktopExpect(t, docs, shot, "one")
	desktopExpect(t, f.root, grouped, "two")
	after := desktopReadQuery(t, f, 200, "?"+filter)
	if len(after.Rows) != 0 || after.GroupedCaptures != 1 {
		t.Fatalf("lost grouped count: %+v", after)
	}
	if _, answer := undo(t, f, reply["move_id"].(string)); answer.Back != 1 {
		t.Fatal(answer)
	}
	desktopExpect(t, f.root, shot, "one")
}

func TestDesktopGuidedReviewRejectsReplacedDesktop(t *testing.T) {
	f := guidedDesktopFixture(t)
	const name = "Screenshot 2026-01-01 at 00.00.00.png"
	desktopFile(t, f.root, name, "original")
	const view = "?view=screenshots"
	desktopReadQuery(t, f, 200, view)
	if err := os.Rename(f.root, filepath.Join(t.TempDir(), "original")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(f.root, 0o700); err != nil {
		t.Fatal(err)
	}
	desktopFile(t, f.root, name, "replacement")
	desktopReadQuery(t, f, 409, view)
	// A valid selection from the ordinary Files surface cannot authorize
	// a guided action on the replacement either.
	requireMacMove(t)
	current := desktopRead(t, f, 200)
	req := deskRequest(current, "keep", name)
	req.Revision = ""
	res, _ := f.send(t, func(w http.ResponseWriter, r *http.Request) {
		r.URL.RawQuery = "view=screenshots"
		f.h.DesktopAction(w, r)
	}, req)
	if res.Code != 409 {
		t.Fatal(res.Body)
	}
	desktopExpect(t, f.root, name, "replacement")
}

func TestDesktopGuidedReviewDoesNotProbeChildDirectories(t *testing.T) {
	f := guidedDesktopFixture(t)
	const shot = "Screenshot 2026-01-01 at 00.00.00.png"
	desktopFile(t, f.root, shot, "one")
	// Even a directory named like a screenshot is outside this review.
	private := filepath.Join(f.root, "Screenshot 2026-01-02 at 00.00.00.png")
	if err := os.Mkdir(private, 0o000); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chmod(private, 0o700) }()
	v := desktopReadQuery(t, f, 200, "?view=screenshots")
	if v.Status == "Check incomplete" || len(v.Rows) != 1 || v.Rows[0].Name != shot {
		t.Fatalf("unexpected review: %+v", v)
	}
}
