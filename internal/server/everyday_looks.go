package server

import (
	"context"
	"strings"
	"sync"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

// lookModelHolds keeps a workspace's first look on the model its question
// named, for as long as that look runs.
type lookModelHolds struct {
	mu   sync.Mutex
	pins map[string]string
}

func (l *lookModelHolds) hold(id, pin string) func() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.pins == nil {
		l.pins = make(map[string]string)
	}
	l.pins[id] = pin
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		delete(l.pins, id)
	}
}

func (l *lookModelHolds) held(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	_, ok := l.pins[id]
	return ok
}

func (l *lookModelHolds) allows(id, pin string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	held, ok := l.pins[id]
	return !ok || held == pin
}

var errLookModelChanged = &folderlook.ModelError{Cause: folderlook.Cause{Kind: folderlook.CauseModelChanged},
	Err: folderlook.ErrModelChanged}

func (b *ServerBuilder) wireEverydayLooks(base sessionhttp.TeamBase) {
	if b.sessionHandler == nil || b.sessionStore == nil || b.sessionStore.DB() == nil {
		return
	}
	reports, _ := b.sessionStore.(session.TeamReportStore)
	b.sessionHandler.SetEverydayLooks(sessionhttp.EverydayLooks{
		Places:  session.NewEverydayLookStore(b.sessionStore.DB()),
		Reports: reports,
		Base:    base,
		Assistant: func(ctx context.Context, owner, hq string) string {
			if b.personalAssistantStore == nil {
				return ""
			}
			state, err := b.personalAssistantStore.GetState(ctx, owner)
			if err != nil || state == nil || state.Status != personalassistant.StatusActive || state.HQWorkspaceID != hq {
				return ""
			}
			return state.GlobalAgentProfileName
		},
		Model: b.everydayLookModel,
		Hold:  b.lookModels.hold,
		Positions: func(ctx context.Context, owner string) map[string]sessionhttp.LookPoint {
			if b.workspaceMapService == nil {
				return nil
			}
			layout, err := b.workspaceMapService.Load(ctx, owner)
			if err != nil {
				logger.Warn("Team looks run in the card's order: the Map's layout could not be read", logger.Fields{"error": err.Error()})
				return nil
			}
			points := make(map[string]sessionhttp.LookPoint, len(layout.Positions))
			for id, p := range layout.Positions {
				points[id] = sessionhttp.LookPoint{X: p.X, Y: p.Y}
			}
			return points
		},
	})
}

// everydayLookModel is the model a manager's first look would use now, found
// the way that look finds it: names for the Documents look, which sends one
// names-only request, and otherwise the manager's own turn. It asks nothing of
// any provider but the ones a manager with no provider set leaves to be found.
func (b *ServerBuilder) everydayLookModel(id, agent string, names bool) (sessionhttp.LookModel, bool) {
	var none sessionhttp.LookModel
	if names {
		ask, err := b.documentsNamesAsk(id, agent, "")
		if err != nil {
			return none, false
		}
		// Codex can refuse one model, or every call while it has global
		// instructions. The question must not name one that would not be asked.
		if checker, ok := ask.provider.(llm.IsolatedModelChecker); ok && checker.CheckIsolatedModel(ask.req.Model) != nil {
			return none, false
		}
		return sessionhttp.LookModel{Model: lookModelLabel(providerDisplayName(ask.name, ask.name), ask.req.Model), Pin: ask.pin()}, true
	}
	chat, ref, err := b.agentToolModel(id, agent)
	if err != nil || chat == nil {
		return none, false
	}
	return sessionhttp.LookModel{Model: lookModelLabel(ref.Provider, ref.Model), Pin: b.toolLookPin(id, agent)}, true
}

func lookModelLabel(provider, model string) string {
	return model + " (" + provider + ")"
}

// lookModelPin tells one destination from any other: the provider, the model,
// and where that provider is configured to send.
func lookModelPin(name, model string, provider llm.Provider) string {
	pin := name + "\x00" + model
	if bounded, ok := provider.(llm.BoundedTextProvider); ok {
		pin += "\x00" + bounded.BoundedTextConfiguration()
	}
	return pin
}

// toolLookPin is the pin of the model agentToolModel resolves for this agent.
func (b *ServerBuilder) toolLookPin(id, agent string) string {
	local, found, err := b.workspaceStore.GetWorkspaceAgent(id, agent)
	if err != nil || !found || local == nil {
		return ""
	}
	settings := local.Settings.WithDefaultModel(b.systemModel())
	model := strings.TrimSpace(settings.Model)
	name := libraryManagerProviderName(settings.Provider, model, b.llmFactory)
	provider, err := b.llmFactory.GetProvider(name)
	if err != nil || provider == nil {
		return ""
	}
	return lookModelPin(name, model, provider)
}
