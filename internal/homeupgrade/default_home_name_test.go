package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestAddingNewHomeNameLeavesHomeAndChildInPlace(t *testing.T) {
	for _, name := range []string{"Music Production Home", "Fixture Mix Room"} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			old := h.homeState(t)
			if err := h.store.Update(h.homeID, func(w *workspace.Workspace) error { w.Name = name; return nil }); err != nil {
				t.Fatal(err)
			}
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].DefaultHomeName = "Music Production"
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeCreationNameV1)
			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if err != nil {
				t.Fatal(err)
			}
			if review.Plan.Programs[0].AddedDefaultHomeName != "Music Production" || review.Plan.Homes[0].Name != name {
				t.Fatal("review did not distinguish current and proposed names")
			}
			if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
				t.Fatalf("commit status %s: %v", op.Status, err)
			}
			home, err := h.store.Get(h.homeID)
			if err != nil {
				t.Fatal(err)
			}
			child, err := h.store.Get(h.childID)
			if err != nil {
				t.Fatal(err)
			}
			state := home.GetAssistantProgramState()
			link, pin := h.childPins(t)
			if home.Name != name || child.ParentID != home.ID || state.Key != old.Key || state.Declaration.StationName != old.Declaration.StationName ||
				*state.HomeProvider != h.to() || link != h.to() || pin != h.to() {
				t.Fatal("existing name, placement, identity or provider pin was lost")
			}
		})
	}
}

func TestHomeCreationDefaultIsOnlyAnAdditiveUpgrade(t *testing.T) {
	h := newHarness(t)
	h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures = append(h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures, plugin.HostFeatureHomeCreationNameV1)
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("feature alone was accepted: %v", err)
	}
	for _, tc := range []struct{ name, before, after, station string }{
		{"change default", "New studio", "Another studio", ""},
		{"remove default", "New studio", "", ""},
		{"adding default does not authorize station rename", "", "New studio", "Other"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0]
			old.DefaultHomeName = tc.before
			next := projecttemplates.CloneAssistantProgramHome(old)
			next.DefaultHomeName = tc.after
			if tc.station != "" {
				next.StationName = tc.station
			}
			if _, err := projecttemplates.AcceptedHomeChange(old, next, false); !errors.Is(err, projecttemplates.ErrHomeUpgradeNotGuidanceOnly) {
				t.Fatal("non-additive change accepted")
			}
		})
	}
}
