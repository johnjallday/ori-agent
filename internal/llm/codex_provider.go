package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/johnjallday/ori-agent/internal/childenv"
	"github.com/johnjallday/ori-agent/internal/modelinfo"
)

// CodexProvider implements the Provider interface using the Codex CLI.
type CodexProvider struct {
	cliPath  string
	mcpStore *CLIMCPConfigStore

	// What the installed CLI's `features list` names, read on demand and kept
	// briefly; see codex_isolation.go. listFeatures replaces the CLI in tests.
	featuresMu   sync.Mutex
	featuresAt   time.Time
	features     map[string]codexFeature
	featuresErr  error
	listFeatures func(ctx context.Context, cliPath string) (map[string]codexFeature, error)
	// listModels replaces `codex debug models` in tests.
	listModels func(ctx context.Context, cliPath string) ([]byte, error)
}

// NewCodexProvider creates a new Codex provider backed by the Codex CLI.
func NewCodexProvider() (*CodexProvider, error) {
	cliPath, err := exec.LookPath("codex")
	if err != nil {
		return nil, fmt.Errorf("codex CLI not found: %w", err)
	}
	return &CodexProvider{
		cliPath:  cliPath,
		mcpStore: NewCLIMCPConfigStore(),
	}, nil
}

// Name returns the provider name.
func (p *CodexProvider) Name() string {
	return "codex"
}

// Type returns the provider type.
func (p *CodexProvider) Type() ProviderType {
	return ProviderTypeCloud
}

// Capabilities returns Codex CLI capabilities.
func (p *CodexProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		SupportsTools:            true,
		SupportsNativeMCP:        true,
		SupportsStreaming:        false,
		SupportsSystemPrompt:     true,
		SupportsTemperature:      false,
		RequiresAPIKey:           false,
		SupportsCustomEndpoint:   false,
		SupportsStructuredOutput: true,
		MaxContextWindow:         128000,
		// True only while the installed CLI can take the isolated posture.
		SupportsIsolatedChat: p.IsolatedChatAvailable(),
	}
}

// ValidateConfig validates the Codex configuration.
func (p *CodexProvider) ValidateConfig(_ ProviderConfig) error {
	if p.cliPath == "" {
		return fmt.Errorf("codex CLI not available")
	}
	return nil
}

// DefaultModels returns visible Codex CLI models from local cache with curated fallback.
func (p *CodexProvider) DefaultModels() []string {
	cached := loadCodexCachedModels()
	if len(cached) > 0 {
		return prioritizeCodexModels(dedupeModels(cached))
	}
	return prioritizeCodexModels(dedupeModels(modelinfo.GetCodexModels()))
}

// Chat sends a chat request via the Codex CLI.
func (p *CodexProvider) Chat(ctx context.Context, req ChatRequest) (*ChatResponse, error) {
	pictures, err := p.pictures(ctx, req.Model, req.Messages, !req.Isolated && req.WorkspaceID == "" && req.ExecutionScope == nil)
	if err != nil {
		return nil, err
	}
	if err := CheckIsolatedRequest(req); err != nil {
		return nil, err
	}
	if req.Isolated {
		// One posture only: the call is never run any other way when the CLI
		// cannot take it. The rules replace the CLI's own prompt, so stdin
		// carries only the messages.
		content, err := p.runCodexIsolated(ctx, req.Model, req.SystemPrompt, buildCodexPrompt("", req.Messages), req.ReasoningEffort)
		if err != nil {
			return nil, err
		}
		return &ChatResponse{Content: content, Model: req.Model, Provider: p.Name(), FinishReason: FinishReasonStop}, nil
	}
	prompt := buildCodexPrompt(req.SystemPrompt, req.Messages)
	// A nil map must stay nil: converted to an interface it would count as a
	// schema, and the CLI would be handed a schema file that says only "null".
	var schema any
	if req.ResponseSchema != nil {
		schema = req.ResponseSchema
	}
	if len(req.Tools) > 0 {
		var err error
		prompt, err = appendBrokeredToolProtocol(prompt, req.Tools, "Codex")
		if err != nil {
			return nil, err
		}
		schema = brokeredToolResponseSchema()
	}
	nat, err := p.prepareNativeMCP(req.MCPServers, req.WorkspaceID, req.WorkspaceDir, req.ExecutionScope)
	if err != nil {
		return nil, err
	}
	content, err := p.runCodexExec(ctx, req.Model, prompt, req.ReasoningEffort, schema, nat, pictures...)
	if err != nil {
		return nil, err
	}
	response := &ChatResponse{Content: content, Model: req.Model, Provider: p.Name(), FinishReason: FinishReasonStop}
	if len(req.Tools) == 0 {
		return response, nil
	}
	return decodeBrokeredToolResponse(p.Name(), content, req.Tools, response)
}

