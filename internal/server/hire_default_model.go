package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// hireDefaultModelMu keeps two hires that each found no default model from
// both saving theirs: the second sees the first one's and leaves it.
var hireDefaultModelMu sync.Mutex

// defaultModelSet reports whether Ori has a default model at all, including
// one whose provider cannot run right now. A hire never replaces it.
func (b *ServerBuilder) defaultModelSet() bool {
	return b != nil && b.configManager != nil && b.configManager.IsSystemModelConfigured()
}

// errNoDefaultModelSettings: this server has no settings to save a default
// model in.
var errNoDefaultModelSettings = &agenthttp.SystemModelSaveError{Err: errors.New("no settings to save the default model in")}

// saveDefaultModelIfUnset saves provider and model as Ori's default model,
// with the checks a Settings save makes (agenthttp.ApplySystemModel), while
// none is set (hire-asks-for-model). With a default already set it changes
// nothing and succeeds. Otherwise the error is ApplySystemModel's.
func (b *ServerBuilder) saveDefaultModelIfUnset(provider, model, reasoningEffort, why string) error {
	if b == nil || b.configManager == nil {
		return errNoDefaultModelSettings
	}
	hireDefaultModelMu.Lock()
	defer hireDefaultModelMu.Unlock()
	if b.defaultModelSet() {
		return nil
	}
	var providers agenthttp.ProviderAvailability
	if b.llmFactory != nil {
		providers = b.llmFactory
	}
	if err := agenthttp.ApplySystemModel(b.configManager, providers, b.st, provider, model, reasoningEffort); err != nil {
		logger.Warn("Could not save a chosen model as the default model", logger.Fields{
			"provider": provider, "model": model, "for": why, "error": err.Error(),
		})
		return err
	}
	logger.Info("Saved a chosen model as the default model", logger.Fields{"provider": provider, "model": model, "for": why})
	return nil
}

// saveHireDefaultModel is saveDefaultModelIfUnset for a hire: its error is a
// hireModelRefusal, and nothing is hired after one.
func (b *ServerBuilder) saveHireDefaultModel(provider, model, reasoningEffort string) error {
	if err := b.saveDefaultModelIfUnset(provider, model, reasoningEffort, "hire"); err != nil {
		return defaultModelRefusalFor(err, "so nothing was hired")
	}
	return nil
}

// hireModelRefusal is why a chosen model could not become Ori's default
// model, in the words the dialog that chose it shows.
type hireModelRefusal struct {
	status  int
	code    string
	message string
}

func (r hireModelRefusal) Error() string { return r.message }

// defaultModelRefusalFor words a failed save; outcome says what did not
// happen because of it ("so nothing was hired").
func defaultModelRefusalFor(err error, outcome string) hireModelRefusal {
	var unavailable *agenthttp.UnavailableProviderError
	var saveFailure *agenthttp.SystemModelSaveError
	switch {
	case errors.Is(err, agenthttp.ErrSystemModelIncomplete):
		return hireModelRefusal{status: http.StatusBadRequest, code: "agent_model_required",
			message: "Choose the model this agent runs on. It also becomes Ori's default model."}
	case errors.As(err, &unavailable):
		return hireModelRefusal{status: http.StatusBadRequest, code: "agent_model_unavailable",
			message: providerDisplayName(unavailable.Provider, unavailable.Provider) +
				" is not available here, " + outcome + ". Choose another model, or connect it in Settings."}
	case errors.As(err, &saveFailure):
		return hireModelRefusal{status: http.StatusServiceUnavailable, code: "model_save_failed",
			message: "Ori could not save its default model, " + outcome + ". Try again."}
	default:
		return hireModelRefusal{status: http.StatusBadRequest, code: "agent_model_invalid",
			message: "Ori cannot use that model as its default, " + outcome + ". Choose another."}
	}
}

// DefaultModelSet and SaveDefaultModel make the folder card's Hire section ask
// for a model when Ori has none (folderagent.DefaultModeler).
func (h folderAgentHiring) DefaultModelSet() bool { return h.builder.defaultModelSet() }

func (h folderAgentHiring) SaveDefaultModel(_ context.Context, provider, model string) error {
	err := h.builder.saveHireDefaultModel(provider, model, "")
	var refusal hireModelRefusal
	if errors.As(err, &refusal) {
		return &folderagent.Refusal{Code: refusal.code, Status: refusal.status, Message: refusal.message}
	}
	return err
}

// hireDefaultModelForRoles is the same save for a workspace's role dialog
// (PUT /api/workspaces/{id}/roles/{role} with save_default_model).
func (b *ServerBuilder) hireDefaultModelForRoles(provider, model, reasoningEffort string) error {
	err := b.saveHireDefaultModel(strings.TrimSpace(provider), strings.TrimSpace(model), reasoningEffort)
	var refusal hireModelRefusal
	if errors.As(err, &refusal) {
		return &sessionhttp.HireDefaultModelRefusal{Status: refusal.status, Code: refusal.code, Message: refusal.message}
	}
	return err
}
