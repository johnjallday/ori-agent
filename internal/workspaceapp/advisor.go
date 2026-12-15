package workspaceapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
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

func (a Advisor) decide(ctx context.Context, stage, focus, text string) (suggestion, *decisionStats) {
	stats := &decisionStats{Stage: stage, Reserve: decisionOutput, Fallback: true}
	system, schema := generation(stage, focus)
	if system == "" || text == "" || a.Provider == nil || ctx.Err() != nil {
		return suggestion{}, stats
	}
	encoded, _ := json.Marshal(schema)
	stats.Bytes = len(text) + len(system) + len(encoded)
	// UTF-8 bytes overestimate ordinary token counts; reserve the message framing
	// separately and never silently grow the request to the model's full window.
	stats.Window = min(llm.ResolveModelContextWindow(a.Provider, a.Model), 2048)
	if stats.Bytes+256+decisionOutput > stats.Window {
		return suggestion{}, stats
	}
	ctx, cancel := context.WithTimeout(ctx, decisionTimeout)
	defer cancel()
	start := time.Now()
	stats.Calls = 1
	result, err := a.Provider.Chat(ctx, llm.ChatRequest{SystemPrompt: system, Model: a.Model, Messages: []llm.Message{{Role: llm.RoleUser, Content: text}}, ResponseSchema: schema, ContextWindowTokens: stats.Window, MaxTokens: decisionOutput, SingleAttempt: true, Isolated: true, ProviderConfiguration: a.Provider.BoundedTextConfiguration()})
	stats.Elapsed = time.Since(start).Milliseconds()
	if err != nil || ctx.Err() != nil || result == nil || len(result.ToolCalls) > 0 || len(result.Content) > 1536 {
		return suggestion{}, stats
	}
	stats.Input, stats.Output = result.Usage.PromptTokens, result.Usage.CompletionTokens
	if stats.Input+decisionOutput > stats.Window || stats.Output > decisionOutput {
		return suggestion{}, stats
	}
	dec := json.NewDecoder(strings.NewReader(llm.StripCodeFence(result.Content)))
	dec.DisallowUnknownFields()
	var s suggestion
	switch stage {
	case "discover", "followup":
		var q interview
		if dec.Decode(&q) != nil || !q.valid() {
			return suggestion{}, stats
		}
		s.Interview = &q
	case "source":
		var reply struct {
			Source string `json:"source"`
		}
		if dec.Decode(&reply) != nil || !slices.Contains([]string{"manual", "samples"}, reply.Source) {
			return suggestion{}, stats
		}
		s.Source = reply.Source
	default:
		var p fieldPlan
		if dec.Decode(&p) != nil || !p.valid(stage) {
			return suggestion{}, stats
		}
		s.Plan = &p
	}
	if dec.Decode(new(any)) != io.EOF {
		return suggestion{}, stats
	}
	stats.Fallback = false
	return s, stats
}

func (h *Handler) assistant() Advisor {
	if h.Advisor == nil {
		return Advisor{}
	}
	return h.Advisor()
}

// One owner send, at most one call. Never hold the review-consumption lock
// across a model request. Recheck both revisions when saving the suggestion.
func (h *Handler) advice(ctx context.Context, c command, stage string, d *designDraft) (suggestion, *decisionStats) {
	if c.Destination == "" || c.Goal == "" && stage != "followup" {
		return suggestion{}, nil
	}
	a := h.assistant()
	offer := a.offer()
	if offer == nil || offer.Pin != c.Destination || d.Turns >= decisionLimit {
		return suggestion{}, &decisionStats{Stage: stage, Fallback: true}
	}
	// A remote turn is limited to the sentence in the consent control. Only
	// a pinned loopback model can see the previous generated question.
	text := c.Goal
	if stage == "followup" {
		if !offer.Local || d.Interview == nil {
			return suggestion{}, nil
		}
		q := d.Interview
		text = "Collection: " + q.Collection + "\nPrevious question: " + q.Question + "\nPrevious replies: " + strings.Join(q.Choices, "; ")
	} else if offer.Local && d.Interview != nil && c.Mode == "answer" {
		q := d.Interview
		text = "Collection: " + q.Collection + "\nQuestion: " + q.Question + "\nAnswer: " + text
		if stage == "direction" {
			var fields []string
			for _, f := range d.Design.Fields {
				fields = append(fields, f.Name)
			}
			text = "Existing fields: " + strings.Join(fields, ", ") + "\n" + text
		}
	} else if offer.Local && stage == "revise" {
		text = "Collection: " + d.Design.Collection + "\nChange: " + text
	}
	return a.decide(ctx, stage, d.Focus, text)
}
