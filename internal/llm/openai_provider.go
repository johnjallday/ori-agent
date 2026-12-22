package llm

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"

	"github.com/invopop/jsonschema"
	"github.com/johnjallday/ori-agent/internal/modelinfo"
	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
	"github.com/openai/openai-go/v3/packages/param"
)

// isReasoningModel checks if the model is an OpenAI model that requires
// max_completion_tokens instead of max_tokens
func isReasoningModel(model string) bool {
	// o1, o3, o4 series and gpt-5 series models use max_completion_tokens
	return strings.HasPrefix(model, "o1") ||
		strings.HasPrefix(model, "o3") ||
		strings.HasPrefix(model, "o4") ||
		strings.HasPrefix(model, "gpt-5") ||
		strings.Contains(model, "-nano")
}

// OpenAIProvider implements the Provider interface for OpenAI
type OpenAIProvider struct {
	mu                sync.RWMutex
	client            openai.Client
	apiKey            string
	httpClient        *http.Client
	textConfiguration string
}

// snapshot returns the current client and api key under read lock.
func (p *OpenAIProvider) snapshot() (openai.Client, string) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.client, p.apiKey
}

// NewOpenAIProvider creates a new OpenAI provider
func NewOpenAIProvider(config ProviderConfig) *OpenAIProvider {
	httpClient := NewHTTPClient(DefaultCloudTimeout)

	var client openai.Client
	if config.APIKey != "" {
		client = openai.NewClient(
			option.WithAPIKey(config.APIKey),
			option.WithHTTPClient(httpClient),
			// Ori owns the retry budget (see llm.RetryPolicy). Leaving the SDK's
			// default retries on would silently multiply every task-level attempt,
			// so a 3-attempt task could issue 9 requests against an exhausted quota.
			option.WithMaxRetries(0),
		)
	}

	return &OpenAIProvider{
		client:            client,
		apiKey:            config.APIKey,
		httpClient:        httpClient,
		textConfiguration: openAITextConfiguration(config.APIKey),
	}
}

// Name returns the provider name
func (p *OpenAIProvider) Name() string {
	return "openai"
}

// Type returns the provider type
func (p *OpenAIProvider) Type() ProviderType {
	return ProviderTypeCloud
}

// Capabilities returns OpenAI's capabilities. Streaming is currently
// unimplemented, so the cloud-default `true` is overridden here to keep
// the advertised surface honest.
func (p *OpenAIProvider) Capabilities() ProviderCapabilities {
	caps := CloudProviderCapabilities(128000) // GPT-4o context window
	caps.SupportsStreaming = false
	// A plain API call: this provider adds no tool of its own to a request.
	caps.SupportsIsolatedChat = true
	return caps
}

// ValidateConfig validates the OpenAI configuration
func (p *OpenAIProvider) ValidateConfig(config ProviderConfig) error {
	if config.APIKey == "" {
		return fmt.Errorf("OpenAI API key is required")
	}
	return nil
}

// DefaultModels returns available OpenAI models from the curated pricing data.
// This provides a consistent list without requiring an API call.
func (p *OpenAIProvider) DefaultModels() []string {
	return modelinfo.GetOpenAIModels()
}

