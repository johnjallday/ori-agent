package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type fakeHomeUpgrades struct {
	status     *homeupgrade.Operation
	statusErr  error
	review     homeupgrade.Review
	reviewErr  error
	commit     homeupgrade.Operation
	commitErr  error
	attempt    homeupgrade.Attempt
	attemptErr error
	calls      []string
}

func (f *fakeHomeUpgrades) Attempt(_ context.Context, owner, pluginID, token string) (homeupgrade.Attempt, error) {
	f.calls = append(f.calls, "attempt "+owner+" "+pluginID+" "+token)
	return f.attempt, f.attemptErr
}

func (f *fakeHomeUpgrades) Status(_ context.Context, owner, pluginID string) (*homeupgrade.Operation, error) {
	f.calls = append(f.calls, "status "+owner+" "+pluginID)
	return f.status, f.statusErr
}

func (f *fakeHomeUpgrades) Review(_ context.Context, owner, pluginID string) (homeupgrade.Review, error) {
	f.calls = append(f.calls, "review "+owner+" "+pluginID)
	return f.review, f.reviewErr
}

func (f *fakeHomeUpgrades) Commit(_ context.Context, owner, pluginID, token string) (homeupgrade.Operation, error) {
	f.calls = append(f.calls, "commit "+owner+" "+pluginID+" "+token)
	return f.commit, f.commitErr
}

func providerUpgradeRequest(t *testing.T, handler func(http.ResponseWriter, *http.Request), method, homeID, suffix, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "/api/workspaces/"+homeID+"/assistant-program/provider-upgrade"+suffix, strings.NewReader(body))
	req.SetPathValue("workspaceID", homeID)
	rr := httptest.NewRecorder()
	handler(rr, req)
	return rr
}