// StreamChat streams a chat completion response (not yet implemented).
func (p *CodexProvider) StreamChat(ctx context.Context, req ChatRequest) (StreamReader, error) {
	return nil, fmt.Errorf("streaming not yet implemented for Codex provider")
}

// ChatWithStructuredOutput sends a chat request with a JSON schema using Codex CLI.
func (p *CodexProvider) ChatWithStructuredOutput(ctx context.Context, req StructuredOutputRequest) (*ChatResponse, error) {
	pictures, err := p.pictures(ctx, req.Model, req.Messages, req.WorkspaceID == "" && req.ExecutionScope == nil)
	if err != nil {
		return nil, err
	}
	prompt := buildCodexPrompt(req.SystemPrompt, req.Messages)
	nat, err := p.prepareNativeMCP(req.MCPServers, req.WorkspaceID, req.WorkspaceDir, req.ExecutionScope)
	if err != nil {
		return nil, err
	}
	content, err := p.runCodexExec(ctx, req.Model, prompt, req.ReasoningEffort, req.Schema, nat, pictures...)
	if err != nil {
		return nil, err
	}
	return &ChatResponse{
		Content:  content,
		Model:    req.Model,
		Provider: p.Name(),
	}, nil
}

// pictures returns the pictures to hand to the CLI, once everything that would
// make it drop one has been ruled out.
func (p *CodexProvider) pictures(ctx context.Context, model string, messages []Message, textOnly bool) ([][]byte, error) {
	pictures, err := cliPictures(p.Name(), messages, textOnly)
	if err != nil || len(pictures) == 0 {
		return nil, err
	}
	if err := p.checkModelTakesPictures(ctx, model); err != nil {
		return nil, err
	}
	return pictures, nil
}