// Chat sends a chat completion request to OpenAI
func (p *OpenAIProvider) Chat(ctx context.Context, req ChatRequest) (*ChatResponse, error) {
	if err := checkPictures(p.Name(), req.Messages); err != nil {
		return nil, err
	}
	if err := CheckIsolatedRequest(req); err != nil {
		return nil, err
	}
	p.mu.RLock()
	client, apiKey, configuration := p.client, p.apiKey, p.textConfiguration
	p.mu.RUnlock()
	if err := checkTextConfiguration(req, configuration); err != nil {
		return nil, err
	}
	if apiKey == "" {
		return nil, fmt.Errorf("OpenAI API key is required (set OPENAI_API_KEY or configure it in settings)")
	}

	// Convert messages to OpenAI format
	messages := convertMessagesToOpenAI(req.Messages, req.SystemPrompt)

	// Build OpenAI request parameters
	params := openai.ChatCompletionNewParams{
		Model:    openai.ChatModel(req.Model), // Convert string to ChatModel type
		Messages: messages,
	}

	// Add temperature if specified (reasoning models only support default temperature of 1)
	// Use >= 0 to allow temperature 0 for deterministic output; use -1 to skip
	if req.Temperature >= 0 && !isReasoningModel(req.Model) {
		params.Temperature = openai.Float(req.Temperature)
	}

	// Add max tokens if specified
	// Note: reasoning models use max_completion_tokens instead of max_tokens
	if req.MaxTokens > 0 {
		if isReasoningModel(req.Model) {
			params.MaxCompletionTokens = openai.Int(int64(req.MaxTokens))
		} else {
			params.MaxTokens = openai.Int(int64(req.MaxTokens))
		}
	}

	// Add tools if provided
	if len(req.Tools) > 0 {
		tools := convertToolsToOpenAI(req.Tools)
		params.Tools = tools
	}

	// Make API call
	var options []option.RequestOption
	if req.ProviderConfiguration != "" {
		options = append(options, option.WithHTTPClient(reviewedClient(p.httpClient, req.ProviderConfiguration)))
	}
	completion, err := client.Chat.Completions.New(ctx, params, options...)
	if err != nil {
		// Classify at the boundary, where the structured status and error code
		// still exist. The task layer must never re-derive this from message text.
		return nil, classifyOpenAIError("openai", err)
	}

	// Check for empty response (can happen with invalid models)
	if len(completion.Choices) == 0 {
		return nil, fmt.Errorf("openai returned no response choices - model %q may be invalid or unavailable", req.Model)
	}

	// Convert response
	return convertOpenAIChatCompletion("openai", completion), nil
}

// StreamChat streams a chat completion response (not yet implemented)
func (p *OpenAIProvider) StreamChat(ctx context.Context, req ChatRequest) (StreamReader, error) {
	return nil, fmt.Errorf("streaming not yet implemented for OpenAI provider")
}

// StructuredOutputRequest contains parameters for structured output requests
type StructuredOutputRequest struct {
	Model           string
	Messages        []Message
	SystemPrompt    string
	ReasoningEffort string
	SchemaName      string
	Schema          any

	// MCPServers carries resolved MCP server specs for native-MCP providers
	// (see ChatRequest.MCPServers). Left empty for system-model / parsing calls.
	MCPServers []MCPServerSpec

	// WorkspaceID keys the persistent per-workspace native-MCP config; set only
	// alongside MCPServers.
	WorkspaceID string

	// WorkspaceDir confines a legacy broad native-MCP CLI run.
	WorkspaceDir string

	// ExecutionScope carries server-authorized per-task runtime capability
	// authority. System-model/parsing calls always leave it nil.
	ExecutionScope *CLIExecutionScope
}

// GenerateSchema creates a JSON schema from a Go struct type for use with structured outputs
func GenerateSchema[T any]() any {
	reflector := jsonschema.Reflector{
		AllowAdditionalProperties: false,
		DoNotReference:            true,
	}
	var v T
	schema := reflector.Reflect(v)

	// OpenAI/Codex strict structured outputs require every object — recursively,
	// including nested array items — to set additionalProperties:false and list
	// *every* property in "required". The reflector omits fields tagged
	// `,omitempty` from "required", which strict mode rejects with
	// invalid_json_schema. Round-trip through a plain map and enforce the rule.
	data, err := json.Marshal(schema)
	if err != nil {
		return schema
	}
	var generic any
	if err := json.Unmarshal(data, &generic); err != nil {
		return schema
	}
	enforceStrictObjectSchema(generic)
	return generic
}

// enforceStrictObjectSchema walks a JSON-schema document and, for every object
// node (one with a "properties" map), sets additionalProperties:false and
// "required" to all property keys. Recurses into properties and array items so
// nested objects (e.g. schema.fields[]) satisfy strict mode too.
func enforceStrictObjectSchema(node any) {
	switch typed := node.(type) {
	case map[string]any:
		if props, ok := typed["properties"].(map[string]any); ok {
			typed["additionalProperties"] = false
			keys := make([]string, 0, len(props))
			for key := range props {
				keys = append(keys, key)
			}
			sort.Strings(keys)
			typed["required"] = keys
			for _, child := range props {
				enforceStrictObjectSchema(child)
			}
		}
		if items, ok := typed["items"]; ok {
			enforceStrictObjectSchema(items)
		}
		// Recurse into schema combinators that may hold nested objects.
		for _, key := range []string{"anyOf", "allOf", "oneOf", "$defs", "definitions"} {
			if nested, ok := typed[key]; ok {
				enforceStrictObjectSchema(nested)
			}
		}
	case []any:
		for _, child := range typed {
			enforceStrictObjectSchema(child)
		}
	}
}

