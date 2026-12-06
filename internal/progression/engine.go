package progression

import (
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/types"
	ws "github.com/johnjallday/ori-agent/internal/workspace"
)

var (
	// ErrQuestNotFound is returned by Skip for an unknown quest ID.
	ErrQuestNotFound = errors.New("progression: quest not found")
	// ErrQuestNotOptional is returned by Skip when the quest is not marked
	// Optional — only optional quests may be skipped.
	ErrQuestNotOptional = errors.New("progression: quest is not optional")
)

// Engine tracks quest completion for a single install. It owns the in-memory
// progression state (the single writer) and persists every change through the
// StateStore. All methods are safe for concurrent use — HandleEvent is called
// from event-bus goroutines.
type Engine struct {
	mu         sync.Mutex
	store      StateStore
	quests     []Quest
	tierNames  map[int]string
	totalTiers int
	state      types.ProgressionState

	// missionContext supplies the per-user state featured missions resolve
	// from. Nil means every mission keeps its static copy. See
	// WithMissionContext.
	missionContext func() MissionContext

	// rewards reports what a quest pays, for display only. Nil means no quest
	// advertises a reward. See WithRewards.
	rewards func(questID string) (int64, bool)
	// onComplete is called (outside the lock) when a quest completes live
	// (not during backfill). Optional — used for logging/notifications.
	onComplete func(Quest)
	// onWeeklyEarned is called (outside the lock) when an act leaves a weekly
	// quest at its target for the week. See RecordWeeklyAct.
	onWeeklyEarned func(Quest, Week)

	now func() time.Time
}

// New creates an engine backed by store, loading any persisted completions.
func New(store StateStore, opts ...Option) *Engine {
	builtin := BuiltinGraph()
	e := &Engine{
		store:      store,
		quests:     builtin.Quests,
		tierNames:  builtin.TierNames,
		totalTiers: builtin.TotalTiers,
		now:        time.Now,
	}
	if store != nil {
		e.state = store.GetProgression()
	}
	if e.state.CompletedQuests == nil {
		e.state.CompletedQuests = map[string]time.Time{}
	}
	if e.state.SkippedQuests == nil {
		e.state.SkippedQuests = map[string]time.Time{}
	}
	for _, opt := range opts {
		opt(e)
	}
	return e
}

// Option configures an Engine.
type Option func(*Engine)

// WithOnComplete registers a callback fired when a quest completes live.
func WithOnComplete(fn func(Quest)) Option {
	return func(e *Engine) { e.onComplete = fn }
}

// WithOnWeeklyEarned registers the callback that pays a weekly quest earned in
// a week. It may run more than once for the same quest and week (see
// RecordWeeklyAct and SettleWeekly), so it must pay at most once per pair.
func WithOnWeeklyEarned(fn func(Quest, Week)) Option {
	return func(e *Engine) { e.onWeeklyEarned = fn }
}

// WithClock replaces the engine's clock. The week a weekly quest counts in is
// read from it, in its time zone. Nil keeps time.Now. Startup and tests only.
func WithClock(now func() time.Time) Option {
	return func(e *Engine) {
		if now != nil {
			e.now = now
		}
	}
}

// WithRewards registers what each quest pays, so the quest log can show it.
//
// Injected rather than declared on Quest because the amounts belong to whoever
// pays them — the City Economy keeps every price in internal/economy/tuning.go
// — and this package should not gain a dependency on a currency to render a
// checklist. Unset means no quest advertises a reward, which is exactly how
// this behaved before rewards existed.
func WithRewards(fn func(questID string) (int64, bool)) Option {
	return func(e *Engine) { e.rewards = fn }
}

// WithQuests replaces the default quests with a freshly copied list, keeping
// the built-in tier names. It is intended for startup-time configuration only.
func WithQuests(quests []Quest) Option {
	return WithGraph(Graph{Quests: quests, TierNames: builtinTierNames(), TotalTiers: TotalTiers})
}