// checkModelTakesPictures reads the CLI's own list of models. The CLI leaves a
// picture out of a request to a text-only model and answers all the same. It
// does send one to a model it knows nothing about. With no model named, the CLI
// picks one, so all of them have to take pictures.
func (p *CodexProvider) checkModelTakesPictures(ctx context.Context, model string) error {
	raw, err := p.modelCatalog(ctx)
	if err != nil {
		return fmt.Errorf("could not ask the Codex CLI whether this model takes pictures: %w", err)
	}
	type entry struct {
		Slug            string   `json:"slug"`
		InputModalities []string `json:"input_modalities"`
	}
	var catalog struct {
		Models []entry `json:"models"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil || len(catalog.Models) == 0 {
		return errors.New("could not ask the Codex CLI whether this model takes pictures: it lists no models")
	}
	asked := catalog.Models
	if model != "" {
		// The CLI treats a name it does not list as the listed model with the
		// longest name that it starts with, also behind a "provider/"
		// (seen with 0.179.0).
		name := model[strings.LastIndex(model, "/")+1:]
		asked = nil
		for _, listed := range catalog.Models {
			if listed.Slug != "" && (strings.HasPrefix(model, listed.Slug) || strings.HasPrefix(name, listed.Slug)) &&
				(asked == nil || len(listed.Slug) > len(asked[0].Slug)) {
				asked = []entry{listed}
			}
		}
	}
	for _, listed := range asked {
		if listed.InputModalities != nil && !slices.Contains(listed.InputModalities, "image") {
			return fmt.Errorf("codex, model %s: %w", listed.Slug, ErrPicturesUnsupported)
		}
	}
	return nil
}

// codexNativeMCP holds the resolved elevated-posture execution context for a run.
type codexNativeMCP struct {
	ProfileName             string // codex --profile name (per-workspace MCP profile; empty when no MCP servers)
	WorkspaceDir            string // working dir / workspace-write primary root
	AdditionalWritableRoots []string
	NetworkPosture          CLINetworkPosture
	Scoped                  bool // capability scope, distinct from broad native-MCP
}

// prepareNativeMCP resolves the elevated execution context. A non-empty
// workspaceID means the agent is opted in (gate passed), so the run gets the
// elevated posture (workspace-write + localhost network + auto-approve) even
// when there are no MCP servers — a skill-only agent that drives tooling via the
// CLI's own shell still needs to write files and reach localhost. The
// per-workspace --profile is generated only when MCP servers are present.
func (p *CodexProvider) prepareNativeMCP(specs []MCPServerSpec, workspaceID, workspaceDir string, executionScope *CLIExecutionScope) (*codexNativeMCP, error) {
	if strings.TrimSpace(workspaceID) == "" {
		if executionScope != nil {
			return nil, fmt.Errorf("scoped codex execution requires a workspace id")
		}
		return nil, nil
	}
	nat := &codexNativeMCP{WorkspaceDir: workspaceDir}
	if executionScope != nil {
		normalized, err := normalizeCLIExecutionScope(executionScope)
		if err != nil {
			return nil, err
		}
		nat.WorkspaceDir = normalized.WorkspaceRoot
		nat.AdditionalWritableRoots = append([]string(nil), normalized.AdditionalWritableRoots...)
		nat.NetworkPosture = normalized.NetworkPosture
		nat.Scoped = true
	}
	if len(specs) > 0 && p.mcpStore != nil {
		profileName, err := p.mcpStore.EnsureCodexProfile(workspaceID, specs, DefaultCLIAgentPosture())
		if err != nil {
			return nil, fmt.Errorf("prepare codex mcp profile: %w", err)
		}
		nat.ProfileName = profileName
	}
	return nat, nil
}

func buildCodexPrompt(systemPrompt string, messages []Message) string {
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

// buildCodexArgs assembles the codex exec args. A non-nil nat selects the
// native-MCP run (workspace-write sandbox, auto-approved, per-workspace
// --profile supplying the MCP servers); nil keeps the read-only text-only run.
func buildCodexArgs(model, reasoningEffort, schemaPath, outPath string, nat *codexNativeMCP) []string {
	args := []string{
		"exec",
		"-c",
		`model_reasoning_effort="` + normalizeCodexReasoningEffort(reasoningEffort) + `"`,
		"--color",
		"never",
	}

	if nat != nil {
		// Both native postures use Codex's documented workspace-write sandbox and
		// headless approval. Capability scope additionally uses the documented
		// --add-dir roots. General shell network stays disabled there; the
		// capability_local posture reaches loopback only through an exact trusted
		// MCP/helper operation, never arbitrary curl from a prompt.
		networkAccess := "true" // legacy broad native-MCP behavior
		if nat.Scoped {
			networkAccess = "false"
		}
		args = append(args,
			"--sandbox", "workspace-write",
			"-c", `approval_policy="never"`,
			"-c", "sandbox_workspace_write.network_access="+networkAccess,
		)
		if nat.Scoped {
			args = append(args, "--ignore-user-config", "--ignore-rules", "--ephemeral")
			for _, root := range nat.AdditionalWritableRoots {
				args = append(args, "--add-dir", root)
			}
		}
		if strings.TrimSpace(nat.ProfileName) != "" {
			args = append(args, "--profile", nat.ProfileName)
		}
	} else {
		// Text-only run (unchanged): read-only, no MCP.
		args = append(args, "--sandbox", "read-only")
	}

	args = append(args, "--skip-git-repo-check", "--output-last-message", outPath)
	if model != "" {
		args = append(args, "--model", model)
	}
	if schemaPath != "" {
		args = append(args, "--output-schema", schemaPath)
	}
	args = append(args, "-")
	return args
}

// withCodexPictures adds pictures to a run's arguments and changes none of
// them. --image takes every argument up to the next option, so it goes ahead
// of the options. --ephemeral only keeps the CLI from storing the session,
// which would hold a copy of each picture.
func withCodexPictures(args, paths []string) []string {
	out := []string{args[0], "--ephemeral"}
	for _, path := range paths {
		out = append(out, "--image", path)
	}
	return append(out, args[1:]...)
}

func (p *CodexProvider) runCodexExec(ctx context.Context, model, prompt, reasoningEffort string, schema any, nat *codexNativeMCP, pictures ...[]byte) (string, error) {
	var schemaPath string
	if schema != nil {
		tmpSchema, err := os.CreateTemp("", "codex-schema-*.json")
		if err != nil {
			return "", fmt.Errorf("codex schema temp file: %w", err)
		}
		defer func() { _ = os.Remove(tmpSchema.Name()) }()
		schemaPath = tmpSchema.Name()

		payload, err := json.Marshal(schema)
		if err != nil {
			_ = tmpSchema.Close()
			return "", fmt.Errorf("codex schema marshal: %w", err)
		}
		if _, err := tmpSchema.Write(payload); err != nil {
			_ = tmpSchema.Close()
			return "", fmt.Errorf("codex schema write: %w", err)
		}
		if err := tmpSchema.Close(); err != nil {
			return "", fmt.Errorf("codex schema close: %w", err)
		}
	}

	dir := ""
	if nat != nil {
		dir = nat.WorkspaceDir
	}
	var paths []string
	var stop []func(*exec.Cmd)
	if len(pictures) > 0 {
		stop = append(stop, stopWithChildren)
		folder, err := newPictureFolder(pictures)
		if err != nil {
			return "", err
		}
		defer folder.remove()
		paths = folder.paths
	}
	return p.execCodex(ctx, prompt, dir, func(outPath string) []string {
		args := buildCodexArgs(model, reasoningEffort, schemaPath, outPath, nat)
		if len(paths) > 0 {
			args = withCodexPictures(args, paths)
		}
		return args
	}, stop...)
}

// cliStopGrace is how long a stopped CLI has to end before it is killed and
// its output is no longer waited for.
const cliStopGrace = 3 * time.Second

// stopWithChildren asks the CLI to end before killing it. An installed CLI can
// be a launcher that passes SIGTERM on to the program that does the work, and
// cannot pass on a kill. Without the limit, a child left running would hold the
// output open, and the pictures would stay until it was done.
func stopWithChildren(cmd *exec.Cmd) {
	cmd.WaitDelay = cliStopGrace
	cmd.Cancel = func() error {
		if err := cmd.Process.Signal(syscall.SIGTERM); err == nil || errors.Is(err, os.ErrProcessDone) {
			return err
		}
		return cmd.Process.Kill() // Windows has no SIGTERM
	}
}

// execCodex runs the CLI once with the prompt on stdin and returns its last
// message. dir, when set, is the working folder; args is given the file the
// CLI is told to write that message to. prepare may change how the command is
// stopped.
func (p *CodexProvider) execCodex(ctx context.Context, prompt, dir string, args func(outPath string) []string, prepare ...func(*exec.Cmd)) (string, error) {
	tmpOut, err := os.CreateTemp("", "codex-output-*.txt")
	if err != nil {
		return "", fmt.Errorf("codex output temp file: %w", err)
	}
	tmpOutPath := tmpOut.Name()
	_ = tmpOut.Close()
	defer func() { _ = os.Remove(tmpOutPath) }()

	// #nosec G204 -- cliPath comes from exec.LookPath("codex") and every scoped
	// filesystem/network argument is canonicalized and allowlisted above; exec
	// receives an argv slice directly and never invokes a shell.
	cmd := exec.CommandContext(ctx, p.cliPath, args(tmpOutPath)...)
	if dir != "" {
		cmd.Dir = dir
	}
	// Codex hands an MCP server it starts a list of its own plus what its
	// configuration file sets, never the rest of this environment (codex-cli
	// 0.179.0), so a server's required names are not added here: they would
	// reach the model's shell and not the server.
	cmd.Env = childenv.Build(childenv.CodexSignIn, nil)
	childenv.LogStart("Starting CLI model run", p.Name(), cmd.Env)
	cmd.Stdin = strings.NewReader(prompt)
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	for _, change := range prepare {
		change(cmd)
	}

	err = cmd.Run()
	if errors.Is(err, exec.ErrWaitDelay) && ctx.Err() == nil {
		err = nil // it succeeded; something it started still holds the output
	}
	if err != nil {
		msg := codexFailureDetail(stderr.String(), prompt)
		if msg == "" {
			msg = codexFailureDetail(stdout.String(), prompt)
		}
		interrupted := cliStoppedBySignal(err) || codexTurnInterrupted(msg)
		overloaded := codexProviderOverloaded(msg)
		if msg == "" {
			msg = "codex exec failed"
		}
		if ctxErr := ctx.Err(); ctxErr != nil {
			return "", fmt.Errorf("%s: %w", msg, ctxErr)
		}
		runErr := fmt.Errorf("%s: %w", msg, err)
		if interrupted {
			return "", NewProviderError(p.Name(), CategoryInterrupted, runErr)
		}
		if overloaded {
			return "", NewProviderError(p.Name(), CategoryProviderOverloaded, runErr)
		}
		return "", runErr
	}

	outBytes, err := os.ReadFile(tmpOutPath) // #nosec G304 -- path is returned by os.CreateTemp in this process
	if err != nil {
		return "", fmt.Errorf("codex read output: %w", err)
	}
	content := strings.TrimSpace(string(outBytes))
	if content == "" {
		content = strings.TrimSpace(stdout.String())
	}
	if content == "" {
		return "", fmt.Errorf("codex returned empty response")
	}

	return content, nil
}

func normalizeCodexReasoningEffort(effort string) string {
	switch strings.ToLower(strings.TrimSpace(effort)) {
	case "low":
		return "low"
	case "medium":
		return "medium"
	case "high":
		return "high"
	case "xhigh":
		return "xhigh"
	default:
		return "medium"
	}
}

// LoadCodexCachedModels returns the visible Codex models from the local CLI
// model cache. It returns nil when the cache is absent or unreadable, allowing
// callers to fall back to a curated default list.
func LoadCodexCachedModels() []string {
	return loadCodexCachedModels()
}

func loadCodexCachedModels() []string {
	cachePath := filepath.Join(codexHomeDir(), "models_cache.json")
	data, err := os.ReadFile(cachePath) // #nosec G304 -- fixed filename under the operator-selected local CODEX_HOME
	if err != nil {
		return nil
	}

	var payload struct {
		Models []struct {
			Slug       string `json:"slug"`
			Visibility string `json:"visibility"`
		} `json:"models"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return nil
	}

	models := make([]string, 0, len(payload.Models))
	for _, model := range payload.Models {
		slug := strings.TrimSpace(model.Slug)
		if slug == "" {
			continue
		}
		// Trust the Codex CLI cache for which models are selectable. This includes
		// newer GPT-5 variants such as gpt-5.4 that do not include "codex" in
		// the slug but are still available in the local CLI.
		if !isCodexCacheModelVisible(model.Visibility) {
			continue
		}
		models = append(models, slug)
	}
	return models
}