// ChatWithStructuredOutput sends a chat request with structured output format
func (p *OpenAIProvider) ChatWithStructuredOutput(ctx context.Context, req StructuredOutputRequest) (*ChatResponse, error) {
	if err := checkPictures(p.Name(), req.Messages); err != nil {
		return nil, err
	}
	client, apiKey := p.snapshot()
	if apiKey == "" {
		return nil, fmt.Errorf("OpenAI API key is required")
	}

	// Convert messages to OpenAI format
	var openaiMessages []openai.ChatCompletionMessageParamUnion
	if req.SystemPrompt != "" {
		openaiMessages = append(openaiMessages, openai.SystemMessage(req.SystemPrompt))
	}
	for _, msg := range req.Messages {
		switch msg.Role {
		case RoleUser:
			openaiMessages = append(openaiMessages, openAIUserMessage(msg))
		case RoleAssistant:
			openaiMessages = append(openaiMessages, openai.AssistantMessage(msg.Content))
		}
	}

	// Build schema parameter
	schemaParam := openai.ResponseFormatJSONSchemaJSONSchemaParam{
		Name:   req.SchemaName,
		Schema: req.Schema,
		Strict: openai.Bool(true),
	}

	// Build request params
	params := openai.ChatCompletionNewParams{
		Model:    openai.ChatModel(req.Model),
		Messages: openaiMessages,
		ResponseFormat: openai.ChatCompletionNewParamsResponseFormatUnion{
			OfJSONSchema: &openai.ResponseFormatJSONSchemaParam{JSONSchema: schemaParam},
		},
	}

	// Make API call
	completion, err := client.Chat.Completions.New(ctx, params)
	if err != nil {
		return nil, classifyOpenAIError("openai", err)
	}

	if len(completion.Choices) == 0 {
		return nil, fmt.Errorf("openai returned no response choices")
	}

	return p.convertResponse(completion), nil
}

// convertMessages converts unified messages to OpenAI format
func (p *OpenAIProvider) convertMessages(messages []Message, systemPrompt string) []openai.ChatCompletionMessageParamUnion {
	return convertMessagesToOpenAI(messages, systemPrompt)
}

// openAIUserMessage carries the message's pictures beside its text. Without a
// picture it is the plain text message it always was.
func openAIUserMessage(msg Message) openai.ChatCompletionMessageParamUnion {
	if len(msg.Images) == 0 {
		return openai.UserMessage(msg.Content)
	}
	parts := make([]openai.ChatCompletionContentPartUnionParam, 0, len(msg.Images)+1)
	if msg.Content != "" {
		parts = append(parts, openai.TextContentPart(msg.Content))
	}
	for _, img := range msg.Images {
		parts = append(parts, openai.ImageContentPart(openai.ChatCompletionContentPartImageImageURLParam{
			URL:    "data:" + img.MimeType + ";base64," + img.Base64Data,
			Detail: "auto",
		}))
	}
	return openai.UserMessage(parts)
}

