package sessionhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The owner's side of a Home's readings (docs/architecture/home-sheet.md): see
// them, confirm a suggestion's ticked rulings, put something back, clear one.
// Every branch is named by an ID the server issued; no path is accepted.

// GetAssistantLibraryReadings handles
// GET /api/workspaces/{workspaceID}/assistant-program/library/readings.
func (h *Handler) GetAssistantLibraryReadings(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		_ = orihttp.RespondBadRequest(w, "Invalid library readings request")
		return
	}
	view, err := h.assistantLibraryStore().Readings(scope)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	// How many of the Home's rules there are, and the Memory revision a save
	// of a review's sentences answers to.
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.ReadingsView
		Rules *readingRulesState `json:"rules,omitempty"`
	}{view, h.readingRulesState(scope.HomeID)})
}

// readingRulesState is the Home's rules as a review shows them: how many are
// approved on this computer, the most it holds, and Memory's revision.
type readingRulesState struct {
	Approved int    `json:"approved"`
	Max      int    `json:"max"`
	Revision string `json:"revision"`
}

// readingMemory is the Memory a review's rules are read from and saved to:
// nil when this server has no workspace folders.
func (h *Handler) readingMemory() *workspace.MemoryStore {
	switch {
	case h.readingRulesFolders != nil:
		return workspace.NewMemoryStore(h.readingRulesFolders)
	case h.workspaceStore != nil:
		return workspace.NewMemoryStore(h.workspaceStore)
	}
	return nil
}

func (h *Handler) readingRulesState(homeID string) *readingRulesState {
	memory := h.readingMemory()
	if memory == nil {
		return nil
	}
	view, err := memory.RuleView(homeID)
	if err != nil {
		return nil
	}
	return &readingRulesState{Approved: view.Approved, Max: workspace.MaxWorkspaceRules, Revision: view.Revision}
}

// readingRulesRequest is the sentences a review's save makes the Home's rules,
// with the Memory revision the page saw.
type readingRulesRequest struct {
	Revision  string   `json:"revision"`
	Sentences []string `json:"sentences"`
}

// readingRulesOutcome is what saving a review's sentences did. Error and
// Reason are set when none was saved: the reading stands, and NotSaved can be
// saved again.
type readingRulesOutcome struct {
	workspace.RuleSentences
	Max      int      `json:"max"`
	NotSaved []string `json:"not_saved,omitempty"`
	Error    string   `json:"error,omitempty"`
	Reason   string   `json:"reason,omitempty"`
}

// saveReadingRules saves a review's sentences as the Home's approved rules,
// through the suggested-rules queue, under the reading's save (confirmKey). It
// runs only after that save stands.
func (h *Handler) saveReadingRules(homeID, confirmKey string, request readingRulesRequest) *readingRulesOutcome {
	out := &readingRulesOutcome{RuleSentences: workspace.RuleSentences{Saved: []string{}}, Max: workspace.MaxWorkspaceRules}
	memory := h.readingMemory()
	if memory == nil {
		out.NotSaved, out.Error, out.Reason = request.Sentences, "The Home's rules are not available here.", "unavailable"
		return out
	}
	saved, err := memory.AcceptRuleSentences(homeID, request.Revision, workspace.ProposalFromReading, confirmKey, request.Sentences)
	out.RuleSentences = saved
	if err == nil {
		for _, refused := range saved.Refused {
			out.NotSaved = append(out.NotSaved, refused.Text)
		}
		return out
	}
	out.NotSaved = request.Sentences
	switch {
	case errors.Is(err, workspace.ErrRulesFull):
		out.Error, out.Reason = fmt.Sprintf("This Home has %d of its %d rules, so these sentences would not fit. None was saved; "+
			"remove rules in Memory, or untick sentences, and save them again.", saved.Approved, workspace.MaxWorkspaceRules), "full"
	case errors.Is(err, workspace.ErrMemoryConflict):
		out.Error, out.Reason = "Memory changed since this page read it, so no sentence was saved. Save them again.", "changed"
	case errors.Is(err, workspace.ErrTooManySentences):
		out.Error, out.Reason = "At most 10 sentences can be saved at once. Untick some and save the rest again.", "too_many"
	default:
		out.Error, out.Reason = "The sentences could not be saved as rules just now. Save them again.", "unavailable"
	}
	return out
}

// SetLibraryReader lets the Home's list ask the bound Manager for a read now.
func (h *Handler) SetLibraryReader(ask func(context.Context, string, string) (projectlibrary.ProposalRun, error)) {
	h.libraryReader = ask
}

