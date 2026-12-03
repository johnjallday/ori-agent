package pluginhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
)

func requestsAnswer(t *testing.T, h *Handler) (int, []outsidefetch.RecordEntry) {
	t.Helper()
	rr := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/plugins/dashboard-demo/requests", nil)
	request.SetPathValue("name", "dashboard-demo")
	h.RequestsHandler(rr, request)
	var body struct {
		Requests []outsidefetch.RecordEntry `json:"requests"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &body)
	return rr.Code, body.Requests
}

// PRD 37 and 38: the details page reads the plugin's newest requests, and
// uninstalling the plugin deletes its record.
func TestDetailsListTheRequestsAndUninstallDeletesThem(t *testing.T) {
	f := newKeyFixture(t)
	log := outsidefetch.NewRequestLog(t.TempDir())
	f.h.SetRequestLog(log)
	if code, entries := requestsAnswer(t, f.h); code != http.StatusOK || len(entries) != 0 {
		t.Fatalf("empty record = %d %+v", code, entries)
	}
	at := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	log.Record(outsidefetch.RecordEntry{At: at, PluginID: "dashboard-demo", WorkspaceID: "ws-1", Host: "reqres.in", Path: "/api/users", Status: 200, Size: 812, KeyAttached: true})
	log.Record(outsidefetch.RecordEntry{At: at.Add(time.Second), PluginID: "dashboard-demo", WorkspaceID: "ws-1", Host: "example.org", Path: "/", Code: outsidefetch.CodeHostNotDeclared})
	code, entries := requestsAnswer(t, f.h)
	if code != http.StatusOK || len(entries) != 2 || entries[0].Code != outsidefetch.CodeHostNotDeclared || !entries[1].KeyAttached {
		t.Fatalf("record = %d %+v", code, entries)
	}

	rr := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodDelete, "/api/plugins/dashboard-demo", nil)
	request.SetPathValue("name", "dashboard-demo")
	f.h.UninstallHandler(rr, request)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"requests_deleted":true`) {
		t.Fatalf("uninstall = %d %s", rr.Code, rr.Body.String())
	}
	if remaining, _ := log.List("dashboard-demo"); len(remaining) != 0 {
		t.Fatalf("the record survived the uninstall: %+v", remaining)
	}
	if code, _ := requestsAnswer(t, f.h); code != http.StatusNotFound {
		t.Fatalf("record of an uninstalled plugin = %d", code)
	}
}
