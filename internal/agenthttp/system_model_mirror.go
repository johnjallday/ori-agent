package agenthttp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/store"
)

// SystemModelWriter is the slice of the configuration manager an agent edit
// needs to keep Settings → System Model in step with the assistant's own
// record. *config.Manager satisfies it.
type SystemModelWriter interface {
	GetSystemModel() (provider, model string)
	SetSystemModel(provider, model string) error
	SetSystemReasoningEffort(effort string) error
	Save() error
}

// ProviderAvailability answers whether a provider is registered on this
// server (API key or runtime present). *llm.Factory satisfies it.
type ProviderAvailability interface {
	GetProvider(name string) (llm.Provider, error)
}

// SetSystemModelWriter wires the settings the System Model lives in, plus the
// provider registry that vets a mirrored provider the way the Settings page
// does. Without a writer, an agent edit never touches the System Model.
func (h *Handler) SetSystemModelWriter(writer SystemModelWriter, providers ProviderAvailability) {
	h.systemModel = writer
	h.providers = providers
}

// systemModelLinkedAgent reports whether name's conversations run on Settings
// → System Model rather than on its own record: the hired personal assistant's
// profile — the agent the Home drawer is named after. Editing its model on the
// Agents page used to change the card and nothing else.
func systemModelLinkedAgent(ctx context.Context, support personalAssistantSupportClassifier, name string) bool {
	return support.isHiredProfile(ctx, name)
}

func (h *Handler) isSystemModelAgent(ctx context.Context, name string) bool {
	return systemModelLinkedAgent(ctx, h.support, name)
}

// systemModelMirror is what an update reports back about the System Model, so
// the editor can say what the assistant's conversations now run on.
type systemModelMirror struct {
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
	Mirrored bool   `json:"mirrored"`
	Reason   string `json:"reason,omitempty"`
}

// mirrorSystemModel writes a system-model agent's provider and model to
// Settings → System Model after the agent record has been saved, so the
// Agents page and Settings cannot disagree about which model the hired
// assistant talks on.
//
// It never clears the System Model: an edit that leaves the provider or model
// empty, names a provider this server has not registered, or fails validation
// is reported in the result and leaves Settings as they were.
func (h *Handler) mirrorSystemModel(record *agent.Agent) *systemModelMirror {
	if h.systemModel == nil || record == nil {
		return nil
	}
	provider := normalizeSystemProviderName(record.Settings.Provider)
	model := strings.TrimSpace(record.Settings.Model)
	out := &systemModelMirror{Provider: provider, Model: model}
	// The agent's reasoning level is already normalized for its provider, so an
	// unknown value can only come from an older record.
	err := ApplySystemModel(h.systemModel, h.providers, h.State, provider, model, record.Settings.ReasoningEffort)
	var unavailable *UnavailableProviderError
	switch {
	case err == nil:
		out.Mirrored = true
	case errors.Is(err, ErrSystemModelIncomplete):
		out.Reason = "the agent has no provider or model, so the Default model was left unchanged"
	case errors.As(err, &unavailable):
		out.Reason = err.Error() + ", so the Default model was left unchanged"
	default:
		out.Reason = err.Error()
	}
	return out
}

// ErrSystemModelIncomplete is ApplySystemModel's refusal of an empty provider
// or model. It never clears the Default model; Settings is the only surface
// that can do that.
var ErrSystemModelIncomplete = errors.New("a provider and a model are both required")

// UnavailableProviderError names a provider this server has not registered
// (no API key or runtime), which the Settings page refuses too.
type UnavailableProviderError struct {
	Provider string
}

func (e *UnavailableProviderError) Error() string {
	return fmt.Sprintf("provider %q is not available on this server", e.Provider)
}

// SystemModelSaveError is a failure to write settings.json after the values
// passed validation: the request was fine and a retry may succeed. Its text is
// the underlying error's.
type SystemModelSaveError struct {
	Err error
}

func (e *SystemModelSaveError) Error() string { return e.Err.Error() }
func (e *SystemModelSaveError) Unwrap() error { return e.Err }

// ApplySystemModel saves provider and model as Settings → Default model with
// the checks a Settings save makes: the provider must be registered on this
// server, the values must pass the settings validation, and the reasoning level
// is kept for Codex only (default medium) and cleared for everyone else. The
// production manager publishes only after the settings have been written.
//
// It is the one vetted write behind both the agent-edit mirror and the
// personal assistant hire. It returns ErrSystemModelIncomplete,
// *UnavailableProviderError, a settings validation error, or a
// *SystemModelSaveError.
func ApplySystemModel(writer SystemModelWriter, providers ProviderAvailability, st store.Store, provider, model, reasoningEffort string) error {
	if writer == nil {
		return errors.New("the Default model cannot be saved on this server")
	}
	provider = normalizeSystemProviderName(provider)
	model = strings.TrimSpace(model)
	if provider == "" || model == "" {
		return ErrSystemModelIncomplete
	}
	if providers != nil {
		if registered, err := providers.GetProvider(provider); err != nil || llm.ToolMissing(registered) {
			return &UnavailableProviderError{Provider: provider}
		}
	}
	// The production manager commits the model and reasoning as one write.
	// Mirroring an agent never grants that provider access to memory.
	if manager, ok := writer.(*config.Manager); ok {
		if err := manager.SaveDefaultModel(provider, model, systemReasoningEffortFor(provider, reasoningEffort), nil); err != nil {
			if errors.Is(err, config.ErrModelSave) {
				return &SystemModelSaveError{Err: err}
			}
			return err
		}
		return nil
	}
	if err := writer.SetSystemModel(provider, model); err != nil {
		return err
	}
	// The effort setting is Codex's; every other provider clears it, exactly as
	// a save on the Settings page does.
	if err := writer.SetSystemReasoningEffort(systemReasoningEffortFor(provider, reasoningEffort)); err != nil {
		return err
	}
	if err := writer.Save(); err != nil {
		return &SystemModelSaveError{Err: err}
	}
	// Saving the Default model creates and aligns no agent: Ori's retired
	// system assistant is never re-created, and nothing stands in for it.
	return nil
}

// normalizeSystemProviderName maps an agent record's provider onto the name
// the System Model and the provider registry use.
func normalizeSystemProviderName(provider string) string {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if provider == "anthropic" {
		return "claude"
	}
	return provider
}

func systemReasoningEffortFor(provider, effort string) string {
	if provider != "codex" {
		return ""
	}
	switch effort = strings.ToLower(strings.TrimSpace(effort)); effort {
	case "low", "medium", "high", "xhigh":
		return effort
	default:
		return "medium"
	}
}
