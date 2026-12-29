package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func getGuide(t *testing.T, h *Handler, id string, code int) baseGuide {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "[::1]:1234"
	r.SetPathValue("workspaceID", id)
	w := httptest.NewRecorder()
	h.BaseGuide(w, r)
	if w.Code != code {
		t.Fatalf("got %d expected %d: %s", w.Code, code, w.Body)
	}
	var g baseGuide
	if err := json.Unmarshal(w.Body.Bytes(), &g); err != nil {
		t.Fatal(err)
	}
	return g
}

func newGuidedBase(t *testing.T) (*Handler, *workspace.Workspace, baseGuide) {
	t.Helper()
	h, base := newInterestBase(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	getGuide(t, h, base.ID, 404)
	if err := h.fillOrdinaryWorkspaceRole(base, roleStaffingInput{RoleID: groupManagerRoleID, Mode: roleStaffingModeCreate, Name: "Alex"}); err != nil {
		t.Fatal(err)
	}
	ws, err := h.workspaceTaskStore.Get(base.ID)
	if err != nil {
		t.Fatal(err)
	}
	g := getGuide(t, h, ws.ID, 200)
	if g.Manager != "Alex" || g.Revision == "" || g.Draft != nil || g.Confirmed != nil {
		t.Fatal("expected fresh offer")
	}
	return h, ws, g
}

func TestBaseGuidePrivatePauseConfirmAndEdit(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	id := ws.ID
	instance := guideInstance(ws, ws.OwnerUserID)
	contextFor := func(name, instance string) string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, id, name, instance)
	}
	a := guideAction{Action: "later", Revision: g.Revision}
	welcomePost(t, id, h.BaseGuide, a, 200, &g)
	if !getGuide(t, h, id, 200).Later {
		t.Fatal("lost dismissal")
	}
	welcomePost(t, id, h.BaseGuide, a, 409, nil)
	p := &basePreferences{Purpose: "Renovate", Areas: []string{"Kitchen", "Bath"}, Help: []string{guideHelp[1]}}
	a = guideAction{Action: "pause", Revision: g.Revision, Step: 3, Preferences: p}
	welcomePost(t, id, h.BaseGuide, a, 200, nil)
	g = getGuide(t, h, id, 200)
	if g.Step != 3 || g.Draft.Purpose != p.Purpose || g.Later || contextFor("Alex", instance) != "" {
		t.Fatal("pause exposed a draft or lost progress")
	}
	a.Action = "confirm"
	welcomePost(t, id, h.BaseGuide, a, 409, nil)
	a.Revision = g.Revision
	welcomePost(t, id, h.BaseGuide, a, 200, nil)
	g = getGuide(t, h, id, 200)
	if g.Step != 0 || g.Draft != nil || g.Confirmed == nil || !strings.Contains(contextFor("Alex", instance), "Kitchen") || contextFor("Alex", "another") != "" || contextFor("Other", instance) != "" {
		t.Fatal("wrong confirmation scope")
	}
	a.Revision, a.Action, p.Purpose = g.Revision, "pause", "Private edit"
	welcomePost(t, id, h.BaseGuide, a, 200, nil)
	g = getGuide(t, h, id, 200)
	if strings.Contains(contextFor("Alex", instance), "Private") || !strings.Contains(contextFor("Alex", instance), "Renovate") {
		t.Fatal("draft replaced confirmed profile")
	}
	welcomePost(t, id, h.BaseGuide, guideAction{Action: "discard", Revision: g.Revision}, 200, nil)
	if saved := getGuide(t, h, id, 200); saved.Draft != nil || saved.Confirmed == nil {
		t.Fatal("discard removed confirmed data")
	}
}

func TestBaseGuideRefusesUnreviewedOrStaleBinding(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	a := guideAction{Action: "confirm", Revision: g.Revision, Preferences: &basePreferences{Purpose: "Home"}}
	h.SetHireLookCheck(nil)
	welcomePost(t, ws.ID, h.BaseGuide, a, 403, nil)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	for _, p := range []*basePreferences{nil, {}, {Purpose: "x", Help: []string{"start a schedule"}}, {Purpose: "x", Areas: []string{"House", "house"}}, {Purpose: strings.Repeat("x", 601)}} {
		welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "confirm", Revision: g.Revision, Preferences: p}, 400, nil)
	}
	ag, ok, err := h.workspaceStore.GetWorkspaceAgent(ws.ID, "Alex")
	if err != nil || !ok {
		t.Fatal("missing workspace manager")
	}
	ag.Status = types.AgentStatusDisabled
	if err := h.workspaceStore.SaveWorkspaceAgent(ws.ID, "Alex", ag); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 404, nil)
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	getGuide(t, h, ws.ID, 404)
}

