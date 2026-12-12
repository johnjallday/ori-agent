package homeupgrade

import (
	"errors"
	"reflect"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// Tags by kind (tags-by-kind 2.1): a Base whose tags field had no kinds takes a
// release that gives it kinds through the reviewed update, and a later release
// may only append words or kinds. Every other change to a card field stays
// refused.

func musicTagKinds() *projecttemplates.ProjectCardTagKinds {
	return &projecttemplates.ProjectCardTagKinds{
		{ID: "genre", Label: "Genre", Words: []string{"hiphop", "r&b", "pop", "rock", "electronic", "house", "ambient", "jazz"}},
		{ID: "type", Label: "Type", Words: []string{"beat", "song", "instrumental", "remix", "cover", "sketch"}},
		{ID: "mood", Label: "Mood", Words: []string{"dark", "melodic", "upbeat", "chill", "heavy"}},
	}
}

// musicTagsCard is the card of music 0.9.0 to 0.12.0: the three fields and Tags.
func musicTagsCard() *projecttemplates.ProjectCardDeclaration {
	card := musicCard()
	card.Fields = append(card.Fields, tagsField)
	return card
}

// pinInstalledTags makes both releases declare the tags card, as 0.9.0 and
// later do, with the tags feature required.
func pinInstalledTags(t *testing.T, h *harness, card *projecttemplates.ProjectCardDeclaration) {
	t.Helper()
	pinInstalledCard(t, h, card)
	for _, surfaces := range []*plugin.SurfaceContribution{h.plugins.installed.WorkspaceSurfaces, h.plugins.next.WorkspaceSurfaces} {
		surfaces.RequiresHostFeatures = append(surfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardTagsFieldV1)
	}
}

func nextTagsField(h *harness) *projecttemplates.ProjectCardField {
	fields := h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard.Fields
	return &fields[len(fields)-1]
}

// giveNextKinds is music 0.13.0's change: the kinds, and their feature, last.
func giveNextKinds(h *harness, kinds *projecttemplates.ProjectCardTagKinds) {
	nextTagsField(h).TagKinds = kinds
	next := h.plugins.next.WorkspaceSurfaces
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardTagKindsV1)
}

func TestUpgradeGivesATagsFieldItsKinds(t *testing.T) {
	h := newHarness(t)
	pinInstalledTags(t, h, musicTagsCard())
	giveNextKinds(h, musicTagKinds())
	wordsBefore := *h.homeState(t).ProjectCardWords
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("a release giving the tags field kinds was refused: %v", err)
	}
	program := review.Plan.Programs[0]
	want := &PlanTagKinds{FieldLabel: "Tags", Noun: "Song", Added: true, Kinds: []string{"Genre", "Type", "Mood"}, Words: 19}
	if !reflect.DeepEqual(program.TagKinds, want) {
		t.Fatalf("plan kinds = %+v, want %+v", program.TagKinds, want)
	}
	// Kinds are no field and no words: no card change is in the plan (the
	// harness's newer release also changes role prompts), and the snapshot
	// agents read is not rewritten.
	if program.AddsProjectCard || len(program.AddsProjectCardFields) != 0 || program.ProjectCardWords != nil ||
		len(program.DisplayWords) != 0 {
		t.Fatalf("plan program = %+v", program)
	}
	operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
	if err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("commit = %#v, %v", operation, err)
	}
	state := h.homeState(t)
	if *state.HomeProvider != h.to() || !reflect.DeepEqual(*state.ProjectCardWords, wordsBefore) {
		t.Fatalf("Home after commit: pin %#v words %#v (before %#v)", state.HomeProvider, state.ProjectCardWords, wordsBefore)
	}
	if link, pin := h.childPins(t); link != h.to() || pin != h.to() {
		t.Fatal("the song did not move with the Base")
	}
	installed := h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0]
	if field, _ := installed.ProjectCard.Field("tags"); !field.TagKinds.Equal(musicTagKinds()) ||
		state.HomeProvider.DeclarationDigest != projecttemplates.AssistantProgramHomeDigest(installed) {
		t.Fatal("the Base's pin does not name the installed declaration with the kinds")
	}
}

// A later release may append words to a kind and a kind after the others; the
// review names what arrives.
func TestUpgradeAcceptsAppendedStarterWordsAndKinds(t *testing.T) {
	h := newHarness(t)
	card := musicTagsCard()
	card.Fields[3].TagKinds = musicTagKinds()
	pinInstalledTags(t, h, card)
	for _, surfaces := range []*plugin.SurfaceContribution{h.plugins.installed.WorkspaceSurfaces, h.plugins.next.WorkspaceSurfaces} {
		surfaces.RequiresHostFeatures = append(surfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardTagKindsV1)
	}
	kinds := musicTagKinds()
	(*kinds)[0].Words = append((*kinds)[0].Words, "drill", "trap")
	*kinds = append(*kinds, projecttemplates.ProjectCardTagKind{ID: "era", Label: "Era", Words: []string{"90s"}})
	nextTagsField(h).TagKinds = kinds
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("appended words and a kind were refused: %v", err)
	}
	want := &PlanTagKinds{FieldLabel: "Tags", Noun: "Song", Kinds: []string{"Era"}, Words: 3}
	if got := review.Plan.Programs[0].TagKinds; !reflect.DeepEqual(got, want) {
		t.Fatalf("plan kinds = %+v, want %+v", got, want)
	}
	// The feature is already required: requiring it again is no set-aside, and
	// a release that keeps its kinds changes nothing here.
	if operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("commit = %#v, %v", operation, err)
	}
}

