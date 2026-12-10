package homeupgrade

import (
	"errors"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// musicCard is the card music 0.5.0 to 0.8.0 declare: Key, Reference tracks
// and Mix notes.
func musicCard() *projecttemplates.ProjectCardDeclaration {
	card := songCardWords()
	card.Fields = []projecttemplates.ProjectCardField{
		{ID: "key", Label: "Key", Kind: projecttemplates.ProjectCardFieldText},
		{ID: "references", Label: "Reference tracks", Kind: projecttemplates.ProjectCardFieldList},
		{ID: "mix_notes", Label: "Mix notes", Kind: projecttemplates.ProjectCardFieldText}}
	return card
}

var tagsField = projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags}

// pinInstalledCard makes the installed release declare card, as 0.5.0 and
// later do, and moves the Home and its song onto that declaration, with the
// words snapshot the Home was created with. The newer release starts from the
// same card.
func pinInstalledCard(t *testing.T, h *harness, card *projecttemplates.ProjectCardDeclaration) {
	t.Helper()
	installed := h.plugins.installed.WorkspaceSurfaces
	installed.AssistantProgramHomes[0].ProjectCard = card.Clone()
	installed.RequiresHostFeatures = append(installed.RequiresHostFeatures, plugin.HostFeatureProjectCardWordsV1)
	next := h.plugins.next.WorkspaceSurfaces
	next.AssistantProgramHomes[0].ProjectCard = card.Clone()
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardWordsV1)

	h.from.DeclarationDigest = projecttemplates.AssistantProgramHomeDigest(installed.AssistantProgramHomes[0])
	pin := h.from
	if err := h.store.Update(h.homeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.HomeProvider = &pin
		state.ProjectCardWords = card.Snapshot(testPlugin, h.from.PluginVersion)
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := h.store.Update(h.childID, func(child *workspace.Workspace) error {
		link := child.GetAssistantProjectLink()
		link.HomeProvider = &pin
		child.SetAssistantProjectLink(link)
		provenance := child.GetTemplateProvenance()
		provenance.GroupRequirement.HomeProvider = &pin
		child.SetTemplateProvenance(provenance)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// appendTagsToNext is music 0.9.0's change: Tags after the card's fields,
// and the host feature that gates it, last.
func appendTagsToNext(h *harness) {
	next := h.plugins.next.WorkspaceSurfaces
	card := next.AssistantProgramHomes[0].ProjectCard
	card.Fields = append(card.Fields, tagsField)
	next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardTagsFieldV1)
}

// home-songs-style 1.4: a Home whose card gains a field takes the release in
// one review that names the field, and the commit gives the Home's own copy
// of the words the new field, so every agent reader sees it.
func TestUpgradeAcceptsAFieldAppendedToTheCard(t *testing.T) {
	for name, setup := range map[string]func(t *testing.T, h *harness){
		"a Home on 0.8.0": func(t *testing.T, h *harness) {
			pinInstalledCard(t, h, musicCard())
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].Roles = slices.Clone(h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0].Roles)
			appendTagsToNext(h)
		},
		"a Home before the sheet": func(t *testing.T, h *harness) {
			pinInstalledCard(t, h, musicCard())
			appendTagsToNext(h)
			next := h.plugins.next.WorkspaceSurfaces
			next.AssistantProgramHomes[0].DefaultHomeName = "Music Production"
			next.AssistantProgramHomes[0].ProjectSheet = keptSheet()
			next.RequiresHostFeatures = append(next.RequiresHostFeatures,
				plugin.HostFeatureHomeCreationNameV1, plugin.HostFeatureHomeSheetV1, plugin.HostFeaturePluginDashboardTreeV1)
			next.Dashboard = songTree(lastSavedColumn, tempoColumn)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			setup(t, h)
			review, err := h.service.Review(t.Context(), "local", testPlugin)
			if err != nil {
				t.Fatalf("a release appending a field was refused: %v", err)
			}
			program := review.Plan.Programs[0]
			if program.AddsProjectCard || len(program.AddsProjectCardFields) != 1 ||
				program.AddsProjectCardFields[0] != (PlanProjectCardField{ID: "tags", Label: "Tags", Kind: "tags"}) ||
				program.ProjectCardNoun != "Song" || program.ProjectCardWords == nil ||
				len(program.ProjectCardWords.Fields) != 4 || program.ProjectCardWords.Version != h.plugins.next.Version {
				t.Fatalf("plan program = %+v", program)
			}
			if words := h.homeState(t).ProjectCardWords; len(words.Fields) != 3 {
				t.Fatalf("review wrote the snapshot: %+v", words.Fields)
			}
			operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token)
			if err != nil || operation.Status != StatusSucceeded {
				t.Fatalf("commit = %#v, %v", operation, err)
			}
			state := h.homeState(t)
			if *state.HomeProvider != h.to() || !state.ProjectCardWords.Valid() || len(state.ProjectCardWords.Fields) != 4 ||
				state.ProjectCardWords.Fields[3] != (workspace.ProjectCardWordsField{ID: "tags", Label: "Tags", Kind: "tags"}) ||
				state.ProjectCardWords.Version != h.plugins.next.Version {
				t.Fatalf("Home after commit: pin %#v words %#v", state.HomeProvider, state.ProjectCardWords)
			}
			if link, pin := h.childPins(t); link != h.to() || pin != h.to() {
				t.Fatal("the song did not move with the Home")
			}
			installed := h.plugins.installed.WorkspaceSurfaces.AssistantProgramHomes[0]
			if len(installed.ProjectCard.Fields) != 4 || state.HomeProvider.DeclarationDigest != projecttemplates.AssistantProgramHomeDigest(installed) {
				t.Fatal("the Home's pin does not name the installed declaration with the field")
			}
		})
	}
}