func TestBaseGuideSuggestsOnlyFromReviewedText(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	a := guideAction{Action: "preview", Revision: g.Revision, Preferences: &basePreferences{Purpose: "Remodel", Areas: []string{"Private"}}, Titles: []string{"Faucet"}}
	welcomePost(t, ws.ID, h.BaseGuide, a, 503, nil)
	calls := 0
	pin := "first"
	h.SetWelcomePlanner(func(id, name string) WelcomePlanner {
		if id != ws.ID || name != "Alex" {
			t.Fatal("wrong recipient")
		}
		return WelcomePlanner{Provider: "provider", Model: "model", Pin: pin, Send: func(_ context.Context, system, payload string) (string, error) {
			calls++
			if payload != `{"purpose":"Remodel","titles":["Faucet"]}` || system != guideInstructions {
				t.Fatalf("unexpected data %s", payload)
			}
			return `{"areas":["Plumbing"]}`, nil
		}}
	})
	var preview struct{ Review string }
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	a.Action, a.Review = "suggest", preview.Review
	pin = "another"
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	pin = "first"
	a.Titles[0] = "Changed"
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Titles[0] = "Faucet"
	var response basePreferences
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &response)
	if calls != 1 || len(response.Areas) != 1 || response.Areas[0] != "Plumbing" || getGuide(t, h, ws.ID, 200).Revision != g.Revision {
		t.Fatal("invalid suggestion or unexpected write")
	}
	for _, raw := range []string{`{"areas":["A"],"grant":"all"}`, `{"areas":["one"," ONE "]}`, `{"areas":["x"]}{}`, `{"areas":[""]}`, `{"areas":["one\ntwo"]}`} {
		if len(guideSuggestions(raw)) != 0 {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestBaseGuideRacingFirstSaveAndManagerChange(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	ctx := t.Context()
	old, err := h.readBaseGuide(ctx, ws, ws.OwnerUserID)
	if err != nil {
		t.Fatal(err)
	}
	a := guideAction{Action: "confirm", Revision: g.Revision, Preferences: &basePreferences{Purpose: "First plan"}}
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &g)
	if h.saveBaseGuide(ctx, ws, old, nil) == nil {
		t.Fatal("stale save won")
	}
	a.Revision = g.Revision
	if err := h.workspaceTaskStore.Update(ws.ID, func(w *workspace.Workspace) error {
		w.AgentInstances[0].ID = "different-instance"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	if fresh := getGuide(t, h, ws.ID, 200); fresh.Confirmed != nil || fresh.Revision == g.Revision {
		t.Fatal("new manager inherited prior preferences")
	}
}

func TestBaseGuideCanPauseBeforeAnswering(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	a := guideAction{Action: "pause", Revision: g.Revision, Step: 1, Preferences: &basePreferences{}}
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &g)
	if g.Draft == nil || g.Draft.Purpose != "" || g.Step != 1 {
		t.Fatal("missing empty draft")
	}
	a.Revision, a.Step = g.Revision, 2
	welcomePost(t, ws.ID, h.BaseGuide, a, 400, nil)
	a.Action = "confirm"
	welcomePost(t, ws.ID, h.BaseGuide, a, 400, nil)
}

func TestBaseGuideRefusesNonlocalDraftReadsAndWrites(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	a := guideAction{Action: "pause", Step: 1, Revision: g.Revision, Preferences: &basePreferences{Purpose: "Private plan"}}
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, nil)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		r := httptest.NewRequest(method, "http://localhost/", nil)
		r.RemoteAddr = "192.0.2.1:1234"
		r.SetPathValue("workspaceID", ws.ID)
		w := httptest.NewRecorder()
		h.BaseGuide(w, r)
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "Private plan") {
			t.Fatalf("nonlocal %s returned %d %s", method, w.Code, w.Body)
		}
	}
	h.SetHireLookCheck(func(*http.Request) bool { return false })
	getGuide(t, h, ws.ID, http.StatusForbidden)
}

func TestBaseGuideRemovingEveryNameRequiresFreshReview(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	calls := 0
	h.SetWelcomePlanner(func(id, name string) WelcomePlanner {
		return WelcomePlanner{Provider: "test", Model: "local", Pin: "model", Send: func(_ context.Context, _, payload string) (string, error) {
			calls++
			if payload != `{"purpose":"Renovate","titles":[]}` {
				t.Fatalf("unexpected request %s", payload)
			}
			return `{"areas":["Design"]}`, nil
		}}
	})
	a := guideAction{Action: "preview", Revision: g.Revision, Preferences: &basePreferences{Purpose: "Renovate"}, Titles: []string{"Removed"}}
	var result struct{ Review string }
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	a.Action, a.Review, a.Titles = "suggest", result.Review, []string{}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Action, a.Review = "preview", ""
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &result)
	if calls != 0 {
		t.Fatal("preview contacted the model")
	}
	a.Action, a.Review = "suggest", result.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, nil)
	if calls != 1 {
		t.Fatal("expected a single purpose-only suggestion request")
	}
}
