package chathttp

import (
	"fmt"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func resolveChatProviderName(agentName string, ag *resolvedChatAgent, factory *llm.Factory) (string, error) {
	if ag == nil || ag.Agent == nil {
		return "", fmt.Errorf("agent %q is unavailable", agentName)
	}

	provider := strings.ToLower(strings.TrimSpace(ag.Settings.Provider))
	switch provider {
	case "":
		// Fall through to model-based inference for providers that have
		// unambiguous model namespaces. Do not implicitly treat empty provider
		// as OpenAI.
	case "anthropic":
		return "claude", nil
	case "openai", "codex", "claude_code", "claude", "gemini", "ollama", "lmstudio", "mlx_lm":
		return provider, nil
	default:
		return "", fmt.Errorf("agent %q has unsupported provider %q", agentName, ag.Settings.Provider)
	}

	model := strings.TrimSpace(ag.Settings.Model)
	if model == "" {
		// An agent without a model already carries Ori's default model here
		// (resolveEffectiveAgent), so there is no default either.
		return "", fmt.Errorf("%s has no model, and Ori has no default model yet. Choose one in Settings → Default model, or give %s a model on the Agents page", agentName, agentName)
	}

	lowerModel := strings.ToLower(model)
	switch {
	case isCodexProviderOrModel("", model):
		return "codex", nil
	case strings.HasPrefix(lowerModel, "claude-"):
		return "claude", nil
	case strings.HasPrefix(lowerModel, "gemini-"):
		return "gemini", nil
	}

	if localProvider := llm.FindLocalProviderByModel(factory, model); localProvider != "" {
		return localProvider, nil
	}

	return "", fmt.Errorf("agent %q has no provider configured. Update the agent settings to select a provider explicitly", agentName)
}
