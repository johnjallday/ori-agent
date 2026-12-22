package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/childenv"
)

// ClaudeCodeProvider implements the Provider interface using the Claude CLI.
type ClaudeCodeProvider struct {
	cliPath  string
	mcpStore *CLIMCPConfigStore
}

// NewClaudeCodeProvider creates a new Claude Code provider backed by the Claude CLI.
func NewClaudeCodeProvider() (*ClaudeCodeProvider, error) {
	cliPath, err := exec.LookPath("claude")
	if err != nil {
		return nil, fmt.Errorf("claude CLI not found: %w", err)
	}
	return &ClaudeCodeProvider{
		cliPath:  cliPath,
		mcpStore: NewCLIMCPConfigStore(),
	}, nil
}

// Name returns the provider name.
func (p *ClaudeCodeProvider) Name() string {
	return "claude_code"
}

// Type returns the provider type.
func (p *ClaudeCodeProvider) Type() ProviderType {
	return ProviderTypeCloud
}

// Capabilities returns Claude Code CLI capabilities.
func (p *ClaudeCodeProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsTools:          true,
		SupportsNativeMCP:      true,
		SupportsStreaming:      false,
		SupportsSystemPrompt:   true,
		SupportsTemperature:    false,
		RequiresAPIKey:         false,
		SupportsCustomEndpoint: false,
		MaxContextWindow:       200000,
	}
}

// ValidateConfig validates the Claude Code configuration.
func (p *ClaudeCodeProvider) ValidateConfig(_ ProviderConfig) error {
	if p.cliPath == "" {
		return fmt.Errorf("claude CLI not available")
	}
	return nil
}

// DefaultModels returns available Claude models from the curated pricing data.
func (p *ClaudeCodeProvider) DefaultModels() []string {
	return []string{"opus", "sonnet", "haiku"}
}

// Chat sends a chat request via the Claude CLI.
func (p *ClaudeCodeProvider) Chat(ctx context.Context, req ChatRequest) (*ChatResponse, error) {
	pictures, err := cliPictures(p.Name(), req.Messages, !req.Isolated && req.WorkspaceID == "" && req.ExecutionScope == nil)
	if err != nil {
		return nil, err
	}
	// This CLI is a full agent, and Ori has no posture for it that has been
	// shown to remove every built-in tool and every use of the user's local
	// configuration. An isolated call is therefore refused, not run text-only:
	// its ordinary text posture is not a guarantee.
	if req.Isolated {
		return nil, fmt.Errorf("%w: the Claude Code CLI has no verified tool-free posture", ErrIsolationUnsupported)
	}
	prompt := buildClaudeCodePrompt(req.SystemPrompt, req.Messages)
	// Ori's tools are brokered the same way in both postures: the reply is
	// constrained to the envelope schema and Ori runs the named tool itself.
	// The native posture keeps the CLI's own toolset and MCP servers alongside.
	var schema any
	if len(req.Tools) > 0 {
		var err error
		prompt, err = appendBrokeredToolProtocol(prompt, req.Tools, "Claude Code")
		if err != nil {
			return nil, err
		}
		schema = brokeredToolResponseSchema()
	}
	nat, err := p.prepareNativeMCP(req.MCPServers, req.WorkspaceID, req.WorkspaceDir, req.ExecutionScope)
	if err != nil {
		return nil, err
	}
	content, err := p.runClaudeExec(ctx, req.Model, req.ReasoningEffort, prompt, schema, nat, pictures...)
	if err != nil {
		return nil, err
	}
	response := &ChatResponse{
		Content:  content,
		Model:    req.Model,
		Provider: p.Name(),
	}
	if len(req.Tools) == 0 {
		return response, nil
	}
	response.FinishReason = FinishReasonStop
	return decodeBrokeredToolResponse(p.Name(), content, req.Tools, response)
}

// StreamChat streams a chat completion response (not yet implemented).
func (p *ClaudeCodeProvider) StreamChat(ctx context.Context, req ChatRequest) (StreamReader, error) {
	return nil, fmt.Errorf("streaming not yet implemented for Claude Code provider")
}

