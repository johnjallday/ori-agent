package homeupgrade

import (
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDisplayWordsRebindHomeAndLinkedProjectWithoutRenaming(t *testing.T) {
	for _, name := range []string{"My Studio", "Music Production Home"} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			h := newRecoveryHarness(t)
			next := wordingTarget(h)
			next.Roles[0].SystemPrompt, next.Roles[1].SystemPrompt = newPortfolio, newSample
			if err := h.store.Update(h.homeID, func(w *workspace.Workspace) error { w.Name = name; return nil }); err != nil {
				t.Fatal(err)
			}
			before := h.homeState(t)
			folder := func(id string) string {
				t.Helper()
				p, err := h.store.GetFolderPath(id)
				if err != nil {
					t.Fatal(err)
				}
				return p
			}
			homeFolder, childFolder := folder(h.homeID), folder(h.childID)
			child, err := h.store.Get(h.childID)
			if err != nil {
				t.Fatal(err)
			}
			wantLink, wantSource := child.GetAssistantProjectLink(), child.GetTemplateProvenance()
			pin := h.to()
			wantLink.HomeProvider, wantSource.GroupRequirement.HomeProvider = &pin, &pin
			wantSource.AssistantProgram = next.AssistantProgram()

			review, err := h.service.Review(ctx, "local", testPlugin)
			if err != nil {
				t.Fatal(err)
			}
			if name == "My Studio" {
				if op, err := h.service.Commit(ctx, "local", testPlugin, review.Token); err != nil || op.Status != StatusSucceeded {
					t.Fatalf("commit: %s, %v", op.Status, err)
				}
			} else {
				// Stop after moving only the Base. Recovery has no candidate source;
				// it must finish the exact plan read back from SQLite.
				op, err := h.service.claim(ctx, "interrupted", "local", review.Token, review.Plan)
				if err != nil {
					t.Fatal(err)
				}
				if err := h.service.replace(ctx, &op, &h.plugins.target); err != nil {
					t.Fatal(err)
				}
				u, _ := op.Plan.upgrade(testProgram, op.ID, op.TargetGeneration, h.clock)
				if err := h.service.update(h.homeID, u.RebindHome); err != nil {
					t.Fatal(err)
				}
				if err := h.service.Recover(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := h.service.Commit(ctx, "local", testPlugin, review.Token); !errors.Is(err, ErrCurrent) {
				t.Fatalf("replay = %v", err)
			}
			home, err := h.store.Get(h.homeID)
			if err != nil {
				t.Fatal(err)
			}
			state := home.GetAssistantProgramState()
			if home.Name != name || folder(h.homeID) != homeFolder || folder(h.childID) != childFolder || h.plugins.replaced != 1 ||
				state.StateRevision != before.StateRevision+1 || len(state.ProviderUpgrades) != 1 || *state.HomeProvider != pin || !sameJSON(state.Declaration, next.AssistantProgram()) ||
				!sameJSON(state.HomeBindings, before.HomeBindings) || !sameJSON(state.LinkedProjectIDs, before.LinkedProjectIDs) || state.Key != before.Key {
				t.Fatal("incorrect Base rebind, placement, staffing or replay")
			}
			child, err = h.store.GetFolderWorkspace(h.childID)
			if err != nil {
				t.Fatal(err)
			}
			if child.Name != "Song One" || child.ParentID != home.ID || !sameJSON(child.GetAssistantProjectLink(), wantLink) || !sameJSON(child.GetTemplateProvenance(), wantSource) {
				t.Fatal("linked song lost its name, provider, creation history or reviewed declaration")
			}
			if profile, copy := h.prompts(t, "Portfolio Manager local"); profile != newPortfolio || copy != newPortfolio {
				t.Fatal("reviewed prompt update missing")
			}
			if profile, copy := h.prompts(t, "Sample Librarian local"); profile != editedSample || copy != editedSample {
				t.Fatal("owner's edits lost")
			}
		})
	}
}

// The production SQLite projection can omit provenance even when the folder
// contains it. Review must check that copy before permitting replacement.
func TestDisplayWordsReviewChecksFolderOnlyDeclaration(t *testing.T) {
	h := newHarness(t)
	wordingTarget(h)
	if err := h.primary.Update(h.childID, func(w *workspace.Workspace) error { w.TemplateProvenance = nil; return nil }); err != nil {
		t.Fatal(err)
	}
	if err := h.store.FileStore().Update(h.childID, func(w *workspace.Workspace) error {
		p := w.GetTemplateProvenance()
		p.AssistantProgram.Roles[0].Description = "Unexpected folder-only value"
		w.SetTemplateProvenance(p)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrPinMismatch) || h.plugins.replaced != 0 {
		t.Fatalf("ignored inconsistent portable declaration: %v", err)
	}
}

func TestDisplayWordsRefusesConflictingSavedDeclaration(t *testing.T) {
	for _, target := range []string{"Base", "song", "song with new words but old pin"} {
		t.Run(target, func(t *testing.T) {
			h := newHarness(t)
			next := wordingTarget(h)
			id := h.childID
			if target == "Base" {
				id = h.homeID
			}
			if err := h.store.Update(id, func(w *workspace.Workspace) error {
				if target == "Base" {
					state := w.GetAssistantProgramState()
					state.Declaration.DefaultPrimaryName = "Unexpected primary"
					w.SetAssistantProgramState(state)
				} else {
					p := w.GetTemplateProvenance()
					p.AssistantProgram.HireDescription = "Unexpected instructions"
					if target == "song with new words but old pin" {
						p.AssistantProgram = next.AssistantProgram()
					}
					w.SetTemplateProvenance(p)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := h.service.Review(t.Context(), "local", testPlugin); !errors.Is(err, ErrPinMismatch) || h.plugins.replaced != 0 {
				t.Fatalf("review = %v, replacements = %d", err, h.plugins.replaced)
			}
		})
	}
}