// The kinds' feature may start being required only by a release that brings
// kinds (R32), and every other change to the field or its kinds is refused.
func TestUpgradeRefusesEveryOtherKindChange(t *testing.T) {
	withKinds := func(h *harness) {
		card := musicTagsCard()
		card.Fields[3].TagKinds = musicTagKinds()
		h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard = card
	}
	for name, test := range map[string]struct {
		installedKinds bool
		mutate         func(h *harness)
	}{
		"the feature without kinds": {mutate: func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardTagKindsV1)
		}},
		"kinds with a renamed field": {mutate: func(h *harness) {
			giveNextKinds(h, musicTagKinds())
			nextTagsField(h).Label = "Labels"
		}},
		"kinds and another feature": {mutate: func(h *harness) {
			giveNextKinds(h, musicTagKinds())
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureBlueprintInputsV1)
		}},
		"a removed kind": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			*kinds = (*kinds)[:2]
			nextTagsField(h).TagKinds = kinds
		}},
		"a renamed kind": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[1].Label = "Form"
			nextTagsField(h).TagKinds = kinds
		}},
		"a kind with a new id": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[1].ID = "form"
			nextTagsField(h).TagKinds = kinds
		}},
		"reordered kinds": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[0], (*kinds)[1] = (*kinds)[1], (*kinds)[0]
			nextTagsField(h).TagKinds = kinds
		}},
		"a kind inserted before the others": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			*kinds = slices.Insert(*kinds, 0, projecttemplates.ProjectCardTagKind{ID: "era", Label: "Era", Words: []string{"90s"}})
			nextTagsField(h).TagKinds = kinds
		}},
		"a removed starter word": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[0].Words = slices.Delete((*kinds)[0].Words, 7, 8)
			nextTagsField(h).TagKinds = kinds
		}},
		"a word inserted before the others": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[2].Words = slices.Insert((*kinds)[2].Words, 0, "sad")
			nextTagsField(h).TagKinds = kinds
		}},
		"a starter word moved to another kind": {installedKinds: true, mutate: func(h *harness) {
			kinds := musicTagKinds()
			(*kinds)[0].Words = (*kinds)[0].Words[:7]
			(*kinds)[2].Words = append((*kinds)[2].Words, "jazz")
			nextTagsField(h).TagKinds = kinds
		}},
		"the kinds withdrawn": {installedKinds: true, mutate: func(h *harness) {
			nextTagsField(h).TagKinds = nil
		}},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			card := musicTagsCard()
			if test.installedKinds {
				card.Fields[3].TagKinds = musicTagKinds()
			}
			pinInstalledTags(t, h, card)
			if test.installedKinds {
				withKinds(h)
				for _, surfaces := range []*plugin.SurfaceContribution{h.plugins.installed.WorkspaceSurfaces, h.plugins.next.WorkspaceSurfaces} {
					surfaces.RequiresHostFeatures = append(surfaces.RequiresHostFeatures, plugin.HostFeatureProjectCardTagKindsV1)
				}
			}
			test.mutate(h)
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("review err = %v, want ErrNotGuidanceOnly", err)
			}
		})
	}
}

// A Base from before the tags field takes a release whose appended Tags
// already has kinds in one review; both features are set aside.
func TestUpgradeAcceptsAnAppendedTagsFieldWithKinds(t *testing.T) {
	h := newHarness(t)
	pinInstalledCard(t, h, musicCard())
	appendTagsToNext(h)
	giveNextKinds(h, musicTagKinds())
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("an appended tags field with kinds was refused: %v", err)
	}
	program := review.Plan.Programs[0]
	if len(program.AddsProjectCardFields) != 1 || program.TagKinds == nil || !program.TagKinds.Added || program.TagKinds.Words != 19 {
		t.Fatalf("plan program = %+v", program)
	}
}

func TestAcceptedHomeChangeSetsKindsAsideWithoutTouchingItsArgument(t *testing.T) {
	current := projecttemplates.AssistantProgramHome{ID: "home", ProjectCard: musicTagsCard(),
		Roles: []projecttemplates.AssistantProgramHomeRole{{ID: "r", SystemPrompt: "a"}}}
	next := projecttemplates.CloneAssistantProgramHome(current)
	next.ProjectCard.Fields[3].TagKinds = musicTagKinds()
	change, err := projecttemplates.AcceptedHomeChange(current, next, false)
	if err != nil || change.TagKinds == nil || change.TagKinds.Words != 19 || change.AddsTagsField ||
		len(change.AddedProjectCardFields) != 0 {
		t.Fatalf("change = %+v %v", change, err)
	}
	if next.ProjectCard.Fields[3].TagKinds == nil || current.ProjectCard.Fields[3].TagKinds != nil {
		t.Fatal("AcceptedHomeChange changed its arguments' kinds")
	}
	same, err := projecttemplates.AcceptedHomeChange(next, projecttemplates.CloneAssistantProgramHome(next), false)
	if err != nil || same.TagKinds != nil {
		t.Fatalf("unchanged kinds = %+v %v", same, err)
	}
}