// ChatWithStructuredOutput sends a chat request with a JSON schema using the Claude CLI.
func (p *ClaudeCodeProvider) ChatWithStructuredOutput(ctx context.Context, req StructuredOutputRequest) (*ChatResponse, error) {
	pictures, err := cliPictures(p.Name(), req.Messages, req.WorkspaceID == "" && req.ExecutionScope == nil)
	if err != nil {
		return nil, err
	}
	prompt := buildClaudeCodePrompt(req.SystemPrompt, req.Messages)
	nat, err := p.prepareNativeMCP(req.MCPServers, req.WorkspaceID, req.WorkspaceDir, req.ExecutionScope)
	if err != nil {
		return nil, err
	}
	content, err := p.runClaudeExec(ctx, req.Model, req.ReasoningEffort, prompt, req.Schema, nat, pictures...)
	if err != nil {
		return nil, err
	}
	return &ChatResponse{
		Content:  content,
		Model:    req.Model,
		Provider: p.Name(),
	}, nil
}

// claudeNativeMCP holds the resolved native-MCP execution context for a run.
type claudeNativeMCP struct {
	ConfigPath              string // path passed to --mcp-config
	WorkspaceDir            string // working directory / primary writable root
	AdditionalWritableRoots []string
	AllowedMCPServers       []string
	NetworkPosture          CLINetworkPosture
	Scoped                  bool     // capability scope, distinct from broad native-MCP
	RequiredEnv             []string // names the run's MCP servers declare as required
}

// prepareNativeMCP resolves the elevated execution context. A non-empty
// workspaceID means the agent is opted in (gate passed), so the run gets the
// full toolset (auto-approved, confined to the workspace) even when there are
// no MCP servers — a skill-only agent acts via the CLI's own tools (Bash/Read/
// Write). The per-workspace --mcp-config is added only when MCP servers exist.
func (p *ClaudeCodeProvider) prepareNativeMCP(specs []MCPServerSpec, workspaceID, workspaceDir string, executionScope *CLIExecutionScope) (*claudeNativeMCP, error) {
	if strings.TrimSpace(workspaceID) == "" {
		if executionScope != nil {
			return nil, fmt.Errorf("scoped Claude Code execution requires a workspace id")
		}
		return nil, nil
	}
	nat := &claudeNativeMCP{WorkspaceDir: workspaceDir}
	if executionScope != nil {
		normalized, err := normalizeCLIExecutionScope(executionScope)
		if err != nil {
			return nil, err
		}
		nat.WorkspaceDir = normalized.WorkspaceRoot
		nat.AdditionalWritableRoots = append([]string(nil), normalized.AdditionalWritableRoots...)
		nat.AllowedMCPServers = append([]string(nil), normalized.AllowedMCPServers...)
		nat.NetworkPosture = normalized.NetworkPosture
		nat.Scoped = true
	}
	if len(specs) > 0 && p.mcpStore != nil {
		configPath, err := p.mcpStore.EnsureClaudeConfig(workspaceID, specs)
		if err != nil {
			return nil, fmt.Errorf("prepare claude mcp config: %w", err)
		}
		nat.ConfigPath = configPath
		for _, spec := range specs {
			nat.RequiredEnv = append(nat.RequiredEnv, spec.RequiredEnv...)
		}
	}
	return nat, nil
}

func buildClaudeCodePrompt(systemPrompt string, messages []Message) string {
	var b strings.Builder

	if systemPrompt != "" {
		b.WriteString("System:\n")
		b.WriteString(systemPrompt)
		b.WriteString("\n\n")
	}

	pictures := 0
	for _, msg := range messages {
		var role string
		switch strings.ToLower(msg.Role) {
		case RoleSystem:
			role = "System"
		case RoleUser:
			role = "User"
		case RoleAssistant:
			role = "Assistant"
		case RoleTool:
			role = "Tool"
		case "":
			role = "Message"
		default:
			role = strings.ToUpper(msg.Role)
		}
		b.WriteString(role)
		b.WriteString(":\n")
		b.WriteString(msg.Content)
		pictures = writePictureNote(&b, msg, pictures)
		writeBrokeredToolTurn(&b, msg)
		b.WriteString("\n\n")
	}

	return strings.TrimSpace(b.String())
}

type claudeCLIResponse struct {
	IsError          bool            `json:"is_error"`
	Result           string          `json:"result"`
	StructuredOutput json.RawMessage `json:"structured_output"`
	Errors           []string        `json:"errors"`
	TerminalReason   string          `json:"terminal_reason"`
}