func isCodexCacheModelVisible(visibility string) bool {
	switch strings.ToLower(strings.TrimSpace(visibility)) {
	case "hide", "hidden":
		return false
	default:
		return true
	}
}

func codexHomeDir() string {
	if home := strings.TrimSpace(os.Getenv("CODEX_HOME")); home != "" {
		return home
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		return ".codex"
	}
	return filepath.Join(userHome, ".codex")
}

func dedupeModels(models []string) []string {
	seen := make(map[string]struct{}, len(models))
	deduped := make([]string, 0, len(models))

	for _, model := range models {
		clean := strings.TrimSpace(model)
		if clean == "" {
			continue
		}
		key := strings.ToLower(clean)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		deduped = append(deduped, clean)
	}

	return deduped
}

func prioritizeCodexModels(models []string) []string {
	if len(models) == 0 {
		return models
	}

	prioritized := append([]string(nil), models...)
	sort.SliceStable(prioritized, func(i, j int) bool {
		iPreferred := isPreferredCodexModel(prioritized[i])
		jPreferred := isPreferredCodexModel(prioritized[j])
		if iPreferred != jPreferred {
			return iPreferred
		}
		return false
	})
	return prioritized
}

func isPreferredCodexModel(model string) bool {
	normalized := strings.ToLower(strings.TrimSpace(model))
	return normalized == "gpt-5.3-codex" ||
		strings.HasPrefix(normalized, "gpt-5.3-codex-") ||
		normalized == "gpt-5-3-codex" ||
		strings.HasPrefix(normalized, "gpt-5-3-codex-")
}
