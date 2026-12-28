package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A tagging round in the Songs dialog (home-songs-tagging): the songs with no
// tags, a batch at a time. Its saves are the one tag write
// (CommitAssistantLibraryBulkFields with a patch per song). Asking for words
// returns a draft only. A Home whose words declare no tags
// field (none declared, or its package turned off) has no round.

// The ask redraws the same sitting, including first=new, on the server.
func tagRoundQuery(w http.ResponseWriter, r *http.Request) (start time.Time, first string, ok bool) {
	values := r.URL.Query()
	for name, list := range values {
		if (name != "time_zone" && name != "sitting" && name != "first") || len(list) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid tagging round request")
			return start, "", false
		}
	}
	// first=new: a round opened from the lead's line about new songs with no
	// tags puts those songs first (lead-brings-up-tags).
	first = values.Get("first")
	if values.Has("first") && first != "new" && first != "listed" {
		_ = orihttp.RespondBadRequest(w, "Invalid tagging round request")
		return start, "", false
	}
	// The browser echoes the server clock verbatim (including sub-millisecond
	// precision). It never compares device clocks or stores a sitting.
	sitting := values.Get("sitting")
	if sitting == "new" && r.Method == http.MethodGet {
		start = time.Now().UTC()
	} else if values.Has("sitting") {
		var err error
		start, err = time.Parse(time.RFC3339Nano, sitting)
		if err != nil || start.IsZero() || start.After(time.Now()) {
			_ = orihttp.RespondBadRequest(w, "Invalid tagging round sitting")
			return start, "", false
		}
	}
	return start, first, true
}

// LibraryTagField resolves the current enabled package's field for an ask.
func (h *Handler) LibraryTagField(home *workspace.Workspace) (projectlibrary.WordsField, bool) {
	return h.projectCardWords(home).TagsField()
}

// GetAssistantLibraryTagRound draws the next batch. It never scans or writes.
func (h *Handler) GetAssistantLibraryTagRound(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	start, first, ok := tagRoundQuery(w, r)
	if !ok {
		return
	}
	sitting := ""
	if !start.IsZero() {
		sitting = start.Format(time.RFC3339Nano)
	}
	tags, declared := h.LibraryTagField(station)
	if !declared {
		_ = orihttp.RespondConflict(w, "This Base has no tags to add")
		return
	}
	read := h.assistantLibraryStore().TagRoundByKind
	switch first {
	case "new":
		read = h.assistantLibraryStore().TagRoundNewFirst
	case "listed":
		read = h.assistantLibraryStore().ListedTagRound
	}
	round, err := read(scope, tags.ID, tags.TagKinds, r.URL.Query().Get("time_zone"), start)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	if round.Batch != nil && round.Batch.Rows == nil {
		round.Batch.Rows = []projectlibrary.TagRoundRow{}
	}
	readOnly := !h.assistantLibraryProviderEvidence(scope, station)
	lead := ""
	if !readOnly && h.libraryTagAsker != nil {
		lead = projectlibrary.BoundManagerName(station)
	}
	consent := station.GetAssistantProgramState().GetSongDetailsConsent()
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.TagRound
		ReadOnly bool   `json:"read_only"`
		Sitting  string `json:"sitting,omitempty"`
		Lead     string `json:"lead,omitempty"`
		Details  bool   `json:"details,omitempty"`
		Names    bool   `json:"names,omitempty"`
	}{round, readOnly, sitting, lead, consent.Active(), consent.CoversNames()})
}

func (h *Handler) SetLibraryTagAsker(ask func(context.Context, projectlibrary.Scope, projectlibrary.TagAsk) (projectlibrary.TagAnswer, error)) {
	h.libraryTagAsker = ask
}