// WithGraph replaces the default graph, its tier names, and its tier count
// with a freshly copied cohort graph. It is intended for startup-time
// configuration only.
func WithGraph(g Graph) Option {
	return func(e *Engine) {
		e.quests = append([]Quest(nil), g.Quests...)
		e.tierNames = make(map[int]string, len(g.TierNames))
		for tier, name := range g.TierNames {
			e.tierNames[tier] = name
		}
		e.totalTiers = g.TotalTiers
		if e.totalTiers <= 0 {
			e.totalTiers = TotalTiers
		}
	}
}

// WithMissionContext registers the provider featured missions resolve their
// card from.
//
// Status calls it once per call, BEFORE taking the engine lock, because it
// reads other services. It runs on the widget's poll, so it must be cheap and
// must not touch the network. It must not call back into this engine's
// Status, which would call the provider again without end.
func WithMissionContext(fn func() MissionContext) Option {
	return func(e *Engine) { e.missionContext = fn }
}

// questByID returns the quest with the given ID, or false.
func (e *Engine) questByID(id string) (Quest, bool) {
	for _, q := range e.quests {
		if q.ID == id {
			return q, true
		}
	}
	return Quest{}, false
}

// HandleEvent runs live detection for a single event across ALL quests,
// regardless of the current tier — a user who jumps ahead gets credit
// immediately. Fire-and-forget: never returns an error into the caller's path.
func (e *Engine) HandleEvent(ev ws.Event) {
	var completed []Quest

	e.mu.Lock()
	for _, q := range e.quests {
		if q.Match == nil {
			continue
		}
		if _, done := e.state.CompletedQuests[q.ID]; done {
			continue
		}
		if q.Match(ev) {
			e.markLocked(q.ID)
			completed = append(completed, q)
		}
	}
	dirty := len(completed) > 0
	if dirty {
		if err := e.persistLocked(); err != nil {
			// The completions are already reflected in e.state, so they are
			// not lost - the next successful persist (triggered by any
			// engine call) will include them. What must not happen is a live
			// "completed" notification for something that was not actually
			// saved, so withhold it here. persistLocked already logs the
			// failure.
			completed = nil
		}
	}
	e.mu.Unlock()

	for _, q := range completed {
		if e.onComplete != nil {
			e.onComplete(q)
		}
	}
}

// Complete marks a single quest complete by ID (for non-event code paths, e.g.
// renaming the assistant). Returns true if it was newly completed. Safe to
// call repeatedly — completion is idempotent.
func (e *Engine) Complete(questID string) bool {
	q, ok := e.questByID(questID)
	// A weekly quest is never done for ever: its week's acts finish it
	// (RecordWeeklyAct).
	if !ok || q.Weekly != nil {
		return false
	}

	e.mu.Lock()
	if _, done := e.state.CompletedQuests[questID]; done {
		e.mu.Unlock()
		return false
	}
	e.markLocked(questID)
	err := e.persistLocked()
	e.mu.Unlock()

	if err != nil {
		// As in HandleEvent: the completion stays in e.state (durable on the
		// next successful persist) but is not yet saved, so report failure
		// and withhold the callback rather than claim a success that did not
		// happen. persistLocked already logs the failure.
		return false
	}

	if e.onComplete != nil {
		e.onComplete(q)
	}
	return true
}

