package server

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
)

// lookProvider is one configured destination; where moves it.
type lookProvider struct {
	suggestionTextProvider
	where string
	tools bool
}

func (p *lookProvider) Capabilities() llm.ProviderCapabilities {
	return llm.ProviderCapabilities{SupportsIsolatedChat: true, SupportsTools: p.tools}
}
func (p *lookProvider) BoundedTextConfiguration() string { return p.where }

func TestEverydayLookModelNamesWhatEachLookUses(t *testing.T) {
	b, id := suggestionLeadWith(t, types.Settings{Provider: "anthropic", Model: "claude-test"})
	provider := &lookProvider{where: "here", tools: true}
	b.llmFactory.Register("claude", provider)
	turns := folderAgentTurns{builder: b}
	named := map[bool]string{}
	for _, names := range []bool{false, true} {
		model, ok := b.everydayLookModel(id, "Avery", names)
		if !ok || model.Model != "claude-test (Anthropic)" || model.Pin == "" {
			t.Fatalf("names=%v: %+v %v", names, model, ok)
		}
		if _, ok := b.everydayLookModel(id, "Somebody", names); ok {
			t.Fatal("named a model for an agent that is not here")
		}
		named[names] = model.Pin
	}
	if len(provider.requests) != 0 {
		t.Fatal("naming the model asked it something")
	}
	ask := func() error {
		if _, _, err := turns.Model(t.Context(), id, "Avery"); err != nil {
			return err
		}
		_, err := b.askDocumentsNames(context.Background(), id, "Avery", "system", "{}")
		return err
	}
	// Held on what was named, both ways work; moved elsewhere, neither sends.
	release := b.lookModels.hold(id, named[true])
	if named[true] != named[false] || ask() != nil || len(provider.requests) != 1 {
		t.Fatalf("held on its own model: %d requests", len(provider.requests))
	}
	provider.where = "elsewhere"
	if _, _, err := turns.Model(t.Context(), id, "Avery"); !errors.Is(err, folderlook.ErrModelChanged) {
		t.Fatalf("the turn: %v", err)
	}
	if _, err := b.askDocumentsNames(t.Context(), id, "Avery", "system", "{}"); !errors.Is(err, folderlook.ErrModelChanged) || len(provider.requests) != 1 {
		t.Fatalf("the names: %v, %d requests", err, len(provider.requests))
	}
	if model, _ := b.everydayLookModel(id, "Avery", false); model.Pin == named[false] {
		t.Fatal("the same pin for another destination")
	}
	release()
	if err := ask(); err != nil {
		t.Fatalf("after the look: %v", err)
	}
	// A provider that cannot call tools still reviews names, and only that.
	provider.tools = false
	if _, ok := b.everydayLookModel(id, "Avery", false); ok {
		t.Fatal("named a model that cannot look")
	}
	if _, ok := b.everydayLookModel(id, "Avery", true); !ok {
		t.Fatal("no model for Documents")
	}
}
