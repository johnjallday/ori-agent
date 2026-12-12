package homeupgrade

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
)

// A Base offered a wording release and, newest, one that also changes the
// dashboard (the rename's 0.12.0 and tags-by-kind's 0.13.0, seen from
// 0.11.0) cannot take both in one review: a wording change never rides with
// a changed dashboard. It takes the newest release the upgrade accepts, then
// the newer one in its own review (tags-by-kind 2.1).

// stepTargets makes next (0.1.1) a wording release and adds 0.1.2, the same
// wording with a file tree: the newest, offered first.
func stepTargets(t *testing.T, h *harness) {
	t.Helper()
	wordingTarget(h)
	var newest plugin.SurfaceContribution
	encoded, err := json.Marshal(h.plugins.next.WorkspaceSurfaces)
	if err != nil || json.Unmarshal(encoded, &newest) != nil {
		t.Fatal("copy surfaces")
	}
	newest.Version = "0.1.2"
	newest.Dashboard = songTree(lastSavedColumn)
	newest.RequiresHostFeatures = append(newest.RequiresHostFeatures, plugin.HostFeaturePluginDashboardV1, plugin.HostFeaturePluginDashboardTreeV1)
	installed := h.plugins.next
	installed.Version, installed.ContentGeneration, installed.ComponentFingerprint, installed.WorkspaceSurfaces = "0.1.2", 3, strings.Repeat("c", 64), &newest
	middle := h.plugins.target
	h.plugins.target = Target{Inspection: plugin.ReplacementTarget{
		Descriptor:  plugin.PluginDescriptor{Name: testPlugin, Version: "0.1.2", WorkspaceSurfaces: &newest, Skills: middle.Inspection.Descriptor.Skills},
		Fingerprint: installed.ComponentFingerprint,
	}}
	h.plugins.earlier = []Target{middle}
	h.plugins.installs = map[string]plugin.InstalledPlugin{"0.1.2": installed}
}

func TestReviewStepsToTheNewestReleaseTheUpgradeAccepts(t *testing.T) {
	h := newHarness(t)
	stepTargets(t, h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a Base offered both releases was refused: %v", err)
	}
	if review.Plan.ToVersion != "0.1.1" || len(review.Plan.Programs[0].DisplayWords) == 0 ||
		review.Plan.DashboardChange != "" || review.Plan.DashboardTreeChange != "" {
		t.Fatalf("first review = to %s, words %d, dashboard %q/%q", review.Plan.ToVersion,
			len(review.Plan.Programs[0].DisplayWords), review.Plan.DashboardChange, review.Plan.DashboardTreeChange)
	}
	if operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("first commit = %#v, %v", operation, err)
	}
	if h.plugins.installed.Version != "0.1.1" || h.homeState(t).HomeProvider.PluginVersion != "0.1.1" {
		t.Fatalf("after the first step: installed %s, Base %s", h.plugins.installed.Version, h.homeState(t).HomeProvider.PluginVersion)
	}
	// The newer release now comes in its own review: the tree, no wording.
	review, err = h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("the second step was refused: %v", err)
	}
	if review.Plan.ToVersion != "0.1.2" || len(review.Plan.Programs[0].DisplayWords) != 0 ||
		review.Plan.DashboardTreeChange != DashboardAdded {
		t.Fatalf("second review = to %s, words %d, tree %q", review.Plan.ToVersion,
			len(review.Plan.Programs[0].DisplayWords), review.Plan.DashboardTreeChange)
	}
	if operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("second commit = %#v, %v", operation, err)
	}
	if h.plugins.installed.Version != "0.1.2" || h.homeState(t).HomeProvider.PluginVersion != "0.1.2" || h.plugins.replaced != 2 {
		t.Fatalf("after both steps: installed %s, Base %s, %d replacements", h.plugins.installed.Version,
			h.homeState(t).HomeProvider.PluginVersion, h.plugins.replaced)
	}
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrCurrent) {
		t.Fatalf("a Base on the newest release: %v, want ErrCurrent", err)
	}
}

// With no release between, the refusal stands and nothing is recorded.
func TestReviewRefusesWhenNoNewerReleaseIsAccepted(t *testing.T) {
	h := newHarness(t)
	stepTargets(t, h)
	h.plugins.earlier = nil
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("review err = %v, want ErrNotGuidanceOnly", err)
	}
	var reviews int
	if err := h.db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM home_package_upgrade_review`).Scan(&reviews); err != nil || reviews != 0 {
		t.Fatalf("reviews recorded = %d (%v)", reviews, err)
	}
}

// Commit walks again; landing on another release than the review's is stale
// and installs nothing.
func TestCommitIsStaleWhenTheWalkChoosesAnotherRelease(t *testing.T) {
	h := newHarness(t)
	stepTargets(t, h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil || review.Plan.ToVersion != "0.1.1" {
		t.Fatalf("review = %s, %v", review.Plan.ToVersion, err)
	}
	// The newest release is now one the upgrade takes on its own.
	h.plugins.target.Inspection.Descriptor.WorkspaceSurfaces.Dashboard = nil
	h.plugins.target.Inspection.Descriptor.WorkspaceSurfaces.RequiresHostFeatures =
		h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures
	if _, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); !errors.Is(err, ErrReviewStale) || h.plugins.replaced != 0 {
		t.Fatalf("commit err = %v, replacements %d; want ErrReviewStale and none", err, h.plugins.replaced)
	}
}

// Any other failure while choosing is the upgrade being unavailable, never a
// slide to an older release.
func TestReviewReportsAFailedCheckAsUnavailable(t *testing.T) {
	h := newHarness(t)
	h.plugins.targetErr = errors.New("reviewed release 0.1.1 could not be verified")
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("review err = %v, want ErrUnavailable", err)
	}
}