// Skip marks an optional quest as explicitly skipped. It is idempotent:
// skipping an already-skipped quest is a no-op success, and skipping an
// already-completed quest is a no-op success too (a real completion is never
// downgraded). Returns ErrQuestNotFound for an unknown ID and
// ErrQuestNotOptional when the quest does not allow skipping.
func (e *Engine) Skip(questID string) error {
	q, ok := e.questByID(questID)
	if !ok {
		return ErrQuestNotFound
	}
	if !q.Optional {
		return ErrQuestNotOptional
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if _, done := e.state.CompletedQuests[questID]; done {
		return nil
	}
	if _, skipped := e.state.SkippedQuests[questID]; skipped {
		return nil
	}
	if e.state.SkippedQuests == nil {
		e.state.SkippedQuests = map[string]time.Time{}
	}
	e.state.SkippedQuests[questID] = e.now()
	return e.persistLocked()
}

// Backfill runs the one-time startup scan: any quest already satisfied by
// existing state is marked complete SILENTLY (no onComplete). This grandfathers
// established installs so they never see beginner quests or toasts. It is a
// no-op if the backfill has already run.
func (e *Engine) Backfill(scanner Scanner) error {
	if scanner == nil {
		return nil
	}

	e.mu.Lock()
	if !e.state.BackfilledAt.IsZero() {
		e.mu.Unlock()
		return nil
	}
	e.mu.Unlock()

	snap := scanner.Scan()

	e.mu.Lock()
	defer e.mu.Unlock()
	// Re-check under lock in case a concurrent call won the race.
	if !e.state.BackfilledAt.IsZero() {
		return nil
	}
	for _, q := range e.quests {
		if q.Satisfied == nil {
			continue
		}
		if _, done := e.state.CompletedQuests[q.ID]; done {
			continue
		}
		if q.Satisfied(snap) {
			e.markLocked(q.ID)
		}
	}
	e.state.BackfilledAt = e.now()
	return e.persistLocked()
}

// ReconcileOnce grandfathers quests added to the graph after this install's
// one-time Backfill already ran. Under key, it runs at most once per install:
//
//   - Backfill has not run yet (a fresh install): the key is only recorded,
//     because the Backfill about to run evaluates every quest anyway.
//   - Backfill already ran: a fresh snapshot is taken and each named quest
//     whose Satisfied holds is marked complete.
//
// Like Backfill it is SILENT: no onComplete, so no reward is paid for work done
// before the quest existed. It returns how many quests it marked. Call it
// before Backfill at startup.
func (e *Engine) ReconcileOnce(key string, scanner Scanner, questIDs ...string) (int, error) {
	if scanner == nil || key == "" {
		return 0, nil
	}

	e.mu.Lock()
	if _, done := e.state.Reconciled[key]; done {
		e.mu.Unlock()
		return 0, nil
	}
	if e.state.BackfilledAt.IsZero() {
		defer e.mu.Unlock()
		e.recordReconciledLocked(key)
		return 0, e.persistLocked()
	}
	e.mu.Unlock()

	snap := scanner.Scan()

	e.mu.Lock()
	defer e.mu.Unlock()
	if _, done := e.state.Reconciled[key]; done {
		return 0, nil
	}
	marked := 0
	for _, id := range questIDs {
		q, ok := e.questByID(id)
		if !ok || q.Satisfied == nil {
			continue
		}
		if _, done := e.state.CompletedQuests[id]; done {
			continue
		}
		if q.Satisfied(snap) {
			e.markLocked(id)
			marked++
		}
	}
	e.recordReconciledLocked(key)
	return marked, e.persistLocked()
}

// recordReconciledLocked notes that a reconcile pass ran. Caller holds the lock.
func (e *Engine) recordReconciledLocked(key string) {
	if e.state.Reconciled == nil {
		e.state.Reconciled = map[string]time.Time{}
	}
	e.state.Reconciled[key] = e.now()
}

// SetDismissed persists whether the user has hidden the quest-log widget.
func (e *Engine) SetDismissed(dismissed bool) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.state.Dismissed = dismissed
	return e.persistLocked()
}

// Reset clears all progression state. It marks the backfill as already
// consumed (BackfilledAt = now) so an explicit reset is a blank slate that
// survives restarts — existing workspaces/agents will not silently re-complete
// quests via the startup backfill. Live events still complete quests going
// forward. Reconcile passes that already ran stay recorded for the same
// reason: a reset must not be undone by a grandfathering pass on restart.
//
// This week's acts stay too. The Craft a weekly quest paid this week is kept,
// and paid once per week, so a reset that reopened the row would show a reward
// that finishing it again could never pay.
//
// So does every milestone reached, for the same reason and because a milestone
// never resets (quests-milestones FR40): it is paid once for ever.
func (e *Engine) Reset() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	previous := e.state
	reconciled := make(map[string]time.Time, len(previous.Reconciled))
	for key, at := range previous.Reconciled {
		reconciled[key] = at
	}
	var weeklyActs map[string]time.Time
	if len(previous.WeeklyActs) > 0 {
		weeklyActs = make(map[string]time.Time, len(previous.WeeklyActs))
		for key, at := range previous.WeeklyActs {
			weeklyActs[key] = at
		}
	}
	completed := map[string]time.Time{}
	for id, at := range previous.CompletedQuests {
		if e.isMilestone(id) {
			completed[id] = at
		}
	}
	e.state = types.ProgressionState{
		CompletedQuests: completed,
		SkippedQuests:   map[string]time.Time{},
		BackfilledAt:    e.now(),
		Reconciled:      reconciled,
		WeeklyActs:      weeklyActs,
	}
	if err := e.persistLocked(); err != nil {
		e.state = previous
		return err
	}
	return nil
}

