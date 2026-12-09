package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Files button invokes this built-in lead skill. Never discover skills on
// disk or start a chat session: neither user instructions nor tools belong in
// a turn that the person approved for selected metadata only.
//
//go:embed skills/suggest-folders/SKILL.md
var folderSuggestionSkill string

// suggestDownloadFolders asks the lead the proposal was bound to when Files
// asked, even if the workspace's lead has changed since.
func (b *ServerBuilder) suggestDownloadFolders(ctx context.Context, id, lead string, input workspace.FolderSuggestionInput) (workspace.FolderSuggestionAnswer, error) {
	answer := workspace.FolderSuggestionAnswer{Lead: strings.TrimSpace(lead)}
	if b.workspaceStore == nil || b.llmFactory == nil || answer.Lead == "" {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	ws, err := b.workspaceStore.Get(id)
	if err != nil || ws == nil {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	definition, err := workspace.NewAgentRuntimeResolver(b.st, b.workspaceStore, nil, nil).ResolveAgentDefinition(answer.Lead, id)
	if err != nil {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	settings := definition.Agent.Settings
	model := strings.TrimSpace(settings.Model)
	// An explicit provider always wins, including a local provider serving a
	// model with a cloud-looking name. Never fall back to the system model.
	providerName := strings.ToLower(strings.TrimSpace(settings.Provider))
	switch providerName {
	case "anthropic":
		providerName = "claude"
	case "":
		providerName = libraryManagerProviderName("", model, b.llmFactory)
	}
	if model == "" || providerName == "" {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	answer.Provider = providerDisplayName(providerName, settings.Provider)
	p, err := b.llmFactory.GetProvider(providerName)
	if err != nil || p == nil {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	answer.Choices, err = askFolderSuggestionSkill(ctx, providerName, p, settings, input)
	return answer, err
}

// suggestionRequest builds the one call a suggestion makes. A bounded text
// provider honours a token cap and a pinned destination. The Codex CLI is
// accepted here, and only here, on a narrower promise approved for this
// names-only call: Ori runs it once per explicit request in its isolated,
// tool-free posture, under the caller's deadline and the reply-size check
// below, without a token cap. A cap the person configured for the lead
// cannot be honoured that way, so it declines before anything is sent.
func suggestionRequest(providerName string, p llm.Provider, settings types.Settings) (llm.ChatRequest, error) {
	req := llm.ChatRequest{
		Model: strings.TrimSpace(settings.Model), ReasoningEffort: settings.ReasoningEffort,
		Isolated: true, SingleAttempt: true, SystemPrompt: folderSuggestionSkill,
	}
	if !p.Capabilities().SupportsIsolatedChat {
		return req, workspace.ErrFolderSuggestionUnsupported
	}
	if bounded, ok := p.(llm.BoundedTextProvider); ok {
		req.ProviderConfiguration = bounded.BoundedTextConfiguration()
		if req.ProviderConfiguration == "" {
			return req, workspace.ErrFolderSuggestionUnsupported
		}
		req.MaxTokens = 4096
		if settings.MaxOutputTokens > 0 {
			req.MaxTokens = min(req.MaxTokens, settings.MaxOutputTokens)
		}
		return req, nil
	}
	if providerName != "codex" {
		return req, workspace.ErrFolderSuggestionUnsupported
	}
	if settings.MaxOutputTokens > 0 {
		return req, workspace.ErrFolderSuggestionCap
	}
	return req, nil
}

func askFolderSuggestionSkill(ctx context.Context, providerName string, p llm.Provider, settings types.Settings, input workspace.FolderSuggestionInput) (map[string]string, error) {
	req, err := suggestionRequest(providerName, p, settings)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(input)
	if err != nil || len(data) > 64<<10 {
		return nil, workspace.ErrFolderSuggestionsUnavailable
	}
	req.Messages = []llm.Message{llm.NewUserMessage(string(data))}
	resp, err := p.Chat(ctx, req)
	if errors.Is(err, llm.ErrCodexUserInstructions) {
		return nil, workspace.ErrFolderSuggestionUserInstructions
	}
	if errors.Is(err, llm.ErrIsolationUnsupported) {
		return nil, workspace.ErrFolderSuggestionUnsupported
	}
	if err != nil {
		return nil, workspace.ErrFolderSuggestionCall
	}
	if resp == nil || len(resp.ToolCalls) > 0 || len(resp.Content) > 64<<10 {
		return nil, workspace.ErrFolderSuggestionReply
	}
	text := strings.TrimSpace(resp.Content)
	if strings.HasPrefix(text, "```json\n") && strings.HasSuffix(text, "\n```") {
		text = strings.TrimSuffix(strings.TrimPrefix(text, "```json\n"), "\n```")
	}
	var raw map[string]*string
	if err := json.Unmarshal([]byte(text), &raw); err != nil {
		return nil, workspace.ErrFolderSuggestionReply
	}
	choices := make(map[string]string, len(input.Files))
	for _, file := range input.Files {
		// A missing decision is not a recommendation to leave the file here.
		if raw[file.Name] == nil {
			return nil, workspace.ErrFolderSuggestionReply
		}
		choices[file.Name] = *raw[file.Name]
	}
	return choices, nil
}
