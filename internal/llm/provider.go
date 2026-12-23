package llm

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// Provider defines the interface for all LLM providers
type Provider interface {
	// Chat sends a message and returns a complete response
	Chat(ctx context.Context, req ChatRequest) (*ChatResponse, error)

	// StreamChat sends a message and streams the response
	StreamChat(ctx context.Context, req ChatRequest) (StreamReader, error)

	// Name returns the provider name (e.g., "openai", "codex", "claude_code", "claude", "gemini", "ollama", "lmstudio", "mlx_lm")
	Name() string

	// Type returns the provider type (cloud, local, hybrid)
	Type() ProviderType

	// Capabilities returns the provider's capabilities
	Capabilities() ProviderCapabilities

	// ValidateConfig validates the provider configuration
	ValidateConfig(config ProviderConfig) error

	// DefaultModels returns a list of available models for this provider
	DefaultModels() []string
}

// ModelPresenceChecker allows providers to report whether a model is currently available.
// Local providers use this to infer provider ownership from a model identifier and to
// validate configured system models against the running local server.
type ModelPresenceChecker interface {
	HasModel(modelName string) bool
}

// ModelLister is a provider whose models live on a server that may not be
// running. ok is false when it does not answer or has no model; models is then
// the fallback list DefaultModels gives.
type ModelLister interface {
	ListModels() (models []string, ok bool)
}

// ListModels returns a provider's models and whether it can be used now. A
// provider that is not a ModelLister is usable once it is registered.
func ListModels(provider Provider) ([]string, bool) {
	if lister, ok := provider.(ModelLister); ok {
		return lister.ListModels()
	}
	return provider.DefaultModels(), true
}

// IsolatedModelChecker is a provider that supports isolated chat but can refuse
// it for one model, or for a reason on the user's machine. It says so without
// running anything. Nil is no promise: the call can still be refused.
type IsolatedModelChecker interface {
	CheckIsolatedModel(model string) error
}

// StructuredOutputProvider supports structured output requests with a JSON schema.
type StructuredOutputProvider interface {
	ChatWithStructuredOutput(ctx context.Context, req StructuredOutputRequest) (*ChatResponse, error)
}

// ModelContextWindowResolver reports a model-specific context window (in tokens)
// when a provider can resolve one (e.g. from per-model config). Return 0 to defer
// to Capabilities().MaxContextWindow. Prefer ResolveModelContextWindow, which
// applies that fallback.
type ModelContextWindowResolver interface {
	ModelContextWindow(model string) int
}

// ResolveModelContextWindow returns the best-known context window for a model:
// a provider's per-model override (when it implements ModelContextWindowResolver
// and returns a positive value), otherwise its Capabilities().MaxContextWindow.
func ResolveModelContextWindow(provider Provider, model string) int {
	if provider == nil {
		return 0
	}
	if r, ok := provider.(ModelContextWindowResolver); ok {
		if n := r.ModelContextWindow(model); n > 0 {
			return n
		}
	}
	return provider.Capabilities().MaxContextWindow
}

// StreamReader provides an interface for reading streamed responses
type StreamReader interface {
	// Next returns the next chunk of the response
	Next() (*StreamChunk, error)

	// Close closes the stream
	Close() error
}

// StreamChunk represents a chunk of streamed response
type StreamChunk struct {
	Content  string
	ToolCall *ToolCall
	Done     bool

	// Usage carries token usage and is populated only on the final (Done)
	// chunk by providers that report it (e.g. Ollama's eval counters). Zero on
	// intermediate chunks.
	Usage Usage
}

// ProviderType categorizes providers
type ProviderType string

const (
	// ProviderTypeCloud for cloud-based providers (OpenAI, Claude, Gemini)
	ProviderTypeCloud ProviderType = "cloud"

	// ProviderTypeLocal for local/self-hosted providers (Ollama, LocalAI)
	ProviderTypeLocal ProviderType = "local"

	// ProviderTypeHybrid for providers that can be both cloud and local
	ProviderTypeHybrid ProviderType = "hybrid"
)