// Status returns the full quest graph with derived per-quest status and the
// current tier for the API/UI.
func (e *Engine) Status() Status {
	var mission MissionContext
	if e.missionContext != nil {
		mission = e.missionContext()
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.statusLocked(mission)
}

// HasCompleted reports whether a quest ID is recorded as completed, including
// an ID the current graph no longer contains (a retired quest's completion is
// still evidence for the quest that replaced it).
func (e *Engine) HasCompleted(questID string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	_, done := e.state.CompletedQuests[questID]
	return done
}

// MissionUnresolved reports whether a visible featured mission still needs a
// real completion or skip. It never consults the presentation Status (whose
// mission context may read other services), so it is safe as a service seam.
func (e *Engine) MissionUnresolved(id string) bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	q, ok := e.questByID(id)
	return ok && q.Featured && !q.Retired && !e.resolvedLocked(id)
}

// --- lock-held helpers ---

// markLocked records a completion. If the quest was previously skipped, the
// skip is replaced by the real completion (FR: a later observed action always
// wins). Caller must hold the lock.
func (e *Engine) markLocked(questID string) {
	if e.state.CompletedQuests == nil {
		e.state.CompletedQuests = map[string]time.Time{}
	}
	e.state.CompletedQuests[questID] = e.now()
	delete(e.state.SkippedQuests, questID)
}

// persistLocked writes state through the store. Caller must hold the lock.
func (e *Engine) persistLocked() error {
	e.state.UpdatedAt = e.now()
	if e.store == nil {
		return nil
	}
	if err := e.store.SetProgression(e.state); err != nil {
		logger.Error("progression: failed to persist state", logger.Fields{"error": err})
		return err
	}
	return nil
}

// resolvedLocked reports whether a quest is resolved: either completed (its
// action was actually observed) or, for an optional quest, explicitly
// skipped. Caller must hold the lock.
func (e *Engine) resolvedLocked(questID string) bool {
	if _, done := e.state.CompletedQuests[questID]; done {
		return true
	}
	_, skipped := e.state.SkippedQuests[questID]
	return skipped
}

// waivedLocked reports whether an unresolved quest waits on a gate the user
// skipped. It stays locked (it cannot be started), but it cannot hold its tier
// either: deferring the gate must not strand the missions after it. Resuming
// the gate completes it and opens the quest. Caller must hold the lock.
func (e *Engine) waivedLocked(q Quest) bool {
	if q.LockedUntil == "" || e.resolvedLocked(q.ID) {
		return false
	}
	// Only a mission the user can see and defer waives its dependents. The
	// retired HQ quest is not one: Not now on the HQ card keeps the folder
	// mission locked, with its fix, in the Starter tier.
	gate, ok := e.questByID(q.LockedUntil)
	if !ok || gate.Retired {
		return false
	}
	_, gateSkipped := e.state.SkippedQuests[q.LockedUntil]
	_, gateDone := e.state.CompletedQuests[q.LockedUntil]
	return gateSkipped && !gateDone
}

// shownLocked reports whether a quest belongs in the status view: it is not
// retired, and it can apply to this person (FR5). A quest that cannot apply is
// neither shown nor counted, unless it was already done: a completion is never
// hidden. Caller must hold the lock.
func (e *Engine) shownLocked(q Quest, mission MissionContext) bool {
	if q.Retired {
		return false
	}
	if q.Applies == nil || q.Applies(mission) {
		return true
	}
	_, done := e.state.CompletedQuests[q.ID]
	return done
}

