package projectlibrary

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// An ask belongs to the open draft, not the song or the proposal queue. Only
// its receipt survives the POST. Reopening the round never replays an answer.
const (
	RunModeTags    = "tags"
	tagRunPrefix   = "tags-"
	tagSuggestTool = "home_library_suggest_tags"
)

func tagRun(run ProposalRun) bool {
	return run.Mode == RunModeTags && strings.HasPrefix(run.ScanID, tagRunPrefix)
}

func (s *Store) tagTurnLive(doc Document) bool {
	for _, run := range doc.ProposalRuns {
		if tagRun(run) && s.presentRun(run).Status == runStarted {
			return true
		}
	}
	return false
}

// TagLead names the primary bound instance, not a role label or a fallback
// agent. An unstaffed Base keeps its ordinary, model-free round.
func TagLead(home *workspace.Workspace) string {
	authority, _ := boundHomeManager(home.GetAssistantProgramState(), home)
	return authority.AgentName
}

// TagAsk names only the songs on screen and the view that drew them. No
// prompt material, tool, model or authority comes from the browser.
type TagAsk struct {
	Rows []TagAskRow `json:"rows"`
	Lead string      `json:"lead"`
	// The disclosure the owner saw, never a grant. Refuse a stale disclosure.
	Details  bool      `json:"details,omitempty"`
	Names    bool      `json:"names,omitempty"`
	TimeZone string    `json:"-"`
	Sitting  time.Time `json:"-"`
	NewFirst bool      `json:"-"`
}

type TagAskRow struct {
	ID             string `json:"id"`
	EntryRevision  int64  `json:"entry_revision"`
	FieldsRevision int64  `json:"fields_revision"`
}

type TagAnswer struct {
	Suggestions map[string][]string `json:"suggestions,omitempty"`
}

func (a TagAsk) matches(batch *TagBatch) bool {
	if batch == nil || len(batch.Rows) != len(a.Rows) {
		return false
	}
	for i, row := range batch.Rows {
		if a.Rows[i] != (TagAskRow{row.ID, row.EntryRevision, row.FieldsRevision}) {
			return false
		}
	}
	return true
}

// AskTags waits for one bounded answer. The durable claim fences this turn
// against an asked read, another ask, a scan and the brief after a fill.
func (r *ManagerRunner) AskTags(ctx context.Context, scope Scope, ask TagAsk) (TagAnswer, error) {
	if len(ask.Rows) == 0 || len(ask.Rows) > TagRoundBatch || (ask.TimeZone != "" && !timeZoneName.MatchString(ask.TimeZone)) {
		return TagAnswer{}, ErrConflict
	}
	home, state, current, err := r.homeScope(scope.HomeID)
	if err != nil || current != scope || r.host.TagField == nil {
		return TagAnswer{}, ErrUnavailable
	}
	authority, bound := boundHomeManager(state, home)
	if !bound {
		return TagAnswer{}, ErrNoManager
	}
	grant, details := songFactsGrantOf(state)
	if authority.AgentName != ask.Lead || ask.Details != details || ask.Names != grant.names {
		return TagAnswer{}, ErrConflict
	}
	if _, err := r.library.authorizeManager(authority); err != nil {
		return TagAnswer{}, err
	}
	if r.host.Model == nil {
		return TagAnswer{}, ErrNoManagerModel
	}
	chat, model, err := r.host.Model(ctx, scope.HomeID, authority.AgentName)
	if err != nil || chat == nil || strings.TrimSpace(model) == "" || !validText(model, 160) {
		return TagAnswer{}, ErrNoManagerModel
	}
	field, ok := r.host.TagField(home)
	if !ok {
		return TagAnswer{}, ErrUnavailable
	}
	run, claimed, err := r.library.claimProposalRun(scope, ProposalRun{ScanID: tagRunPrefix + newID(), Status: runStarted,
		Mode: RunModeTags, AgentName: authority.AgentName, Model: model, StartedAt: r.library.now().UTC()})
	if err != nil {
		return TagAnswer{}, err
	}
	if !claimed {
		return TagAnswer{}, ErrReadBusy
	}
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	spent := &turnSpend{rules: r.rulesForTurn(scope.HomeID)}
	authority.Run = ManagerRunContext{ScanID: run.ScanID, Model: model}
	tool := &tagAnswerTool{runner: r, scope: scope, authority: authority, grant: grant}
	status, reason, turnErr := r.suggestTags(ctx, tool, chat, field, ask, spent)
	finished, err := r.library.finishProposalRun(scope, run.ScanID, status, reason, spent.tokens, spent.rulesGiven())
	if err != nil {
		return TagAnswer{}, err
	}
	if turnErr != nil || finished.Status != runFinished || finished.Reason != "" || ctx.Err() != nil {
		return TagAnswer{}, turnErr
	}
	return tool.answer, nil
}

