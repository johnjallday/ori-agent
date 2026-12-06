package onboardinghttp

import (
	"github.com/johnjallday/ori-agent/internal/onboarding"
	"github.com/johnjallday/ori-agent/internal/onboarding/detector"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreferredToolsAreScopedAndStaleProfileCannotEraseThem(t *testing.T) {
	m := onboarding.NewManager(filepath.Join(t.TempDir(), "state.json"))
	h := &SmartOnboardingHandler{onboardingMgr: m}
	h.SetOnPersonalized(func() { t.Fatal("unexpected personalization completion") })
	req := func(fn http.HandlerFunc, method, body string) int {
		w := httptest.NewRecorder()
		fn(w, httptest.NewRequest(method, "/", strings.NewReader(body)))
		return w.Code
	}
	if got := req(h.AddPreferredTools, "GET", ""); got != 405 {
		t.Fatal(got)
	}
	if got := req(h.AddPreferredTools, "POST", `{"names":[""]}`); got != 400 {
		t.Fatal(got)
	}
	if got := req(h.AddPreferredTools, "POST", `{"names":["Example","example"]}`); got != 200 {
		t.Fatal(got)
	}
	if got := req(h.SavePersonalization, "POST", `{"base_preferred_tools":[],"description":"stale"}`); got != 409 {
		t.Fatal(got)
	}
	p := m.GetUserProfile()
	if len(p.PreferredTools) != 1 || p.Description != "" || !p.InferredAt.IsZero() || !p.PersonalizedAt.IsZero() || m.GetAssistantProgress().Experience != 0 {
		t.Fatalf("unexpected profile change %+v", p)
	}
}

// Saving the choice reviewed from a recent-apps scan is what finishes the Scan
// recent apps quest (quests-one-list FR11): with tools, with none ("Save
// none"), and after a scan that found nothing. An ordinary add is not a review,
// and a review the server does not know is refused before anything is saved.
func TestPreferredToolsRecentAppsReviewFiresOnEverySavedChoice(t *testing.T) {
	m := onboarding.NewManager(filepath.Join(t.TempDir(), "state.json"))
	h := &SmartOnboardingHandler{onboardingMgr: m}
	reviewed := 0
	h.SetOnRecentAppsReviewed(func() { reviewed++ })
	post := func(body string) int {
		w := httptest.NewRecorder()
		h.AddPreferredTools(w, httptest.NewRequest("POST", "/", strings.NewReader(body)))
		return w.Code
	}
	if got := post(`{"names":["Figma"]}`); got != 200 || reviewed != 0 {
		t.Fatalf("an ordinary add: %d, reviewed %d", got, reviewed)
	}
	if got := post(`{"names":["Figma"],"review":"elsewhere"}`); got != 400 || reviewed != 0 {
		t.Fatalf("an unknown review: %d, reviewed %d", got, reviewed)
	}
	if got := post(`{"names":["REAPER"],"review":"recent-use"}`); got != 200 || reviewed != 1 {
		t.Fatalf("a reviewed choice with tools: %d, reviewed %d", got, reviewed)
	}
	if got := post(`{"names":[],"review":"recent-use"}`); got != 200 || reviewed != 2 {
		t.Fatalf("Save none: %d, reviewed %d", got, reviewed)
	}
	if tools := m.GetUserProfile().PreferredTools; len(tools) != 2 {
		t.Fatalf("Save none changed the tools: %v", tools)
	}
}

// A host whose scan found recent-use evidence unavailable says so afterwards,
// so the quest that offers the scan stops applying here.
func TestRecentAppsUnavailableIsRemembered(t *testing.T) {
	h := &SmartOnboardingHandler{}
	if h.RecentAppsUnavailable() != !detector.RecentUseSupported() {
		t.Fatal("a fresh handler should follow the platform alone")
	}
	h.recentUseUnavailable.Store(true)
	if !h.RecentAppsUnavailable() {
		t.Fatal("an unavailable scan was forgotten")
	}
	var none *SmartOnboardingHandler
	if none.RecentAppsUnavailable() {
		t.Fatal("a nil handler claims nothing")
	}
}