// currentTierLocked returns the lowest tier that is not fully resolved
// (completed or, for optional quests, skipped), or the graph's tier count when
// everything is done. A skipped optional quest never keeps a later tier
// locked, and neither does a quest waiting on one or one that cannot apply.
// Caller must hold the lock.
func (e *Engine) currentTierLocked(mission MissionContext) int {
	lastVisibleTier := 0
	for tier := 1; tier <= e.totalTiers; tier++ {
		for _, q := range e.quests {
			if q.Weekly != nil || q.Milestone != nil || q.Tier != tier || !e.shownLocked(q, mission) {
				continue
			}
			lastVisibleTier = tier
			if !e.resolvedLocked(q.ID) && !e.waivedLocked(q) {
				return tier
			}
		}
	}
	return lastVisibleTier
}

// statusLocked builds the API view, resolving featured missions from mission.
// Caller must hold the lock.
func (e *Engine) statusLocked(mission MissionContext) Status {
	current := e.currentTierLocked(mission)

	byTier := map[int]*TierView{}
	order := []int{}
	completedCount := 0
	resolvedCount := 0
	shown := []QuestView{}
	missions := []QuestView{}
	weekly := []QuestView{}
	milestones := []QuestView{}
	week := WeekOf(e.now())

	for _, q := range e.quests {
		if q.Weekly != nil {
			// A weekly quest is its own section, outside the tiers, the firsts'
			// counts and "Next up" (FR31, FR34).
			if e.weeklyShownLocked(q, mission, week) {
				weekly = append(weekly, e.weeklyViewLocked(q, mission, week))
			}
			continue
		}
		if q.Milestone != nil {
			// So is a milestone (quests-milestones FR41): reached or not, it
			// never holds a tier, counts as a first or is "Next up".
			if e.shownLocked(q, mission) {
				milestones = append(milestones, e.milestoneViewLocked(q, mission))
			}
			continue
		}
		if !e.shownLocked(q, mission) {
			continue
		}
		completedAt, done := e.state.CompletedQuests[q.ID]
		skippedAt, skipped := e.state.SkippedQuests[q.ID]
		resolved := done || skipped
		waived := e.waivedLocked(q)

		status := StatusLocked
		switch {
		case done:
			status = StatusCompleted
			completedCount++
			resolvedCount++
		case skipped:
			status = StatusSkipped
			resolvedCount++
		case q.Tier <= current:
			status = StatusAvailable
		}
		if waived {
			resolvedCount++
		}

		section := q.Section
		if section == "" && q.Featured {
			section = SectionFirsts
		}
		qv := QuestView{
			ID: q.ID, Tier: q.Tier, Title: q.Title, Why: q.Why, Status: status,
			ActionURL: q.ActionURL, ActionLabel: q.ActionLabel, Optional: q.Optional,
			Featured: q.Featured, Order: q.Order, Section: section,
		}
		// A quest put off is still an open quest (FR6): it keeps its lock, and
		// its advice, like any other quest not yet done.
		if !done {
			qv.Locked, qv.LockedReason = e.lockLocked(q)
			// A mission in a tier that is not current yet waits for the tier
			// before it: "Starter first". A quest's own gate says it better.
			if !qv.Locked && status == StatusLocked && q.Featured {
				qv.Locked, qv.LockedReason = true, e.tierNames[current]+" first"
			}
			if qv.Locked && q.LockedAction != nil {
				qv.LockedAction = &LockedActionView{Kind: q.LockedAction.Kind, Label: q.LockedAction.Label}
			}
		}
		if q.Resolve != nil {
			// A locked mission cannot be acted on yet, so advice about acting
			// on it (the hint, "in progress") waits with it.
			applyPresentation(&qv, q.Resolve(mission), done || qv.Locked)
		}
		if e.rewards != nil {
			if amount, ok := e.rewards(q.ID); ok {
				qv.RewardCraft = amount
			}
		}
		if done {
			at := completedAt
			qv.CompletedAt = &at
		}
		if skipped {
			at := skippedAt
			qv.SkippedAt = &at
		}

		if q.Featured {
			missions = append(missions, qv)
		}

		tv, ok := byTier[q.Tier]
		if !ok {
			tv = &TierView{Tier: q.Tier, Name: e.tierNames[q.Tier], Complete: true}
			byTier[q.Tier] = tv
			order = append(order, q.Tier)
		}
		if !resolved && !waived {
			tv.Complete = false
		}
		tv.Quests = append(tv.Quests, qv)
		shown = append(shown, qv)
	}

	tiers := make([]TierView, 0, len(order))
	for _, t := range order {
		tiers = append(tiers, *byTier[t])
	}

	// Stable, so two missions that share an Order keep their graph order.
	sort.SliceStable(missions, func(i, j int) bool { return missions[i].Order < missions[j].Order })

	// "Next up" follows the list the person sees: the missions in their order,
	// or every shown quest in graph order for a graph without missions.
	candidates := shown
	if len(missions) > 0 {
		candidates = missions
	}
	next := nextQuest(candidates)

	// The weekly rows follow the firsts, in their own order.
	sort.SliceStable(weekly, func(i, j int) bool { return weekly[i].Order < weekly[j].Order })
	var weekView *WeekView
	if len(weekly) > 0 {
		weekView = &WeekView{Key: week.Key, ResetsAt: week.End, Total: len(weekly)}
		for _, qv := range weekly {
			if qv.Status == StatusCompleted {
				weekView.Earned++
			}
		}
		missions = append(missions, weekly...)
	}
	// The milestones follow, in their own order.
	sort.SliceStable(milestones, func(i, j int) bool { return milestones[i].Order < milestones[j].Order })
	missions = append(missions, milestones...)

	total := len(shown)
	return Status{
		Tiers:          tiers,
		CurrentTier:    current,
		TotalTiers:     len(tiers),
		CompletedCount: completedCount,
		ResolvedCount:  resolvedCount,
		TotalCount:     total,
		// Done means done: a quest put off is still open (FR6, FR14).
		AllComplete: total > 0 && completedCount == total,
		Dismissed:   e.state.Dismissed,
		NextQuest:   next,
		Missions:    missions,
		Week:        weekView,
	}
}