func (r *ManagerRunner) suggestTags(ctx context.Context, tool *tagAnswerTool, chat ManagerChat, field WordsField,
	ask TagAsk, spent *turnSpend) (string, string, error) {
	doc, state, err := r.library.readSnapshot(tool.scope)
	if err != nil {
		return runSkipped, "unavailable", err
	}
	if grant, _ := songFactsGrantOf(state); grant != tool.grant {
		return runSkipped, "superseded", ErrConflict
	}
	round := r.library.drawTagRound(tool.scope, doc, state, field.ID, field.TagKinds, ask.TimeZone, ask.Sitting, ask.NewFirst)
	if !ask.matches(round.Batch) {
		return runSkipped, "superseded", ErrConflict
	}
	tool.field = field
	tool.songs = make(map[string][sha256.Size]byte, len(round.Batch.Rows))
	for _, row := range round.Batch.Rows {
		tool.songs[row.ID] = tagSongStamp(sessionEntry(doc, row.ID))
	}
	prompt := tagPrompt(doc, state, round, field.ID, tool)
	if len(tool.words) == 0 {
		return runFinished, "", nil
	}
	if !tool.authorized(ctx) {
		if ctx.Err() != nil {
			return runSkipped, "time_limit", nil
		}
		return runSkipped, "unavailable", ErrUnavailable
	}
	status, reason, _ := r.turn(ctx, tool.authority, chat, tool.authority.Run.Model, prompt, spent)
	if ctx.Err() != nil {
		return runSkipped, "time_limit", nil
	}
	if tool.refused {
		return runSkipped, "superseded", nil
	}
	return status, reason, nil
}

// This tool exists only in the request. It has no write method, no public
// registration and no prose result. The turn discards the model's own text.
type tagAnswerTool struct {
	runner    *ManagerRunner
	scope     Scope
	authority ManagerAuthority
	field     WordsField
	songs     map[string][sha256.Size]byte
	grant     songFactsGrant
	words     map[string]string
	answer    TagAnswer
	refused   bool
}

// A pass or a fill need not bump either song revision. Compare the whole
// saved entry for the few requested songs without keeping any name in the tool.
func tagSongStamp(entry *Entry) [sha256.Size]byte {
	data, _ := json.Marshal(entry)
	return sha256.Sum256(data)
}

// Check the exact instance and the disclosure again immediately before the
// model call and before accepting its answer. Off and back on is a new grant.
func (t *tagAnswerTool) authorized(ctx context.Context) bool {
	if scope, err := t.runner.library.authorizeManager(t.authority); err != nil || scope != t.scope || ctx.Err() != nil {
		return false
	}
	home, state, scope, err := t.runner.homeScope(t.scope.HomeID)
	if err != nil || scope != t.scope || !boundManager(state, home, t.authority) ||
		(!t.grant.grantedAt.IsZero() && !t.grant.activeIn(state)) {
		return false
	}
	field, ok := t.runner.host.TagField(home)
	return ok && field.ID == t.field.ID && field.TagKinds.Equal(t.field.TagKinds)
}

func (*tagAnswerTool) Definition() toolapi.ToolDefinition {
	item := map[string]any{"type": "object", "additionalProperties": false, "required": []string{"id", "tags"},
		"properties": map[string]any{"id": map[string]any{"type": "string"},
			"tags": map[string]any{"type": "array", "maxItems": MaxTags, "items": map[string]any{"type": "string"}}}}
	return toolapi.ToolDefinition{Name: tagSuggestTool, Description: "Suggest list words for the batch in one call. Saves no tags.",
		Parameters: map[string]any{"type": "object", "additionalProperties": false, "required": []string{"songs"},
			"properties": map[string]any{"songs": map[string]any{"type": "array", "maxItems": TagRoundBatch, "items": item}}}}
}

func (t *tagAnswerTool) Call(ctx context.Context, raw string) (string, error) {
	var input struct {
		Songs []struct {
			ID   string   `json:"id"`
			Tags []string `json:"tags"`
		} `json:"songs"`
	}
	if len(raw) > managerToolResultBytes || json.Unmarshal([]byte(raw), &input) != nil {
		return "", ErrConflict
	}
	if !t.authorized(ctx) {
		t.refused = true
		return "", ErrUnavailable
	}
	doc, state, err := t.runner.library.readSnapshot(t.scope)
	run, ok := findProposalRun(doc, t.authority.Run.ScanID)
	if err != nil || !ok || !tagRun(run) || t.runner.library.presentRun(run).Status != runStarted ||
		(!t.grant.grantedAt.IsZero() && !t.grant.activeIn(state)) {
		t.refused = true
		return "", ErrUnavailable
	}
	// Both lists must hold a word. A removal during inference wins, as does
	// the current spelling. Never echo model-provided text, even for a match.
	uses := doc.TagUses(t.field.ID)
	list := drawListFor(t.field.ID, t.field.TagKinds, doc.TagList, uses)
	words := make(map[string]string)
	for _, use := range listCandidates(uses, list) {
		if key := TagKey(use.Value); t.words[key] != "" {
			words[key] = use.Value
		}
	}
	picks := make(map[string][]string)
	for id, stamp := range t.songs {
		entry := sessionEntry(doc, id)
		if entry == nil || doc.LeftOut(*entry) || tagSongStamp(entry) != stamp {
			delete(t.songs, id)
		}
	}
	for _, song := range input.Songs {
		if _, eligible := t.songs[song.ID]; !eligible {
			continue
		}
		for _, value := range song.Tags {
			if len(picks[song.ID]) == MaxTags {
				break
			}
			if word := words[TagKey(value)]; word != "" && !slices.Contains(picks[song.ID], word) {
				picks[song.ID] = append(picks[song.ID], word)
			}
		}
	}
	t.answer.Suggestions = picks
	return `{}`, nil
}