// AskAssistantLibraryReading handles POST …/library/reading/ask: the owner
// asks the Home's Manager to read the linked folders now. It answers when the
// read has started; the summary's reading.asked says when it ended. It starts
// no scan and reads the saved listing only.
func (h *Handler) AskAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		Note           string `json:"note"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	refuse := func(reason, message string) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": message, "reason": reason})
	}
	if h.libraryReader == nil {
		refuse("unavailable", "Your manager can't be asked to read here.")
		return
	}
	run, err := h.libraryReader(r.Context(), scope.HomeID, request.Note)
	switch {
	case err == nil:
		_ = orihttp.RespondJSON(w, http.StatusAccepted, map[string]any{"status": run.Status, "started_at": run.StartedAt})
	case errors.Is(err, projectlibrary.ErrConflict):
		_ = orihttp.RespondBadRequest(w, "What you typed is at most 300 characters on one line")
	case errors.Is(err, projectlibrary.ErrNoManager):
		refuse("no_manager", "This Home has no manager yet. Hire one on Team and settings, then ask again.")
	case errors.Is(err, projectlibrary.ErrNoManagerModel):
		refuse("no_model", "Your manager has no model it can use. Choose one for it on Team and settings, then ask again.")
	case errors.Is(err, projectlibrary.ErrNoGuidance):
		refuse("no_guidance", "Your manager's skill from its plugin could not be read, so it can't read your folders.")
	case errors.Is(err, projectlibrary.ErrReadBusy):
		refuse("busy", "Your manager is already reading. The review opens when it is done.")
	case errors.Is(err, projectlibrary.ErrNothingToRead):
		refuse("nothing", "Every folder is covered by a reading already, so there is nothing to read.")
	default:
		refuse("unavailable", "This Home can't be changed right now, so your manager can't read.")
	}
}

// ConfirmAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/confirm. The reading is saved first;
// the sentences, when there are any, become the Home's rules after it.
func (h *Handler) ConfirmAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		SuggestionID   string                      `json:"suggestion_id"`
		RulingIDs      []string                    `json:"ruling_ids"`
		LooseDigest    string                      `json:"loose_digest"`
		Pairs          []projectlibrary.PairChoice `json:"pairs"`
		PairsTicked    bool                        `json:"pairs_ticked"`
		Rules          *readingRulesRequest        `json:"rules"`
		IdempotencyKey string                      `json:"idempotency_key"`
		Confirm        bool                        `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reading")
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	result, replay, err := h.assistantLibraryStore().SaveReview(scope, r.PathValue("rootID"), projectlibrary.ReviewDecision{
		SuggestionID: request.SuggestionID, Ticked: request.RulingIDs, LooseDigest: request.LooseDigest,
		Pairs: request.Pairs, PairsTicked: request.PairsTicked}, request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	response := map[string]any{"applied": result.Applied, "declined": result.Declined,
		"out_of_date": result.OutOfDate, "seen": result.Seen, "unread": result.Unread,
		"loose_out_of_date": result.LooseOutOfDate, "pairs_left": result.PairsLeft, "pairs_kept": result.PairsKept,
		"pairs_out_of_date": result.PairsOutOfDate, "replay": replay, "confirm_key": result.Key}
	// The reading stands whatever happens to the rules. A retried save runs
	// this again; a sentence already a rule is not added twice.
	if request.Rules != nil && len(request.Rules.Sentences) > 0 {
		response["rules"] = h.saveReadingRules(scope.HomeID, result.Key, *request.Rules)
	}
	_ = orihttp.RespondSuccess(w, response)
}

// SaveAssistantLibraryReadingRules handles
// POST …/library/roots/{rootID}/reading/rules: the sentences a saved review
// could not make rules, saved again. It answers only to that save, so there
// are never rules without the reading.
func (h *Handler) SaveAssistantLibraryReadingRules(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		ConfirmKey string   `json:"confirm_key"`
		Revision   string   `json:"revision"`
		Sentences  []string `json:"sentences"`
	}
	if !decodeLibraryAction(w, r, &request) || !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	if request.ConfirmKey == "" || len(request.Sentences) == 0 {
		_ = orihttp.RespondBadRequest(w, "Name the saved review and the sentences to save")
		return
	}
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	if !doc.ConfirmedReview(r.PathValue("rootID"), request.ConfirmKey) {
		_ = orihttp.RespondConflict(w, "That review is no longer the last one saved here; review again")
		return
	}
	_ = orihttp.RespondSuccess(w, h.saveReadingRules(scope.HomeID, request.ConfirmKey,
		readingRulesRequest{Revision: request.Revision, Sentences: request.Sentences}))
}

// PutBackAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/put-back.
func (h *Handler) PutBackAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		ID             string `json:"id"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if !decodeLibraryAction(w, r, &request) || !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	replay, err := h.assistantLibraryStore().PutBack(scope, r.PathValue("rootID"), request.ID, request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"replay": replay})
}

// ClearAssistantLibraryReading handles
// POST …/library/roots/{rootID}/reading/clear.
func (h *Handler) ClearAssistantLibraryReading(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request struct {
		IdempotencyKey string `json:"idempotency_key"`
		Confirm        bool   `json:"confirm"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm clearing the reading")
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	replay, err := h.assistantLibraryStore().ClearReading(scope, r.PathValue("rootID"), request.IdempotencyKey)
	if err != nil {
		respondLibraryReadingError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"replay": replay})
}

func respondLibraryReadingError(w http.ResponseWriter, err error) {
	if errors.Is(err, projectlibrary.ErrReadingFull) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "This linked folder already records as many folders " +
			"left out as it can, so nothing was saved. Keep some of these, or put back folders left out earlier, and save again.",
			"reason": "reading_full"})
		return
	}
	if errors.Is(err, projectlibrary.ErrReadingChanged) {
		err = projectlibrary.ErrConflict // Re-read and review again, as for any moved review.
	}
	respondLibraryActionError(w, err)
}