// buildClaudeArgs assembles the claude CLI args. A non-nil nat selects the
// native-MCP run (full toolset + --mcp-config, auto-approved, workspace-confined);
// nil keeps the text-only behavior (--tools "" --permission-mode dontAsk).
// reasoningEffort adds --effort only for a level Claude Code accepts; an unset
// or unknown level sends no flag, so the CLI's own default applies.
func buildClaudeArgs(model, reasoningEffort, prompt string, schema any, nat *claudeNativeMCP) ([]string, error) {
	args := []string{
		"--print",
		"--output-format",
		"json",
	}

	if nat != nil {
		if nat.Scoped {
			// Characterized Claude Code 2.1.233 behavior: acceptEdits confines
			// Read/Write/Edit to cwd + documented --add-dir roots and denies a
			// sibling. Bash/WebFetch are omitted, so prompts cannot turn the local
			// helper posture into unrestricted filesystem or network authority.
			args = append(args,
				"--permission-mode", "acceptEdits",
				"--setting-sources", "", // no user/project/local hooks or permission files
				"--tools", "Read,Write,Edit",
			)
			if len(nat.AllowedMCPServers) > 0 {
				allowed := make([]string, 0, len(nat.AllowedMCPServers))
				for _, server := range nat.AllowedMCPServers {
					allowed = append(allowed, "mcp__"+server+"__*")
				}
				args = append(args, "--allowedTools", strings.Join(allowed, ","))
			}
			args = append(args, "--strict-mcp-config")
			if strings.TrimSpace(nat.ConfigPath) != "" {
				args = append(args, "--mcp-config", nat.ConfigPath)
			}
			for _, root := range nat.AdditionalWritableRoots {
				args = append(args, "--add-dir", root)
			}
			// Terminates variadic --add-dir parsing even when no model/schema flag
			// follows, and avoids persisting scoped task sessions.
			args = append(args, "--no-session-persistence")
		} else {
			// Legacy broad native-MCP behavior remains distinct. A capability grant
			// never toggles or enters this path.
			args = append(args, "--permission-mode", "bypassPermissions")
			if strings.TrimSpace(nat.ConfigPath) != "" {
				args = append(args, "--mcp-config", nat.ConfigPath)
			}
			if nat.WorkspaceDir != "" {
				args = append(args, "--add-dir", nat.WorkspaceDir)
			}
		}
	} else {
		// Text-only run (unchanged): no tools, no MCP.
		args = append(args, "--tools", "", "--permission-mode", "dontAsk")
	}

	if model != "" {
		args = append(args, "--model", model)
	}
	if effort := normalizeClaudeCodeReasoningEffort(reasoningEffort); effort != "" {
		args = append(args, "--effort", effort)
	}
	if schema != nil {
		payload, err := json.Marshal(schema)
		if err != nil {
			return nil, fmt.Errorf("claude schema marshal: %w", err)
		}
		args = append(args, "--json-schema", string(payload))
	}
	args = append(args, prompt)
	return args, nil
}

// normalizeClaudeCodeReasoningEffort returns a level `claude --effort` accepts,
// or "" for an unset or unknown one. Unlike Codex there is no default: without
// the flag Claude Code applies its own. Mirrors types.ReasoningEffortLevels.
func normalizeClaudeCodeReasoningEffort(effort string) string {
	switch normalized := strings.ToLower(strings.TrimSpace(effort)); normalized {
	case "low", "medium", "high", "xhigh", "max":
		return normalized
	default:
		return ""
	}
}