// nextQuest picks the quest the "Next up" card offers from views, in their
// order (FR16): the first open one that can be started. One the person put off
// comes back only when no other can be started (FR6). When nothing can be
// started, it is the first locked one whose lock has a fix, so the fix is what
// the card offers. Nil when none of those exists.
func nextQuest(views []QuestView) *QuestView {
	pick := func(ok func(QuestView) bool) *QuestView {
		for i := range views {
			if ok(views[i]) {
				v := views[i]
				return &v
			}
		}
		return nil
	}
	if v := pick(func(q QuestView) bool { return q.Status == StatusAvailable && !q.Locked }); v != nil {
		return v
	}
	if v := pick(func(q QuestView) bool { return q.Status == StatusSkipped && !q.Locked }); v != nil {
		return v
	}
	return pick(func(q QuestView) bool {
		return q.Status != StatusCompleted && q.Locked && q.LockedAction != nil
	})
}

// lockLocked reports whether q waits on its LockedUntil quest and, if so, the
// reason to show: that quest's title followed by "first". A LockedUntil that
// names no quest in this graph never locks, so a typo cannot hide a mission
// forever. Caller must hold the lock.
func (e *Engine) lockLocked(q Quest) (bool, string) {
	if q.LockedUntil == "" {
		return false, ""
	}
	gate, ok := e.questByID(q.LockedUntil)
	if !ok {
		return false, ""
	}
	if _, done := e.state.CompletedQuests[gate.ID]; done {
		return false, ""
	}
	if reason := strings.TrimSpace(q.LockedReason); reason != "" {
		return true, reason
	}
	return true, gate.Title + " first"
}

// applyPresentation overlays a mission's resolved copy onto its view. Empty
// strings keep the static value. InProgress and Hint apply only while the quest
// is open, meaning neither resolved nor locked: a completed or skipped mission
// is never "in progress", advice about finishing it no longer applies, and a
// mission waiting on another has nothing to act on yet.
func applyPresentation(qv *QuestView, p MissionPresentation, closed bool) {
	if p.Title != "" {
		qv.Title = p.Title
	}
	if p.Why != "" {
		qv.Why = p.Why
	}
	if hint := strings.TrimSpace(p.Hint); hint != "" && !closed {
		qv.Why = strings.TrimSpace(qv.Why + " " + hint)
	}
	if p.ActionURL != "" {
		qv.ActionURL = p.ActionURL
	}
	if p.ActionLabel != "" {
		qv.ActionLabel = p.ActionLabel
	}
	qv.InProgress = p.InProgress && !closed
}
