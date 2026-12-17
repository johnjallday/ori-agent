package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/economy"
)

func TestRetiredFilingRefusesReplaysWithoutResourcesOrCraft(t *testing.T) {
	t.Setenv("ORI_ECONOMY_ENABLED", "true")
	b, handler := newDailyBriefTestServer(t)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	if w := call("POST", "/api/settings/workspace-root", `{"workspace_root":""}`); w.Code != http.StatusOK {
		t.Fatal(w.Body.String())
	}
	if w := postMeetAssistantHire(t, handler); w.Code != http.StatusCreated {
		t.Fatal(w.Body.String())
	}
	if w := call("POST", "/api/personal-hq/setup", `{"name":"Home Base"}`); w.Code >= 300 {
		t.Fatal(w.Body.String())
	}
	if w := call("GET", "/api/progression", ""); w.Code != 200 || strings.Contains(w.Body.String(), `"filing_expansion"`) {
		t.Fatalf("progression %d: %s", w.Code, w.Body.String())
	}
	rows, err := b.sessionStore.ListWorkspaces(t.Context())
	if err != nil || len(rows) == 0 {
		t.Fatalf("HQ: %v", err)
	}
	id := rows[0].ID
	base := "/api/workspaces/" + id
	ledger := economy.NewSQLiteStore(b.sessionStore.DB())
	before, err := ledger.Balances(t.Context())
	if err != nil || before.Craft < 7 {
		t.Fatalf("balance: %+v %v", before, err)
	}
	agents := len(b.st.ListAgents())
	requestID := uuid.NewString()
	for _, tc := range []struct{ path, body string }{
		{"/api/economy/filing-expansion", `{"request_id":"` + requestID + `","cost":7,"creative":false}`},
		{"/api/personal-assistant/setup/file-janitor/accept", `{}`},
		{"/api/personal-assistant/setup/file-janitor/runs/old/prepare-review", `{"monitoring":true}`},
		{"/api/workspaces", `{"name":"Old draft","template_id":"file-janitor"}`},
		{"/api/workspaces", `{"name":"Old draft","template_id":"downloads-janitor"}`},
		{"/api/workspaces/build-sessions/old/janitor-prepare", `{"version":1,"monitoring":true}`},
		{base + "/capabilities/file-janitor/install", `{}`},
		{base + "/capabilities/file-janitor/companion", `{}`},
		{base + "/file-janitor/prepare-review", `{"monitoring":true}`},
		{base + "/downloads-janitor/setup", `{"path":"` + t.TempDir() + `"}`},
	} {
		for range 2 {
			if w := call("POST", tc.path, tc.body); w.Code < 400 || w.Code >= 500 {
				t.Errorf("%s: %d %s", tc.path, w.Code, w.Body.String())
			}
		}
	}
	after, err := ledger.Balances(t.Context())
	if err != nil || before != after {
		t.Fatalf("balance changed: %+v %v", after, err)
	}
	current, err := b.sessionStore.ListWorkspaces(t.Context())
	if err != nil || len(current) != len(rows) || len(b.st.ListAgents()) != agents {
		t.Fatal("replay changed workspace or agent count")
	}
	if w := call("GET", base+"/capabilities", ""); w.Code != 200 || strings.Contains(w.Body.String(), "file-janitor") {
		t.Fatalf("catalog %d: %s", w.Code, w.Body.String())
	}
	status, err := b.fileJanitorService.Status(id)
	if err != nil || status.Applies || status.Settings.RootPath != "" || !status.Settings.AutomationApprovedAt.IsZero() {
		t.Fatalf("unexpected grant: %+v %v", status, err)
	}
}
