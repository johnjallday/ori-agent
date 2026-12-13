package sessionhttp

import (
	"errors"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// A tagging round in the Songs dialog (home-songs-tagging): the songs with no
// tags, a batch at a time. Its saves are the one tag write
// (CommitAssistantLibraryBulkFields with a patch per song); these two routes
// read the round and take its passes back. A Home whose words declare no tags
// field (none declared, or its package turned off) has no round.

// GetAssistantLibraryTagRound answers the round as it stands now: how many
// songs are left and passed, the next batch, the tags in use, and whether the
// Home can be changed now. It never scans or writes.
func (h *Handler) GetAssistantLibraryTagRound(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	values := r.URL.Query()
	for name, list := range values {
		if (name != "time_zone" && name != "sitting" && name != "first") || len(list) != 1 {
			_ = orihttp.RespondBadRequest(w, "Invalid tagging round request")
			return
		}
	}
	// first=new: a round opened from the lead's line about new songs with no
	// tags puts those songs first (lead-brings-up-tags).
	newFirst := values.Has("first")
	if newFirst && values.Get("first") != "new" {
		_ = orihttp.RespondBadRequest(w, "Invalid tagging round request")
		return
	}
	// The browser echoes the server clock verbatim (including sub-millisecond
	// precision). It never compares device clocks or stores a sitting.
	var start time.Time
	sitting := values.Get("sitting")
	if sitting == "new" {
		start = time.Now().UTC()
		sitting = start.Format(time.RFC3339Nano)
	} else if values.Has("sitting") {
		var err error
		start, err = time.Parse(time.RFC3339Nano, sitting)
		if err != nil || start.IsZero() || start.After(time.Now()) {
			_ = orihttp.RespondBadRequest(w, "Invalid tagging round sitting")
			return
		}
	}
	tags, declared := h.projectCardWords(station).TagsField()
	if !declared {
		_ = orihttp.RespondConflict(w, "This Base has no tags to add")
		return
	}
	read := h.assistantLibraryStore().TagRoundByKind
	if newFirst {
		read = h.assistantLibraryStore().TagRoundNewFirst
	}
	round, err := read(scope, tags.ID, tags.TagKinds, values.Get("time_zone"), start)
	if err != nil {
		respondLibraryReadError(w, err)
		return
	}
	if round.Batch != nil && round.Batch.Rows == nil {
		round.Batch.Rows = []projectlibrary.TagRoundRow{}
	}
	_ = orihttp.RespondSuccess(w, struct {
		projectlibrary.TagRound
		ReadOnly bool   `json:"read_only"`
		Sitting  string `json:"sitting,omitempty"`
	}{round, !h.assistantLibraryProviderEvidence(scope, station), sitting})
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
