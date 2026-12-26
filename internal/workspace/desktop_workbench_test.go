package workspace

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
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
	r := httptest.NewRequest("GET", "http://localhost/desktop", nil)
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
	if view := desktopRead(t, f, 200); view.Status != "In use" || view.Suggestions != 0 {
		t.Fatal(view)
	}
	desktopAge(t, f.root, "letter.pdf", 60*day)
	if view := desktopRead(t, f, 200); view.Status != "Needs attention" || view.Suggestions != 1 {
		t.Fatal(view)
	}
	f.h.SetDesktopCheck(func(string) bool { return false })
	desktopRead(t, f, 409)
}