// AskAssistantLibraryTags handles the owner's POST only. No other route
// launches this turn, and its result has no confirm or write endpoint.
func (h *Handler) AskAssistantLibraryTags(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	start, first, ok := tagRoundQuery(w, r)
	if !ok {
		return
	}
	var ask projectlibrary.TagAsk
	if !decodeLibraryAction(w, r, &ask) {
		return
	}
	ask.Sitting, ask.NewFirst, ask.Listed, ask.TimeZone = start, first == "new", first == "listed", r.URL.Query().Get("time_zone")
	refuse := func(reason, message string) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": message, "reason": reason})
	}
	if _, declared := h.LibraryTagField(home); !declared || !h.assistantLibraryProviderEvidence(scope, home) || h.libraryTagAsker == nil {
		refuse("unavailable", "This Base can’t be changed right now. Nothing was suggested.")
		return
	}
	answer, err := h.libraryTagAsker(r.Context(), scope, ask)
	switch {
	case err == nil:
		_ = orihttp.RespondSuccess(w, answer)
	case errors.Is(err, projectlibrary.ErrNoManager):
		refuse("no_manager", "This Base has no manager yet. Hire one on Team and settings, then ask again.")
	case errors.Is(err, projectlibrary.ErrNoManagerModel):
		refuse("no_model", "Your manager has no model it can use. Choose one for it on Team and settings, then ask again.")
	case errors.Is(err, projectlibrary.ErrReadBusy):
		refuse("busy", "Your manager is already reading. Try again when it is done.")
	case errors.Is(err, projectlibrary.ErrConflict):
		refuse("changed", "This batch changed. Reopen the round to ask again.")
	default:
		refuse("unavailable", "Your manager could not be asked just now. Nothing was suggested.")
	}
}

type libraryTagListRequest struct {
	projectlibrary.TagListEdit
	IdempotencyKey string `json:"idempotency_key"`
}

// maxTagListActionBytes bounds an Edit list change. A put_back names every
// song its removal took the word off, up to every song a library holds (5,000,
// each at most ~450 bytes as sent), so it is larger than other library actions.
const maxTagListActionBytes = 3 << 20

// EditAssistantLibraryTagList is one Edit list change to the Base's list of tag
// words by kind (tags-by-kind 3.0): add a word to a kind, remove one, move one,
// or restore a removed one. Add, move and restore change the list only. Remove
// of a word songs hold is refused as in_use (the question) until the owner's
// yes carries if_count; then it takes the word off every song and off the list
// in one write, and put_back (its Undo) puts it back (remove-used-tag). A page
// that read an older list is refused with reason tag_list_changed; nothing is
// merged. Only the owner reaches it.
func (h *Handler) EditAssistantLibraryTagList(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryTagListRequest
	if !decodeStrictActionUpTo(w, r, &request, "Invalid library request", maxTagListActionBytes) {
		return
	}
	if request.IdempotencyKey == "" || len(request.IdempotencyKey) > 160 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	tags, declared := h.projectCardWords(station).TagsField()
	if !declared || tags.TagKinds == nil {
		_ = orihttp.RespondBadRequest(w, "This Base has no list of words by kind")
		return
	}
	result, err := h.assistantLibraryStore().EditTagList(scope, tags.ID, tags.TagKinds, request.TagListEdit,
		request.IdempotencyKey, scope.OwnerUserID)
	switch {
	case errors.Is(err, projectlibrary.ErrTagListChanged):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "Your list changed somewhere else; refresh to see it", "reason": "tag_list_changed",
		})
		return
	case err != nil:
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, result)
}

type libraryTagRoundAgainRequest struct {
	IdempotencyKey string `json:"idempotency_key"`
}

// AgainAssistantLibraryTagRound takes back the passes of the songs that still
// have no tags, so the round goes through them again (the owner's press on the
// round's last screen).
func (h *Handler) AgainAssistantLibraryTagRound(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryTagRoundAgainRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if request.IdempotencyKey == "" || len(request.IdempotencyKey) > 160 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	tags, declared := h.projectCardWords(station).TagsField()
	if !declared {
		_ = orihttp.RespondBadRequest(w, "This Base has no such field to set")
		return
	}
	cleared, replay, err := h.assistantLibraryStore().AgainTagRound(scope, tags.ID, request.IdempotencyKey,
		scope.OwnerUserID)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"cleared": cleared, "replay": replay})
}
