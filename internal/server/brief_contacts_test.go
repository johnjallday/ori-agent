package server

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// TestBriefContacts_ThroughTheServer drives the section over the real routes: a
// brief before Beeper is connected, one with it, and what is left after
// Disconnect. There is no address book: this server names no stand-in for it.
func TestBriefContacts_ThroughTheServer(t *testing.T) {
	stand := standin.New()
	desk := httptest.NewServer(stand.Handler())
	t.Cleanup(desk.Close)
	_, port, err := net.SplitHostPort(desk.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	builder, handler := newDailyBriefTestServerWithHome(t, "", func(*ServerBuilder) {
		t.Setenv(beeper.EnvStandInPort, port)
		t.Setenv("ORI_VAULT_PASSPHRASE", "made-up")
		t.Setenv("ORI_MAC_CONTACTS_HELPER", "")
	})
	do := func(method, path, body string) string {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, "http://localhost:8765"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body.String())
		}
		return rec.Body.String()
	}
	var hq struct {
		Status struct {
			WorkspaceID string `json:"workspace_id"`
		} `json:"status"`
	}
	if err := json.Unmarshal([]byte(do("POST", "/api/personal-hq/setup", `{"name":"My HQ"}`)), &hq); err != nil {
		t.Fatal(err)
	}
	do("PUT", "/api/personal-hq/brief/config", `{"timezone":"UTC"}`)
	brief := func() dailybrief.BriefContent {
		t.Helper()
		rev, err := builder.dailyBriefService.RequestGenerationNow(t.Context(), hq.Status.WorkspaceID, "local", dailybrief.TriggerManual)
		if err != nil {
			t.Fatal(err)
		}
		var content dailybrief.BriefContent
		if err := json.Unmarshal([]byte(rev.ContentJSON), &content); err != nil {
			t.Fatal(err)
		}
		return content
	}

	if first := brief(); len(first.Contacts) != 0 || len(stand.Requests()) != 0 {
		t.Fatalf("without a connection: %+v, Beeper was asked %v", first.Contacts, stand.Requests())
	}
	if none := do("GET", "/api/contacts/brief", ""); !strings.Contains(none, `"rows":[]`) {
		t.Fatal(none)
	}

	var connect struct {
		Page string `json:"approval_url"`
	}
	if err := json.Unmarshal([]byte(do("POST", "/api/contacts/connect", "")), &connect); err != nil {
		t.Fatal(err)
	}
	back, err := stand.Answer(connect.Page, true)
	if err != nil {
		t.Fatal(err)
	}
	address, err := url.Parse(back)
	if err != nil {
		t.Fatal(err)
	}
	do("GET", address.RequestURI(), "")
	var status struct {
		Accounts []struct{ Key, Problem string }
	}
	if err := json.Unmarshal([]byte(do("GET", "/api/contacts/status", "")), &status); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, account := range status.Accounts {
		if account.Problem == "" {
			keys = append(keys, account.Key)
		}
	}
	choice, _ := json.Marshal(map[string]any{"accounts": keys})
	do("PUT", "/api/contacts/accounts", string(choice))
	do("POST", "/api/contacts/people/read", "")
	do("POST", "/api/contacts/people/suggest", "")

	content := brief()
	if len(content.Contacts) != 1 || content.Contacts[0].Kind != dailybrief.ContactQuiet || len(content.DataGaps) != 0 {
		t.Fatalf("%+v, gaps %v", content.Contacts, content.DataGaps)
	}
	for _, path := range []string{"/api/personal-hq/brief/current", "/api/personal-hq/brief/history", "/api/workspaces/" + hq.Status.WorkspaceID + "/daily-briefs"} {
		if said := do("GET", path, ""); strings.Contains(said, "Jun") {
			t.Fatalf("%s names somebody: %s", path, said)
		}
	}
	shown := do("GET", "/api/contacts/brief", "")
	if !strings.Contains(shown, `"name":"Jun Park"`) || strings.Contains(shown, standin.ChatMark) || strings.Contains(shown, "_ba_") {
		t.Fatal(shown)
	}

	// Beeper stops: no section in the next brief, and no gap.
	desk.Close()
	if closed := brief(); len(closed.Contacts) != 0 || len(closed.DataGaps) != 0 || closed.OpeningSummary == "" {
		t.Fatalf("%+v", closed)
	}
	do("DELETE", "/api/contacts/connection", "")
	if none := do("GET", "/api/contacts/brief", ""); !strings.Contains(none, `"rows":[]`) {
		t.Fatal(none)
	}
}
