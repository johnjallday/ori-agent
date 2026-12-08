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

func (b *ServerBuilder) suggestDownloadFolders(ctx context.Context, id string, input workspace.FolderSuggestionInput) (workspace.FolderSuggestionAnswer, error) {
	var answer workspace.FolderSuggestionAnswer
	if b.workspaceStore == nil || b.llmFactory == nil {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	ws, err := b.workspaceStore.Get(id)
	if err != nil || ws == nil || ws.EntryAgentName() == "" {
		return answer, workspace.ErrFolderSuggestionsUnavailable
	}
	answer.Lead = ws.EntryAgentName()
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
	answer.Choices, err = askFolderSuggestionSkill(ctx, p, settings, input)
	return answer, err
}

func askFolderSuggestionSkill(ctx context.Context, p llm.Provider, settings types.Settings, input workspace.FolderSuggestionInput) (map[string]string, error) {
	bounded, ok := p.(llm.BoundedTextProvider)
	if !ok || !p.Capabilities().SupportsIsolatedChat {
		return nil, workspace.ErrFolderSuggestionUnsupported
	}
	configuration := bounded.BoundedTextConfiguration()
	if configuration == "" {
		return nil, workspace.ErrFolderSuggestionUnsupported
	}
	data, err := json.Marshal(input)
	if err != nil || len(data) > 64<<10 {
		return nil, workspace.ErrFolderSuggestionsUnavailable
	}
	maxTokens := 4096
	if settings.MaxOutputTokens > 0 {
		maxTokens = min(maxTokens, settings.MaxOutputTokens)
	}
	resp, err := p.Chat(ctx, llm.ChatRequest{
		Model: strings.TrimSpace(settings.Model), ReasoningEffort: settings.ReasoningEffort,
		Isolated: true, SingleAttempt: true, MaxTokens: maxTokens,
		ProviderConfiguration: configuration, SystemPrompt: folderSuggestionSkill,
		Messages: []llm.Message{llm.NewUserMessage(string(data))},
	})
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
