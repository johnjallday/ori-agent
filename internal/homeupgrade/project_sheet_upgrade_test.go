package homeupgrade

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func declaredSheet() *homesheet.Declaration {
	low, high := 1.0, 960.0
	return &homesheet.Declaration{SchemaVersion: 1, Columns: []homesheet.Column{
		{ID: "weight_kg", Type: homesheet.TypeNumber, Limits: &homesheet.Limits{Min: &low, Max: &high}, ConsentGroup: homesheet.GroupDetails},
		{ID: "heavy", Type: homesheet.TypeFlag, ConsentGroup: homesheet.GroupDetails}}}
}

// addSheetToNext turns the newer release into one that adds the sheet and
// starts requiring the host feature that gates it.
func addSheetToNext(h *harness) {
	next := h.plugins.next.WorkspaceSurfaces
	next.AssistantProgramHomes[0].ProjectSheet = declaredSheet()
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeSheetV1)
}

func TestUpgradeAcceptsAReleaseThatAddsASheetAloneAndWithOtherAdditions(t *testing.T) {
	for name, mutate := range map[string]func(h *harness){
		"alone": func(h *harness) {
			h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0] = projecttemplates.CloneAssistantProgramHome(h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0])
			addSheetToNext(h)
		},
		"with guidance":   addSheetToNext,
		"with words":      func(h *harness) { addProjectCardToNext(h); addSheetToNext(h) },
		"with a profile":  func(h *harness) { addSheetToNext(h); addProfileToNext(h) },
		"with a resource": func(h *harness) { addSheetToNext(h); addResourceAttachmentToNext(h) },
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			mutate(h)
			review, err := h.service.Review(context.Background(), "local", testPlugin)
			if err != nil || !review.Plan.Programs[0].AddsProjectSheet {
				t.Fatalf("review = %+v err = %v", review.Plan.Programs, err)
			}
			if name == "with words" && review.Plan.Programs[0].ProjectSheetNounPlural != "Songs" {
				t.Fatalf("the package's own word = %q", review.Plan.Programs[0].ProjectSheetNounPlural)
			}
			if operation, err := h.service.Commit(context.Background(), "local", testPlugin, review.Token); err != nil || operation.Status != StatusSucceeded {
				t.Fatalf("commit = %#v, %v", operation, err)
			}
			installed := h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0]
			state := h.homeState(t)
			if installed.ProjectSheet == nil || *state.HomeProvider != h.to() ||
				state.HomeProvider.DeclarationDigest != projecttemplates.AssistantProgramHomeDigest(installed) {
				t.Fatal("the Home's pin does not name the installed declaration with the sheet")
			}
		})
	}
}

func TestUpgradeRefusesWhatIsNotAnAddedSheet(t *testing.T) {
	for name, mutate := range map[string]func(h *harness){
		"the feature without the section": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureHomeSheetV1)
		},
		"a sheet and a renamed Home": func(h *harness) {
			addSheetToNext(h)
			h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].StationName = "Studio Home"
		},
		"a sheet and another feature": func(h *harness) {
			addSheetToNext(h)
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureBlueprintInputsV1)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			mutate(h)
			if _, err := h.service.Review(context.Background(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("review err = %v, want not guidance only", err)
			}
		})
	}
}

func TestUpgradeRefusesAChangedReducedOrRemovedSheet(t *testing.T) {
	for name, mutate := range map[string]func(next *projecttemplates.AssistantProgramHome){
		"a wider limit": func(next *projecttemplates.AssistantProgramHome) { *next.ProjectSheet.Columns[0].Limits.Max = 961 },
		"another group": func(next *projecttemplates.AssistantProgramHome) {
			next.ProjectSheet.Columns[1].ConsentGroup = homesheet.GroupNames
		},
		"a column added": func(next *projecttemplates.AssistantProgramHome) {
			next.ProjectSheet.Columns = append(next.ProjectSheet.Columns, homesheet.Column{ID: "more", Type: homesheet.TypeFlag, ConsentGroup: homesheet.GroupDetails})
		},
		"a column gone": func(next *projecttemplates.AssistantProgramHome) {
			next.ProjectSheet.Columns = next.ProjectSheet.Columns[:1]
		},
		"the section gone": func(next *projecttemplates.AssistantProgramHome) { next.ProjectSheet = nil },
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			installed := h.plugins.installed.WorkspaceSurfaces
			installed.AssistantProgramHomes[0].ProjectSheet = declaredSheet()
			installed.RequiresHostFeatures = append(installed.RequiresHostFeatures, plugin.HostFeatureHomeSheetV1)
			addSheetToNext(h)
			mutate(&h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0])
			if _, err := h.service.Review(context.Background(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) && !errors.Is(err, ErrPinMismatch) {
				t.Fatalf("review err = %v, want refused", err)
			}
		})
	}
}

func TestAcceptedHomeChangeRecordsAnAddedSheetWithoutChangingItsArgument(t *testing.T) {
	current := projecttemplates.AssistantProgramHome{ID: "home", Roles: []projecttemplates.AssistantProgramHomeRole{{ID: "r", SystemPrompt: "a"}}, ProjectCard: songCardWords()}
	next := projecttemplates.CloneAssistantProgramHome(current)
	next.ProjectSheet = declaredSheet()
	change, err := projecttemplates.AcceptedHomeChange(current, next, false)
	if err != nil || !change.AddsProjectSheet || change.ProjectSheetNounPlural != "Songs" || change.AddsProjectCard {
		t.Fatalf("change = %+v %v", change, err)
	}
	if next.ProjectSheet == nil {
		t.Fatal("AcceptedHomeChange mutated its argument")
	}
}