// withClaudePictures turns a run's arguments into the same run with its input
// as JSON on stdin, the CLI's one way to take a picture without a tool that
// reads files. The prompt, which is the last argument, moves into that input.
// JSON input requires stream-json output, and that requires --verbose; the
// result is then one of several lines. --no-session-persistence only keeps the
// CLI from storing the session, which would hold a copy of each picture.
func withClaudePictures(args []string, prompt string, pictures [][]byte) ([]string, []byte, error) {
	out := append([]string(nil), args[:len(args)-1]...)
	out[slices.Index(out, "--output-format")+1] = "stream-json"
	out = append(out, "--input-format", "stream-json", "--verbose", "--no-session-persistence")

	content := make([]map[string]any, 0, 2*len(pictures)+1)
	for i, data := range pictures {
		content = append(content,
			map[string]any{"type": "text", "text": pictureLabel(i + 1)},
			// A byte slice is base64 in JSON.
			map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": "image/jpeg", "data": data}})
	}
	content = append(content, map[string]any{"type": "text", "text": prompt})
	input, err := json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": RoleUser, "content": content}})
	if err != nil {
		return nil, nil, fmt.Errorf("claude input marshal: %w", err)
	}
	return out, append(input, '\n'), nil
}

// claudeResultLine returns the result out of stream-json output, or nothing
// when the run ended without one. Every other line is the CLI's running
// account of the turn, never something to show a person.
func claudeResultLine(output []byte) []byte {
	var result []byte
	for line := range bytes.Lines(output) {
		var event struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(line, &event) == nil && event.Type == "result" {
			result = line
		}
	}
	return result
}

func (p *ClaudeCodeProvider) runClaudeExec(ctx context.Context, model, reasoningEffort, prompt string, schema any, nat *claudeNativeMCP, pictures ...[]byte) (string, error) {
	args, err := buildClaudeArgs(model, reasoningEffort, prompt, schema, nat)
	if err != nil {
		return "", err
	}
	var input []byte
	if len(pictures) > 0 {
		if args, input, err = withClaudePictures(args, prompt, pictures); err != nil {
			return "", err
		}
	}

	// #nosec G204 -- cliPath comes from exec.LookPath("claude") and every scoped
	// filesystem/tool argument is canonicalized and allowlisted above; exec
	// receives an argv slice directly and never invokes a shell.
	cmd := exec.CommandContext(ctx, p.cliPath, args...)
	if nat != nil && nat.WorkspaceDir != "" {
		cmd.Dir = nat.WorkspaceDir
	}
	// Claude Code hands an MCP server it starts its whole environment (2.1.355),
	// so a variable one of this run's servers declares as required reaches it
	// through the CLI's.
	names := append([]string(nil), childenv.ClaudeSignIn...)
	if nat != nil {
		names = append(names, nat.RequiredEnv...)
	}
	cmd.Env = childenv.Build(names, nil)
	childenv.LogStart("Starting CLI model run", p.Name(), cmd.Env)
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}

	err = cmd.Run()
	out := stdout.Bytes()
	if input != nil {
		out = claudeResultLine(out)
	}
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if parsedMsg := parseClaudeCLIError(out); parsedMsg != "" {
			msg = parsedMsg
		}
		if msg == "" {
			msg = strings.TrimSpace(string(out))
		}
		if msg == "" {
			msg = "claude CLI failed"
		}
		runErr := fmt.Errorf("%s: %w", msg, err)
		var failed claudeCLIResponse
		_ = json.Unmarshal(out, &failed)
		if cliStoppedBySignal(err) || claudeRunAborted(failed) {
			return "", NewProviderError(p.Name(), CategoryInterrupted, runErr)
		}
		return "", runErr
	}

	var resp claudeCLIResponse
	if err := json.Unmarshal(out, &resp); err != nil {
		content := strings.TrimSpace(string(out))
		if content == "" {
			return "", fmt.Errorf("claude CLI returned empty response")
		}
		return content, nil
	}

	if resp.IsError {
		msg := strings.TrimSpace(resp.Result)
		if msg == "" && len(resp.Errors) > 0 {
			msg = strings.Join(resp.Errors, "; ")
		}
		if msg == "" {
			msg = "claude CLI error"
		}
		if claudeRunAborted(resp) {
			return "", NewProviderError(p.Name(), CategoryInterrupted,
				fmt.Errorf("claude CLI run ended as %s: %s", resp.TerminalReason, msg))
		}
		return "", fmt.Errorf("%s", msg)
	}

	if schema != nil {
		if !structuredOutputEmpty(resp.StructuredOutput) {
			return strings.TrimSpace(string(resp.StructuredOutput)), nil
		}
		fallback := strings.TrimSpace(resp.Result)
		if fallback != "" {
			return fallback, nil
		}
		return "", fmt.Errorf("claude CLI returned empty structured_output")
	}

	content := strings.TrimSpace(resp.Result)
	if content == "" {
		return "", fmt.Errorf("claude CLI returned empty response")
	}
	return content, nil
}

func parseClaudeCLIError(output []byte) string {
	var resp claudeCLIResponse
	if err := json.Unmarshal(output, &resp); err != nil {
		return ""
	}
	if !resp.IsError {
		return ""
	}
	msg := strings.TrimSpace(resp.Result)
	if msg == "" && len(resp.Errors) > 0 {
		msg = strings.Join(resp.Errors, "; ")
	}
	return msg
}

func structuredOutputEmpty(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return true
	}
	return trimmed == "null" || trimmed == `""`
}