func convertMessagesToOpenAI(messages []Message, systemPrompt string) []openai.ChatCompletionMessageParamUnion {
	var openaiMessages []openai.ChatCompletionMessageParamUnion
	toolCallIDMap := map[string]string{}

	normalizeToolCallID := func(toolCallID string) string {
		trimmed := strings.TrimSpace(toolCallID)
		if trimmed == "" {
			return ""
		}
		if existing, ok := toolCallIDMap[trimmed]; ok {
			return existing
		}
		if len(trimmed) <= 40 {
			toolCallIDMap[trimmed] = trimmed
			return trimmed
		}

		sum := sha1.Sum([]byte(trimmed))
		normalized := "call_" + hex.EncodeToString(sum[:])[:35]
		toolCallIDMap[trimmed] = normalized
		return normalized
	}

	// Add system message if provided
	if systemPrompt != "" {
		openaiMessages = append(openaiMessages, openai.SystemMessage(systemPrompt))
	}

	// Convert each message
	for _, msg := range messages {
		switch msg.Role {
		case RoleSystem:
			openaiMessages = append(openaiMessages, openai.SystemMessage(msg.Content))

		case RoleUser:
			openaiMessages = append(openaiMessages, openAIUserMessage(msg))

		case RoleAssistant:
			if len(msg.ToolCalls) == 0 {
				openaiMessages = append(openaiMessages, openai.AssistantMessage(msg.Content))
				continue
			}

			assistant := openai.ChatCompletionAssistantMessageParam{}
			if strings.TrimSpace(msg.Content) != "" {
				assistant.Content.OfString = param.NewOpt(msg.Content)
			}
			assistant.ToolCalls = make([]openai.ChatCompletionMessageToolCallUnionParam, 0, len(msg.ToolCalls))
			for index, toolCall := range msg.ToolCalls {
				toolCallID := normalizeToolCallID(toolCall.ID)
				if toolCallID == "" {
					toolCallID = normalizeToolCallID(fmt.Sprintf("tool_%d_%s", index+1, strings.TrimSpace(toolCall.Name)))
				}
				assistant.ToolCalls = append(assistant.ToolCalls, openai.ChatCompletionMessageToolCallUnionParam{
					OfFunction: &openai.ChatCompletionMessageFunctionToolCallParam{
						ID: toolCallID,
						Function: openai.ChatCompletionMessageFunctionToolCallFunctionParam{
							Name:      toolCall.Name,
							Arguments: toolCall.Arguments,
						},
					},
				})
			}
			openaiMessages = append(openaiMessages, openai.ChatCompletionMessageParamUnion{
				OfAssistant: &assistant,
			})

		case RoleTool:
			// Tool response message
			openaiMessages = append(openaiMessages, openai.ToolMessage(msg.Content, normalizeToolCallID(msg.ToolCallID)))
		}
	}

	return openaiMessages
}

// convertTools converts unified tools to OpenAI format
func (p *OpenAIProvider) convertTools(tools []Tool) []openai.ChatCompletionToolUnionParam {
	return convertToolsToOpenAI(tools)
}

func convertToolsToOpenAI(tools []Tool) []openai.ChatCompletionToolUnionParam {
	var openaiTools []openai.ChatCompletionToolUnionParam

	for _, tool := range tools {
		funcDef := openai.FunctionDefinitionParam{
			Name:        tool.Name,
			Description: openai.String(tool.Description),
			Parameters:  openai.FunctionParameters(tool.Parameters),
		}
		openaiTools = append(openaiTools, openai.ChatCompletionFunctionTool(funcDef))
	}

	return openaiTools
}

// convertResponse converts OpenAI response to unified format
func (p *OpenAIProvider) convertResponse(completion *openai.ChatCompletion) *ChatResponse {
	return convertOpenAIChatCompletion("openai", completion)
}

func convertOpenAIChatCompletion(providerName string, completion *openai.ChatCompletion) *ChatResponse {
	response := &ChatResponse{
		Model:    completion.Model,
		Provider: providerName,
		Usage: Usage{
			PromptTokens:     int(completion.Usage.PromptTokens),
			CompletionTokens: int(completion.Usage.CompletionTokens),
			TotalTokens:      int(completion.Usage.TotalTokens),
		},
	}

	if len(completion.Choices) > 0 {
		choice := completion.Choices[0]

		// Set finish reason
		response.FinishReason = string(choice.FinishReason)

		// Extract content
		if choice.Message.Content != "" {
			response.Content = choice.Message.Content
		}

		// Extract tool calls
		if len(choice.Message.ToolCalls) > 0 {
			for _, tc := range choice.Message.ToolCalls {
				response.ToolCalls = append(response.ToolCalls, ToolCall{
					ID:        tc.ID,
					Name:      tc.Function.Name,
					Arguments: tc.Function.Arguments,
				})
			}
		}
	}

	return response
}

// UpdateClient updates the OpenAI client with a new API key
func (p *OpenAIProvider) UpdateClient(apiKey string) {
	if apiKey == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.apiKey = apiKey
	p.textConfiguration = openAITextConfiguration(apiKey)
	p.client = openai.NewClient(
		option.WithAPIKey(apiKey),
		option.WithHTTPClient(p.httpClient),
		option.WithMaxRetries(0), // Ori owns the retry budget; see NewOpenAIProvider.
	)
}
