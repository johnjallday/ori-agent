package config

import (
	"errors"
	"maps"
	"slices"
	"strings"
)

// MemoryProvider identifies a recipient, never a model family. Claude Code
// and Codex are separate recipients from the corresponding API providers.
func MemoryProvider(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "anthropic" {
		name = "claude"
	}
	if !slices.Contains(ValidProviders(), name) {
		return ""
	}
	return name
}

// MemoryDecision holds the provider choice reviewed by the caller. A stale
// modal may not undo a decision saved in another tab.
type MemoryDecision struct {
	Allowed         bool
	Previous        bool
	DefaultProvider string
	DefaultModel    string
}

var ErrModelSave = errors.New("could not save model settings")
var ErrMemoryDecisionChanged = errors.New("memory choice or Default model changed")

func (m *Manager) AllowsMemory(provider string) bool {
	key := MemoryProvider(provider)
	if m == nil || key == "" {
		return false
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.settings.ApprovedMemory[key]
}

// SaveDefaultModel publishes the model and (optionally) its reviewed choice
// together. Failed validation and failed writes leave both live values alone.
func (m *Manager) SaveDefaultModel(provider, model, effort string, decision *MemoryDecision) error {
	provider, model = strings.TrimSpace(provider), strings.TrimSpace(model)
	if err := validateSystemModel(provider, model); err != nil {
		return err
	}
	if provider != "codex" {
		effort = ""
	}
	if provider == "codex" && effort == "" {
		effort = "medium"
	}
	if effort != "" && !slices.Contains([]string{"low", "medium", "high", "xhigh"}, effort) {
		return errors.New("invalid system reasoning effort")
	}
	return m.commitModel(provider, decision, func(settings *Settings) {
		settings.SystemProvider, settings.SystemModel, settings.SystemReasoningEffort = provider, model, effort
	})
}

func (m *Manager) SaveMemoryDecision(provider string, decision MemoryDecision) error {
	return m.commitModel(provider, &decision, nil)
}

func (m *Manager) commitModel(provider string, decision *MemoryDecision, update func(*Settings)) error {
	m.saveMu.Lock()
	defer m.saveMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	previous := m.settings
	if decision != nil {
		key := MemoryProvider(provider)
		if key == "" || previous.ApprovedMemory[key] != decision.Previous || previous.SystemProvider != decision.DefaultProvider || previous.SystemModel != decision.DefaultModel {
			return ErrMemoryDecisionChanged
		}
		m.settings.ApprovedMemory = maps.Clone(previous.ApprovedMemory)
		if m.settings.ApprovedMemory == nil {
			m.settings.ApprovedMemory = make(map[string]bool)
		}
		m.settings.ApprovedMemory[key] = decision.Allowed
	}
	if update != nil {
		update(&m.settings)
	}
	if err := m.validate(); err != nil {
		m.settings = previous
		return err
	}
	if err := m.writeSettings(m.settings, m.hasWritableSecretStoreLocked()); err != nil {
		m.settings = previous
		return errors.Join(ErrModelSave, err)
	}
	return nil
}
