package workspaceapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

// The temporary skill is a single decision, not a persistent agent prompt or
// a Toolbox assignment. Chat receives neither the draft nor the manager's tools.
type Advisor struct {
	Provider llm.BoundedTextProvider
	Model    string
}
type advisorOffer struct {
	Label string `json:"label"`
	Pin   string `json:"pin"`
	Local bool   `json:"local"`
}

func (a Advisor) offer() *advisorOffer {
	if a.Provider == nil || a.Model == "" || !a.Provider.Capabilities().SupportsIsolatedChat {
		return nil
	}
	origin, pin := llm.ReviewedTextDestination(a.Provider)
	if origin == "" || pin == "" {
		return nil
	}
	_, address, _ := strings.Cut(origin, " (")
	u, e := url.Parse(strings.TrimSuffix(address, ")"))
	if e != nil {
		return nil
	}
	// An "ollama" label alone does not rule out a cloud-backed model.
	local := slices.Contains([]string{"lmstudio", "mlx_lm"}, a.Provider.Name()) && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())
	digest := sha256.Sum256([]byte(pin + "\x00" + a.Model))
	return &advisorOffer{origin + " / " + a.Model, hex.EncodeToString(digest[:]), local}
}

type decisionStats struct {
	Stage    string `json:"stage"`
	Window   int    `json:"window"`
	Bytes    int    `json:"input_bytes"`
	Reserve  int    `json:"reserve"`
	Input    int    `json:"input_tokens"`
	Output   int    `json:"output_tokens"`
	Elapsed  int64  `json:"elapsed_ms"`
	Calls    int    `json:"calls"`
	Fallback bool   `json:"fallback"`
}

const decisionLimit = 6
const decisionOutput = 192
const decisionTimeout = 25 * time.Second

func question(stage string) (string, []string) {
	switch stage {
	case "begin":
		return "Choose the next design question. direction: loans; source: statement review; layout: other tracker; preview: already specified.", []string{"direction", "source", "layout", "preview"}
	case "direction":
		return "The user borrows things. You asked: do you also lend your own things to other people? If someone else takes the user’s things, choose both. If the user only borrows, choose borrow. If uncertain, clarify.", []string{"both", "borrow", "clarify"}
	case "layout":
		return "Which view does the owner want? dashboard for charts or filtering, list for a plain list. Otherwise clarify.", []string{"dashboard", "list", "clarify"}
	case "source":
		return "Which source? manual for hand entry or samples for fictional issuers only. Otherwise clarify.", []string{"manual", "samples", "clarify"}
	case "revise":
		return "Choose one requested view change. dashboard for charts or filtering, form to mark complete, days for time until due, first for unfinished first. Otherwise other.", []string{"dashboard", "form", "days", "first", "other"}
	default:
		return "", nil
	}
}

func (a Advisor) decide(ctx context.Context, stage, text string) (string, *decisionStats) {
	stats := &decisionStats{Stage: stage, Reserve: decisionOutput, Fallback: true}
	system, allowed := question(stage)
	if system == "" || text == "" || a.Provider == nil {
		return "", stats
	}
	system += " Reply with one JSON object containing only focus."
	schema := map[string]any{"type": "object", "properties": map[string]any{"focus": map[string]any{"type": "string", "enum": allowed}}, "required": []string{"focus"}, "additionalProperties": false}
	encoded, _ := json.Marshal(schema)
	stats.Bytes = len(text) + len(system) + len(encoded)
	// UTF-8 bytes overestimate ordinary token counts; reserve the message framing
	// separately and never silently grow the request to the model's full window.
	stats.Window = min(llm.ResolveModelContextWindow(a.Provider, a.Model), 2048)
	if stats.Bytes+256+decisionOutput > stats.Window {
		return "", stats
	}
	ctx, cancel := context.WithTimeout(ctx, decisionTimeout)
	defer cancel()
	start := time.Now()
	stats.Calls = 1
	result, err := a.Provider.Chat(ctx, llm.ChatRequest{SystemPrompt: system, Model: a.Model, Messages: []llm.Message{{Role: llm.RoleUser, Content: text}}, ResponseSchema: schema, ContextWindowTokens: stats.Window, MaxTokens: decisionOutput, SingleAttempt: true, Isolated: true, ProviderConfiguration: a.Provider.BoundedTextConfiguration()})
	stats.Elapsed = time.Since(start).Milliseconds()
	if err != nil || ctx.Err() != nil || result == nil || len(result.ToolCalls) > 0 || len(result.Content) > 96 {
		return "", stats
	}
	stats.Input, stats.Output = result.Usage.PromptTokens, result.Usage.CompletionTokens
	if stats.Input+decisionOutput > stats.Window || stats.Output > decisionOutput {
		return "", stats
	}
	var reply map[string]string
	if json.Unmarshal([]byte(llm.StripCodeFence(result.Content)), &reply) != nil || len(reply) != 1 || !slices.Contains(allowed, reply["focus"]) {
		return "", stats
	}
	stats.Fallback = false
	return reply["focus"], stats
}

func (h *Handler) assistant() Advisor {
	if h.Advisor == nil {
		return Advisor{}
	}
	return h.Advisor()
}

// One owner send, at most one call. Never hold the review-consumption lock
// across a model request. Recheck both revisions when saving the suggestion.
func (h *Handler) advice(ctx context.Context, c command, current *Design, pending *designDraft) (string, *decisionStats) {
	if c.Destination == "" || c.Goal == "" || c.Mode == "cancel" || c.Mode == "resume" {
		return "", nil
	}
	stage := c.Mode
	if stage == "answer" && pending != nil {
		stage = pending.Focus
	}
	if stage == "begin" && current != nil {
		stage = "revise"
	}
	a := h.assistant()
	offer := a.offer()
	if offer == nil || offer.Pin != c.Destination || pending != nil && pending.Turns >= decisionLimit {
		return "", &decisionStats{Stage: stage, Fallback: true}
	}
	return a.decide(ctx, stage, c.Goal)
}

// A classifier can select a supported alternative, never add an operation.
// Explicit recognized choices have priority over model suggestions.
func guidedChange(text, decision string, d *Design) (Design, error) {
	result, err := localDesign(text, d)
	if err == nil || d == nil {
		return result, err
	}
	if alias := map[string]string{"dashboard": "add a dashboard", "form": "add a form", "days": "calculate days remaining", "first": "put unfinished first"}[decision]; alias != "" {
		return localDesign(alias, d)
	}
	return result, err
}