// A Home from before the card (music 0.1.x to 0.4.0) gets the whole card,
// Tags included, through the added-card class; the tags feature is set aside
// there too.
func TestUpgradeAcceptsAnAddedCardWithATagsField(t *testing.T) {
	h := newHarness(t)
	addProjectCardToNext(h)
	appendTagsToNext(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatalf("an added card with tags was refused: %v", err)
	}
	program := review.Plan.Programs[0]
	if !program.AddsProjectCard || len(program.AddsProjectCardFields) != 0 || program.ProjectCardWords == nil ||
		!slices.ContainsFunc(program.ProjectCardWords.Fields, func(f workspace.ProjectCardWordsField) bool { return f.Kind == "tags" }) {
		t.Fatalf("plan program = %+v", program)
	}
	if operation, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || operation.Status != StatusSucceeded {
		t.Fatalf("commit = %#v, %v", operation, err)
	}
	if words := h.homeState(t).ProjectCardWords; !words.Valid() || words.Fields[len(words.Fields)-1].ID != "tags" {
		t.Fatalf("words after commit = %+v", words)
	}
}

// Any kind may be appended; only tags bring their feature.
func TestUpgradeAcceptsAnAppendedTextFieldWithoutTheTagsFeature(t *testing.T) {
	h := newHarness(t)
	pinInstalledCard(t, h, musicCard())
	card := h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard
	card.Fields = append(card.Fields, projecttemplates.ProjectCardField{ID: "lyrics", Label: "Lyrics", Kind: "list"})
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil || len(review.Plan.Programs[0].AddsProjectCardFields) != 1 {
		t.Fatalf("review = %+v, %v", review.Plan.Programs, err)
	}
	h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures = append(h.plugins.next.WorkspaceSurfaces.RequiresHostFeatures,
		plugin.HostFeatureProjectCardTagsFieldV1)
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
		t.Fatalf("the tags feature came with a text field: %v", err)
	}
}

// The upgrade stays a gate: every other change to an existing card, the
// feature without a tags field, and tags beside a non-Home change are refused.
func TestUpgradeRefusesEveryOtherCardChange(t *testing.T) {
	fields := func(h *harness) *[]projecttemplates.ProjectCardField {
		return &h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard.Fields
	}
	for name, mutate := range map[string]func(h *harness){
		"the tags feature without the field": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardTagsFieldV1)
		},
		"a removed field": func(h *harness) {
			appendTagsToNext(h)
			*fields(h) = slices.Delete(*fields(h), 2, 3)
		},
		"a renamed field": func(h *harness) {
			appendTagsToNext(h)
			(*fields(h))[2].Label = "Notes"
		},
		"a reordered field": func(h *harness) {
			appendTagsToNext(h)
			(*fields(h))[0], (*fields(h))[1] = (*fields(h))[1], (*fields(h))[0]
		},
		"a re-kinded field": func(h *harness) {
			next := h.plugins.next.WorkspaceSurfaces
			(*fields(h))[2].Kind = projecttemplates.ProjectCardFieldTags
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureProjectCardTagsFieldV1)
		},
		"a field inserted, not appended": func(h *harness) {
			appendTagsToNext(h)
			*fields(h) = slices.Insert((*fields(h))[:3], 2, tagsField)
		},
		"a changed noun": func(h *harness) {
			appendTagsToNext(h)
			h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard.Noun = "Track"
		},
		"a changed fact": func(h *harness) {
			appendTagsToNext(h)
			h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard.Facts[1].Unit = "bpm"
		},
		"the card removed": func(h *harness) {
			h.plugins.next.WorkspaceSurfaces.AssistantProgramHomes[0].ProjectCard = nil
		},
		"tags and another feature": func(h *harness) {
			appendTagsToNext(h)
			next := h.plugins.next.WorkspaceSurfaces
			next.RequiresHostFeatures = append(next.RequiresHostFeatures, plugin.HostFeatureBlueprintInputsV1)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			pinInstalledCard(t, h, musicCard())
			mutate(h)
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrNotGuidanceOnly) {
				t.Fatalf("review err = %v, want ErrNotGuidanceOnly", err)
			}
		})
	}
}

func TestAcceptedHomeChangeSetsAppendedFieldsAsideWithoutTouchingItsArgument(t *testing.T) {
	current := projecttemplates.AssistantProgramHome{ID: "home", ProjectCard: musicCard(),
		Roles: []projecttemplates.AssistantProgramHomeRole{{ID: "r", SystemPrompt: "a"}}}
	next := projecttemplates.CloneAssistantProgramHome(current)
	next.ProjectCard.Fields = append(next.ProjectCard.Fields, tagsField)
	change, err := projecttemplates.AcceptedHomeChange(current, next, false)
	if err != nil || change.AddsProjectCard || !change.AddsTagsField || len(change.AddedProjectCardFields) != 1 ||
		change.AddedProjectCardFields[0] != tagsField || change.ProjectCardNoun != "Song" || len(change.RolePrompts) != 0 {
		t.Fatalf("change = %+v %v", change, err)
	}
	if len(next.ProjectCard.Fields) != 4 {
		t.Fatal("AcceptedHomeChange truncated its argument's fields")
	}
	same, err := projecttemplates.AcceptedHomeChange(current, projecttemplates.CloneAssistantProgramHome(current), false)
	if err != nil || same.AddsTagsField || same.AddedProjectCardFields != nil {
		t.Fatalf("an unchanged card = %+v %v", same, err)
	}
}
