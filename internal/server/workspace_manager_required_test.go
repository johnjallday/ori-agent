package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

func TestWorkspaceManagerRequired(t *testing.T) {
	for _, tc := range []struct{ name, create, role string }{
		{"ordinary workspace", `{"name":"Brooklyn"}`, "manager"},
		{"group selected", `{"name":"Client work","kind":"group","unstaffed_group":true}`, "group-manager"},
	} {
		t.Run(tc.name, func(t *testing.T) { testManagerRequired(t, tc.create, tc.role) })
	}
}

func testManagerRequired(t *testing.T, create, role string) {
	t.Helper()
	s := newRoutesTestServer(t)
	h := s.Handler()
	do := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s = %d: %.500s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	// An older, untemplated workspace must also have a fillable manager slot.
	var created struct {
		Folder struct {
			ID   string
			Slug string `json:"folder_slug"`
		}
	}
	if err := json.Unmarshal([]byte(do("POST", "/api/workspaces", create, http.StatusCreated)), &created); err != nil {
		t.Fatal(err)
	}
	id := created.Folder.ID
	api := "/api/workspaces/" + id
	roleAPI := api + "/roles/" + role
	page := "/workspaces/" + created.Folder.Slug
	for _, path := range []string{page, page + "/plans"} {
		body := do("GET", path, "", http.StatusOK)
		if !strings.Contains(body, `id="managerSetupAction"`) || strings.Contains(body, `id="workspaceCommandView"`) {
			t.Fatal("workspace served work before setup:", path)
		}
	}
	for _, tc := range []struct{ path, body string }{
		{"/api/chat", `{"question":"hello","agent_name":"Other","route_context":{"workspace_id":"` + id + `"}}`},
		{api + "/runs", `{"profile_id":"general","executor":{"kind":"ori_agent","ref":"Other"},"prompt":"hello"}`},
	} {
		if body := do("POST", tc.path, tc.body, http.StatusConflict); !strings.Contains(body, "Manager") {
			t.Fatalf("no recovery guidance: %s", body)
		}
	}
	if err := workspace.RequireWorkspaceExecution(t.Context(), s.Storage.WorkspaceStore, id, true); err != workspacemanager.ErrManagerRequired {
		t.Fatalf("scheduled work: %v", err)
	}
	do("PUT", roleAPI, `{"mode":"create","name":"Brooklyn Lead"}`, http.StatusOK)
	if err := workspace.RequireWorkspaceExecution(t.Context(), s.Storage.WorkspaceStore, id, true); err != nil {
		t.Fatalf("staffed work: %v", err)
	}
	if body := do("GET", page, "", http.StatusOK); !strings.Contains(body, `id="workspaceCommandView"`) || strings.Contains(body, `id="managerSetupAction"`) {
		t.Fatal("staffed workspace still gated")
	}
	// A stale recovery screen in another tab cannot clear the new Manager.
	do("DELETE", roleAPI+"?missing_manager=1", "", http.StatusConflict)
	do("DELETE", roleAPI, "", http.StatusOK)
	if body := do("GET", page+"/plans", "", http.StatusOK); !strings.Contains(body, `id="managerSetupAction"`) {
		t.Fatal("clearing the role did not restore setup")
	}
}
