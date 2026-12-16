package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"
	"unicode"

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
	reply, err := askFolderSuggestionSkill(ctx, providerName, p, settings, input)
	answer.Choices, answer.Reasons = reply.Choices, reply.Reasons
	return answer, err
}

// namesOnlyRequest builds the one call a metadata suggestion makes. A bounded text
// provider honours a token cap and a pinned destination. The Codex CLI is
// accepted here on a narrower promise approved for this names-only call
// (Inbox chat has a separate review). Ori runs it once in its isolated,
// tool-free posture, under the caller's deadline and the reply-size check
// below, without a token cap. A cap the person configured for the lead
// cannot be honoured that way, so it declines before anything is sent.
func namesOnlyRequest(providerName string, p llm.Provider, settings types.Settings, prompt string, limit int) (llm.ChatRequest, error) {
	req := llm.ChatRequest{
		Model: strings.TrimSpace(settings.Model), ReasoningEffort: settings.ReasoningEffort,
		Isolated: true, SingleAttempt: true, SystemPrompt: prompt,
	}
	if !p.Capabilities().SupportsIsolatedChat {
		return req, workspace.ErrFolderSuggestionUnsupported
	}
	if bounded, ok := p.(llm.BoundedTextProvider); ok {
		req.ProviderConfiguration = bounded.BoundedTextConfiguration()
		if req.ProviderConfiguration == "" {
			return req, workspace.ErrFolderSuggestionUnsupported
		}
		req.MaxTokens = limit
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

func askFolderSuggestionSkill(ctx context.Context, providerName string, p llm.Provider, settings types.Settings, input workspace.FolderSuggestionInput) (workspace.FolderSuggestionAnswer, error) {
	var none workspace.FolderSuggestionAnswer
	req, err := namesOnlyRequest(providerName, p, settings, folderSuggestionSkill, 4096)
	if err != nil {
		return none, err
	}
	data, err := json.Marshal(input)
	if err != nil || len(data) > workspace.FolderSuggestionInputMax {
		return none, workspace.ErrFolderSuggestionsUnavailable
	}
	req.Messages = []llm.Message{llm.NewUserMessage(string(data))}
	resp, err := p.Chat(ctx, req)
	if errors.Is(err, llm.ErrCodexUserInstructions) {
		return none, workspace.ErrFolderSuggestionUserInstructions
	}
	if errors.Is(err, llm.ErrIsolationUnsupported) {
		return none, workspace.ErrFolderSuggestionUnsupported
	}
	if err != nil {
		return none, workspace.ErrFolderSuggestionCall
	}
	if resp == nil || len(resp.ToolCalls) > 0 || len(resp.Content) > 64<<10 {
		return none, workspace.ErrFolderSuggestionReply
	}
	return parseFolderSuggestion(resp.Content, input)
}

// The longest reason shown for a destination, in characters.
const folderReasonMax = 160

// parseFolderSuggestion reads the lead's reply: {"choices": {file: folder},
// "reasons": {folder: why}}. A reply that is only the choices map, as the
// skill asked for before reasons, is still accepted, without reasons.
func parseFolderSuggestion(content string, input workspace.FolderSuggestionInput) (workspace.FolderSuggestionAnswer, error) {
	var answer workspace.FolderSuggestionAnswer
	text := strings.TrimSpace(content)
	if strings.HasPrefix(text, "```json\n") && strings.HasSuffix(text, "\n```") {
		text = strings.TrimSuffix(strings.TrimPrefix(text, "```json\n"), "\n```")
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &top); err != nil || top == nil {
		return answer, workspace.ErrFolderSuggestionReply
	}
	var raw map[string]*string
	if choices, ok := top["choices"]; ok && strings.HasPrefix(strings.TrimSpace(string(choices)), "{") {
		if json.Unmarshal(choices, &raw) != nil {
			return answer, workspace.ErrFolderSuggestionReply
		}
		var reasons map[string]json.RawMessage
		if json.Unmarshal(top["reasons"], &reasons) == nil {
			answer.Reasons = cleanReasons(reasons, len(input.Files)+1)
		}
	} else if json.Unmarshal([]byte(text), &raw) != nil {
		return answer, workspace.ErrFolderSuggestionReply
	}
	answer.Choices = make(map[string]string, len(input.Files))
	for _, file := range input.Files {
		// A missing decision is not a recommendation to leave the file here.
		if raw[file.Name] == nil {
			return workspace.FolderSuggestionAnswer{}, workspace.ErrFolderSuggestionReply
		}
		answer.Choices[file.Name] = *raw[file.Name]
	}
	return answer, nil
}

// cleanReasons keeps each reason as one short line of plain text. A reason
// that is not a string, or empty, is dropped; nothing else in the reply
// depends on reasons.
func cleanReasons(raw map[string]json.RawMessage, limit int) map[string]string {
	out := map[string]string{}
	for key, value := range raw {
		var reason string
		if len(out) >= limit || json.Unmarshal(value, &reason) != nil {
			continue
		}
		reason = strings.Join(strings.FieldsFunc(reason, func(r rune) bool {
			return unicode.IsSpace(r) || unicode.IsControl(r)
		}), " ")
		if reason == "" {
			continue
		}
		if runes := []rune(reason); len(runes) > folderReasonMax {
			reason = strings.TrimSpace(string(runes[:folderReasonMax-1])) + "…"
		}
		out[strings.TrimSpace(key)] = reason
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
