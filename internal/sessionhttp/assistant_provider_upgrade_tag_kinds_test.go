package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/homeupgrade"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The review of a release that gives the tags field kinds names them and the
// starter words (tags-by-kind R31); a release newer than the review's is said
// to come in its own review (2.1).
func TestProviderUpgradeReviewNamesTheKindsAndALaterRelease(t *testing.T) {
	handler, store, station, _ := assistantPortfolioHTTPFixture(t)
	handler.currentUserID = func(context.Context) (string, error) { return station.OwnerUserID, nil }
	pin := workspace.AssistantProgramHomeOwner{PluginID: "music-project-management", PluginVersion: "0.11.0", ProgramID: "portfolio-guide",
		HomeSchemaVersion: 1, HomeVersion: 1, DeclarationDigest: strings.Repeat("a", 64), PluginGeneration: 1, ComponentFingerprint: strings.Repeat("b", 64)}
	if err := store.Update(station.ID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		state.HomeProvider = &pin
		current.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	fake := &fakeHomeUpgrades{review: homeupgrade.Review{Token: "review-1", ExpiresAt: time.Now().Add(time.Minute), Plan: homeupgrade.Plan{
		PluginID: pin.PluginID, FromVersion: "0.11.0", ToVersion: "0.13.0",
		Programs: []homeupgrade.PlanProgram{{ProgramID: "portfolio-guide", TagKinds: &homeupgrade.PlanTagKinds{
			FieldLabel: "Tags", Noun: "Song", Added: true, Kinds: []string{"Genre", "Type", "Mood"}, Words: 19}}},
	}}}
	available := "0.13.0"
	handler.SetHomePackageUpgrades(fake, func() plugin.UpdateSnapshot {
		return plugin.UpdateSnapshot{Updates: []plugin.UpdateAvailability{{Name: pin.PluginID, InstalledVersion: "0.11.0",
			AvailableVersion: available, Available: true}}}
	})
	review := func() providerUpgradeReviewView {
		t.Helper()
		rr := providerUpgradeRequest(t, handler.ReviewAssistantProviderUpgrade, http.MethodPost, station.ID, "/review", "{}")
		var view providerUpgradeReviewView
		if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &view) != nil {
			t.Fatalf("review = %d %s", rr.Code, rr.Body.String())
		}
		return view
	}
	view := review()
	if len(view.Additions) != 1 || view.Additions[0] != "Tags get kinds: Genre, Type, Mood, with 19 starter words. Every song keeps its tags." {
		t.Fatalf("additions = %q", view.Additions)
	}
	if view.LaterVersion != "" {
		t.Fatalf("the newest release named itself as later: %q", view.LaterVersion)
	}
	// A later release appends words and a kind.
	fake.review.Plan.Programs[0].TagKinds = &homeupgrade.PlanTagKinds{FieldLabel: "Tags", Noun: "Song", Kinds: []string{"Era"}, Words: 3}
	if got := review().Additions[0]; got != "Tags get more kinds: Era, and 3 starter words in all. Every song keeps its tags." {
		t.Fatalf("appended kinds = %q", got)
	}
	fake.review.Plan.Programs[0].TagKinds = &homeupgrade.PlanTagKinds{FieldLabel: "Tags", Noun: "Song", Words: 1}
	if got := review().Additions[0]; got != "Tags get 1 starter word more. Every song keeps its tags." {
		t.Fatalf("appended words = %q", got)
	}
	// A Base stepping onto the rename hears that the newest comes next.
	fake.review.Plan.ToVersion = "0.12.0"
	fake.review.Plan.Programs[0].TagKinds = nil
	if view := review(); view.LaterVersion != "0.13.0" || len(view.Additions) != 0 {
		t.Fatalf("stepping review = later %q additions %q", view.LaterVersion, view.Additions)
	}
}
