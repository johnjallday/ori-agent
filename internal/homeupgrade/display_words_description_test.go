package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Base's description is copied from the type description when it is
// created. A reviewed wording release that changes the type description
// changes it too, but only while it is still that copy.

func (h *harness) setBaseDescription(t *testing.T, description string) {
	t.Helper()
	if err := h.store.Update(h.homeID, func(w *workspace.Workspace) error { w.Description = description; return nil }); err != nil {
		t.Fatal(err)
	}
}

func (h *harness) baseDescriptions(t *testing.T) (primary, folder string) {
	t.Helper()
	home, err := h.store.Get(h.homeID)
	if err != nil {
		t.Fatal(err)
	}
	copy, err := h.store.FileStore().Get(h.homeID)
	if err != nil {
		t.Fatal(err)
	}
	return home.Description, copy.Description
}

func TestWordingUpgradeRefreshesAnUneditedBaseDescription(t *testing.T) {
	h := newHarness(t)
	next := wordingTarget(h)
	// The fixture's older release has no type description, so a Base made
	// from it has none of its own either: it is still the copy.
	if primary, _ := h.baseDescriptions(t); primary != "" {
		t.Fatalf("fixture Base description = %q", primary)
	}
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	if got := review.Plan.Homes[0].Description; got != DescriptionReplace {
		t.Fatalf("review says %q, want replace", got)
	}
	if primary, _ := h.baseDescriptions(t); primary != "" {
		t.Fatal("the review changed the description")
	}
	if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
		t.Fatalf("commit: %s, %v", op.Status, err)
	}
	if primary, folder := h.baseDescriptions(t); primary != next.StationDescription || folder != next.StationDescription {
		t.Fatalf("description = %q (folder %q), want %q", primary, folder, next.StationDescription)
	}
	home, err := h.store.Get(h.homeID)
	if err != nil {
		t.Fatal(err)
	}
	if home.Name != "Music Production Home" {
		t.Fatalf("the Base was renamed to %q", home.Name)
	}
}

func TestWordingUpgradeKeepsAnEditedBaseDescription(t *testing.T) {
	h := newHarness(t)
	wordingTarget(h)
	h.setBaseDescription(t, "Where my songs live.")
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	if got := review.Plan.Homes[0].Description; got != DescriptionKeep {
		t.Fatalf("review says %q, want keep", got)
	}
	if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
		t.Fatalf("commit: %s, %v", op.Status, err)
	}
	if primary, folder := h.baseDescriptions(t); primary != "Where my songs live." || folder != "Where my songs live." {
		t.Fatalf("edited description lost: %q (folder %q)", primary, folder)
	}
}

// An upgrade interrupted after the release was replaced, before the Base
// moved, is finished by recovery from the plan saved in SQLite, description
// included.
func TestRecoveryRefreshesTheDescriptionTheReviewNamed(t *testing.T) {
	h := newRecoveryHarness(t)
	next := wordingTarget(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	op, err := h.service.claim(t.Context(), "interrupted", "local", review.Token, review.Plan)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.service.replace(t.Context(), &op, &h.plugins.target); err != nil {
		t.Fatal(err)
	}
	if primary, _ := h.baseDescriptions(t); primary != "" {
		t.Fatal("the description changed before the Base moved")
	}
	if err := h.service.Recover(t.Context()); err != nil {
		t.Fatal(err)
	}
	if primary, folder := h.baseDescriptions(t); primary != next.StationDescription || folder != next.StationDescription {
		t.Fatalf("after recovery: %q (folder %q)", primary, folder)
	}
}

// An edit after the review changes what the upgrade would do, so the commit
// asks for a new review instead of acting on the old one.
func TestWordingUpgradeRefusesAReviewOlderThanADescriptionEdit(t *testing.T) {
	h := newHarness(t)
	wordingTarget(h)
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	h.setBaseDescription(t, "Where my songs live.")
	if _, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); !errors.Is(err, ErrReviewStale) || h.plugins.replaced != 0 {
		t.Fatalf("commit after an edit = %v, replacements %d", err, h.plugins.replaced)
	}
	again, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil || again.Plan.Homes[0].Description != DescriptionKeep {
		t.Fatalf("second review: %+v, %v", again.Plan.Homes, err)
	}
}

// A release whose type description stays the same says nothing about the
// Base's description and leaves it alone.
func TestWordingUpgradeWithTheSameTypeDescriptionLeavesTheBaseDescription(t *testing.T) {
	h := newHarness(t)
	next := wordingTarget(h)
	next.StationDescription = ""
	review, err := h.service.Review(t.Context(), "local", testPlugin)
	if err != nil {
		t.Fatal(err)
	}
	if got := review.Plan.Homes[0].Description; got != "" {
		t.Fatalf("review says %q for an unchanged type description", got)
	}
	if op, err := h.service.Commit(t.Context(), "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
		t.Fatalf("commit: %s, %v", op.Status, err)
	}
	if primary, _ := h.baseDescriptions(t); primary != "" {
		t.Fatalf("description = %q", primary)
	}
}