func TestAssistantProviderUpgradeHTTP(t *testing.T) {
	handler, store, station, _ := assistantPortfolioHTTPFixture(t)
	handler.currentUserID = func(context.Context) (string, error) { return station.OwnerUserID, nil }
	pin := workspace.AssistantProgramHomeOwner{PluginID: "music-project-management", PluginVersion: "0.1.0", ProgramID: "portfolio-guide",
		HomeSchemaVersion: 1, HomeVersion: 1, DeclarationDigest: strings.Repeat("a", 64), PluginGeneration: 1, ComponentFingerprint: strings.Repeat("b", 64)}
	if err := store.Update(station.ID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		state.HomeProvider = &pin
		current.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Without the service the Home has no upgrade surface at all.
	if rr := providerUpgradeRequest(t, handler.GetAssistantProviderUpgrade, http.MethodGet, station.ID, "", ""); rr.Code != http.StatusNotFound {
		t.Fatalf("unwired status = %d %s", rr.Code, rr.Body.String())
	}

	fake := &fakeHomeUpgrades{
		review: homeupgrade.Review{Token: "review-1", ExpiresAt: time.Now().Add(time.Minute), Plan: homeupgrade.Plan{
			PluginID: pin.PluginID, FromVersion: "0.1.0", ToVersion: "0.1.1",
			Programs: []homeupgrade.PlanProgram{{ProgramID: "portfolio-guide", RolePrompts: []projecttemplates.HomeRolePromptChange{
				{RoleID: "guide", Label: "Guide", Old: "Coordinate.", New: "Coordinate the library."},
			}}},
			Homes: []homeupgrade.PlanHome{{HomeID: station.ID, Name: "Portfolio Base", Projects: []homeupgrade.PlanProject{{ID: "p1", Name: "Song One"}},
				Agents: []homeupgrade.PlanAgent{{RoleID: "guide", RoleLabel: "Guide", AgentName: "Guide", Profile: homeupgrade.AgentReplace, HomeCopy: homeupgrade.AgentReplace}}}},
		}, Trust: plugin.TrustReport{Skills: []string{"music-project-management"}}},
		commit: homeupgrade.Operation{ID: "op-1", Status: homeupgrade.StatusSucceeded, Plan: homeupgrade.Plan{FromVersion: "0.1.0", ToVersion: "0.1.1"}},
	}
	handler.SetHomePackageUpgrades(fake, func() plugin.UpdateSnapshot {
		return plugin.UpdateSnapshot{Updates: []plugin.UpdateAvailability{{Name: pin.PluginID, InstalledVersion: "0.1.0", AvailableVersion: "0.1.1", Available: true}}}
	})

	rr := providerUpgradeRequest(t, handler.GetAssistantProviderUpgrade, http.MethodGet, station.ID, "", "")
	var status providerUpgradeView
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &status) != nil || !status.Available ||
		status.AvailableVersion != "0.1.1" || status.InstalledVersion != "0.1.0" || status.Operation != nil {
		t.Fatalf("status = %d %s", rr.Code, rr.Body.String())
	}
	current, _ := store.Get(station.ID)
	summary, err := handler.buildAssistantProgramSummary(current, nil)
	if err != nil || summary.ProviderUpgrade == nil || !summary.ProviderUpgrade.Available {
		t.Fatalf("Base summary lacks the upgrade: %#v, %v", summary.ProviderUpgrade, err)
	}

	rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
	var review providerUpgradeReviewView
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || review.Token != "review-1" ||
		len(review.Roles) != 1 || review.Roles[0].New != "Coordinate the library." || len(review.Homes) != 1 ||
		review.Homes[0].Projects[0] != "Song One" || review.Skills[0] != "music-project-management" {
		t.Fatalf("review = %d %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), station.ID) {
		t.Fatalf("review disclosed workspace IDs: %s", rr.Body.String())
	}
	// A guidance-only release adds nothing; one that adds a profile card says
	// so in one sentence, with the card's own title.
	if len(review.Additions) != 0 || strings.Contains(rr.Body.String(), "additions") {
		t.Fatalf("a guidance-only review listed additions: %s", rr.Body.String())
	}
	fake.review.Plan.Programs[0].AddsHomeProfile, fake.review.Plan.Programs[0].HomeProfileTitle = true, "Your studio"
	rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || len(review.Additions) != 1 ||
		review.Additions[0] != "Adds a Your studio card to this Base. Nothing is detected or read until you open it." {
		t.Fatalf("additive review = %d %s", rr.Code, rr.Body.String())
	}
	fake.review.Plan.Programs[0].AddsHomeProfile, fake.review.Plan.Programs[0].HomeProfileTitle = false, ""
	fake.review.Plan.Programs[0].AddsStudioQuestions = true
	rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || len(review.Additions) != 1 || !strings.Contains(review.Additions[0], "studio setup questions") {
		t.Fatalf("studio questions review = %d %s", rr.Code, rr.Body.String())
	}
	fake.review.Plan.Programs[0].AddsStudioQuestions = false
	fake.review.Plan.Programs[0].AddedDefaultHomeName = "New studio"
	word := projecttemplates.HomeDisplayWordChange{Label: "Workspace type", Old: "Music Production Home", New: "Music Production Base"}
	fake.review.Plan.Programs[0].DisplayWords = []projecttemplates.HomeDisplayWordChange{word}
	rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || len(review.Additions) != 1 ||
		review.Additions[0] != "Suggests “New studio” for new Bases. Existing names stay the same." ||
		len(review.DisplayWords) != 1 || review.DisplayWords[0] != word {
		t.Fatalf("creation default review = %d %s", rr.Code, rr.Body.String())
	}
	fake.review.Plan.IconChanged = true
	for icon, want := range map[string]string{"candidate-thumbnail": "Updates the plugin icon.", "": "Restores Ori’s default plugin icon."} {
		fake.review.Trust.IconPNG = icon
		rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
		review = providerUpgradeReviewView{}
		if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || review.IconPNG != icon ||
			len(review.Additions) != 2 || review.Additions[1] != want {
			t.Fatalf("plugin icon change: %d %s", rr.Code, rr.Body.String())
		}
	}
	fake.review.Plan.IconChanged, fake.review.Trust.IconPNG = false, ""
	// The review says what the release does to its full-page tab, so a tab the
	// installed release already has is never shown as added (#1032).
	fake.review.Trust.Dashboard = &plugin.DashboardDisclosure{Label: "Songs"}
	for _, kind := range []string{"", homeupgrade.DashboardChanged, homeupgrade.DashboardAdded} {
		fake.review.Plan.DashboardPageChange = kind
		rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
		review = providerUpgradeReviewView{}
		if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || review.Dashboard == nil ||
			review.DashboardPageChange != kind || (kind == "") == strings.Contains(rr.Body.String(), "dashboard_page_change") {
			t.Fatalf("page change %q review = %d %s", kind, rr.Code, rr.Body.String())
		}
	}
	fake.review.Trust.Dashboard, fake.review.Plan.DashboardPageChange = nil, ""
	// Each Base says what happens to its own description when the type
	// description changes, and nothing when it does not.
	for _, action := range []string{"", homeupgrade.DescriptionReplace, homeupgrade.DescriptionKeep} {
		fake.review.Plan.Homes[0].Description = action
		rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
		review = providerUpgradeReviewView{}
		if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &review) != nil || len(review.Homes) != 1 ||
			review.Homes[0].Description != action || (action == "") == strings.Contains(rr.Body.String(), `"description"`) {
			t.Fatalf("description %q review = %d %s", action, rr.Code, rr.Body.String())
		}
	}
	fake.review.Plan.Homes[0].Description = ""
	for title, want := range map[string]string{
		"":         "Adds a profile card to this Base. Nothing is detected or read until you open it.",
		"Our room": "Adds an Our room card to this Base. Nothing is detected or read until you open it.",
	} {
		if got := providerUpgradeProfileAddition(title); got != want {
			t.Fatalf("addition(%q) = %q", title, got)
		}
	}
	if rr := providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", `{"extra":1}`); rr.Code != http.StatusBadRequest {
		t.Fatalf("unknown review field accepted: %d", rr.Code)
	}

	if rr := providerUpgradeRequest(t, handler.CommitAssistantProviderUpgrade, http.MethodPost, station.ID, "/commit", `{"token":""}`); rr.Code != http.StatusBadRequest {
		t.Fatalf("empty token = %d", rr.Code)
	}
	rr = providerUpgradeRequest(t, handler.CommitAssistantProviderUpgrade, http.MethodPost, station.ID, "/commit", `{"token":"review-1"}`)
	var operation providerUpgradeOperationView
	if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &operation) != nil || operation.Status != homeupgrade.StatusSucceeded || operation.ToVersion != "0.1.1" {
		t.Fatalf("commit = %d %s", rr.Code, rr.Body.String())
	}
	if last := fake.calls[len(fake.calls)-1]; last != "commit "+station.OwnerUserID+" "+pin.PluginID+" review-1" {
		t.Fatalf("commit reached the service as %q", last)
	}

	// Refusals are coded; a stopped operation is returned with its ID.
	fake.reviewErr = homeupgrade.ErrPinMismatch
	rr = providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), `"code":"home_upgrade_pin_mismatch"`) {
		t.Fatalf("pin mismatch = %d %s", rr.Code, rr.Body.String())
	}
	fake.commit = homeupgrade.Operation{ID: "op-2", Status: homeupgrade.StatusReconcileRequired, Outcome: homeupgrade.Outcome{Reason: "The plugin replacement stopped partway."}}
	fake.commitErr = errors.Join(homeupgrade.ErrReconcileRequired, errors.New("disk full"))
	rr = providerUpgradeRequest(t, handler.CommitAssistantProviderUpgrade, http.MethodPost, station.ID, "/commit", `{"token":"review-2"}`)
	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), `"code":"home_upgrade_reconcile_required"`) ||
		!strings.Contains(rr.Body.String(), `"id":"op-2"`) || strings.Contains(rr.Body.String(), "disk full") {
		t.Fatalf("reconcile = %d %s", rr.Code, rr.Body.String())
	}
	fake.status = &fake.commit
	rr = providerUpgradeRequest(t, handler.GetAssistantProviderUpgrade, http.MethodGet, station.ID, "", "")
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"status":"reconcile_required"`) {
		t.Fatalf("status during reconciliation = %d %s", rr.Code, rr.Body.String())
	}

	// Another owner cannot see or drive this Home's upgrade.
	handler.currentUserID = func(context.Context) (string, error) { return "someone-else", nil }
	if rr := providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}"); rr.Code != http.StatusNotFound {
		t.Fatalf("other owner = %d", rr.Code)
	}
}