// ProviderCapabilities describes what a provider supports
type ProviderCapabilities struct {
	// SupportsTools indicates if the provider supports function/tool calling
	// via ori-agent's internal tool loop (tool defs in, tool calls out). The
	// CLI providers (codex, claude_code) support it through the brokered
	// protocol in brokered_tools.go: with ChatRequest.Tools set, the CLI answers
	// with one schema-constrained envelope naming a final answer or one tool
	// call, and Ori executes that tool itself before the next round.
	SupportsTools bool

	// SupportsNativeMCP indicates the provider runs its own MCP loop (e.g. a CLI
	// agent given ChatRequest.MCPServers connects to those servers and executes
	// tool calls itself). This is independent of SupportsTools: a CLI provider
	// can both run its own MCP servers and round-trip Ori's brokered tools in
	// the same request. Defaults false (only the CLI providers set it).
	SupportsNativeMCP bool

	// SupportsStreaming indicates if the provider supports streaming responses
	SupportsStreaming bool

	// SupportsSystemPrompt indicates if the provider supports system prompts
	SupportsSystemPrompt bool

	// SupportsTemperature indicates if the provider supports temperature parameter
	SupportsTemperature bool

	// SupportsStructuredOutput indicates the provider enforces
	// ChatRequest.ResponseSchema via runtime-constrained decoding on the plain
	// Chat path (Ollama "format", OpenAI-compatible "response_format"). Providers
	// without it ignore ResponseSchema.
	SupportsStructuredOutput bool

	// RequiresAPIKey indicates if an API key is required
	RequiresAPIKey bool

	// SupportsCustomEndpoint indicates if custom base URLs are supported
	SupportsCustomEndpoint bool

	// MaxContextWindow is the maximum context window size in tokens
	MaxContextWindow int

	// SupportsIsolatedChat says the provider can run a ChatRequest with Isolated
	// set and guarantee what that field asks for. A plain API or local model
	// call qualifies when the provider adds nothing of its own to the request: with
	// no tools sent, the model can only answer. A CLI agent qualifies only when
	// it has a posture that removes its built-in tools and its use of the
	// user's local configuration, and can tell that the installed CLI honours
	// it. Defaults false: an unknown provider is not trusted with an isolated call.
	SupportsIsolatedChat bool
}

// ErrIsolationUnsupported is returned for a ChatRequest with Isolated set by a
// provider that cannot guarantee the isolation right now. Nothing was run.
var ErrIsolationUnsupported = errors.New("llm: this provider cannot run an isolated call")

// CheckIsolatedRequest refuses an isolated request that carries anything an
// isolated call may not have. Providers call it first, so a caller's mistake
// can never widen what an isolated call is given.
func CheckIsolatedRequest(req ChatRequest) error {
	if !req.Isolated {
		return nil
	}
	if len(req.Tools) > 0 || len(req.MCPServers) > 0 || strings.TrimSpace(req.WorkspaceID) != "" ||
		strings.TrimSpace(req.WorkspaceDir) != "" || req.ExecutionScope != nil {
		return fmt.Errorf("%w: an isolated call cannot carry tools, MCP servers, a workspace or an execution scope", ErrIsolationUnsupported)
	}
	// Its instructions travel in SystemPrompt, which every provider sends. A
	// system-role message is not sent by all of them (the Anthropic API takes
	// its system text apart from the messages), and one that silently dropped
	// the rules of an isolated call would leave the model with the evidence
	// alone. The Claude API provider now folds them into its system text
	// (claudeSystemText), but that is a backstop, not the contract: keep this
	// refusal so an isolated call never depends on a provider's backstop.
	// Tool turns have no place in a call that has no tools.
	for _, message := range req.Messages {
		if (message.Role != RoleUser && message.Role != RoleAssistant) || len(message.ToolCalls) > 0 || message.ToolCallID != "" {
			return fmt.Errorf("%w: an isolated call carries its instructions in SystemPrompt and only user or assistant messages", ErrIsolationUnsupported)
		}
	}
	return nil
}

// ProviderConfig holds provider-specific configuration
type ProviderConfig struct {
	// Common fields
	APIKey      string
	BaseURL     string // For Ollama, LocalAI, custom endpoints
	Model       string
	Temperature float64
	MaxTokens   int

	// Provider-specific options (stored as map for flexibility)
	Options map[string]any
}
