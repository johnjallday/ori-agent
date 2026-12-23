package personalhqhttp

import (
	"context"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestBuildStationScopesAndReplaysMembership(t *testing.T) {
	h, sessions := newTestHandler(t)
	store := workspace.NewInMemoryStore()
	h.SetStationStore(store)
	createWorkspace(t, sessions, "hq", session.WorkspaceKindWorkspace, session.WorkspaceStatusActive)
	if _, err := h.service.Designate(context.Background(), "", "hq"); err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "HQ"})
	ws.ID = "hq"
	ws.SetSharedData("connection", "unchanged")
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	build := func(id, key string, want int) {
		t.Helper()
		rec := httptest.NewRecorder()
		h.BuildStation(rec, httptest.NewRequest("POST", "/api/personal-hq/stations", strings.NewReader(fmt.Sprintf(`{"workspace_id":%q,"station":%q}`, id, key))))
		if rec.Code != want {
			t.Fatalf("%s %s: %d %s", id, key, rec.Code, rec.Body.String())
		}
	}
	build("other", "email", 409)
	build("hq", "file-janitor", 400)
	build("hq", "email", 200)
	before, err := store.Get("hq")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := before.SharedData[personalhq.BuiltStationsKey]; ok {
		t.Fatal("legacy HQ was rewritten")
	}
	if err := store.Update("hq", func(ws *workspace.Workspace) error {
		ws.SharedData[personalhq.BuiltStationsKey] = []string{}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	build("hq", "calendar-ops", 200)
	build("hq", "calendar-ops", 200)
	build("hq", "daily-brief", 200)
	build("hq", "contacts", 200)
	after, err := store.Get("hq")
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(after.SharedData[personalhq.BuiltStationsKey]) != "[calendar-ops daily-brief contacts]" || after.SharedData["connection"] != "unchanged" || !reflect.DeepEqual(before.Layout, after.Layout) {
		t.Fatal("build changed more than membership or lost a station")
	}
}
