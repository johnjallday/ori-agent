package sessionhttp

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

const maxLibraryActionBytes = 32 << 10

// Strictly reject unknown, duplicate and trailing JSON, including duplicate
// keys inside a nested patch. The request never contains filesystem paths.
func decodeLibraryAction(w http.ResponseWriter, r *http.Request, target any) bool {
	return decodeStrictAction(w, r, target, "Invalid library request")
}

// decodeStrictAction is the same strict decode for any owner action on a Home;
// message is the one answer every malformed body gets.
func decodeStrictAction(w http.ResponseWriter, r *http.Request, target any, message string) bool {
	return decodeStrictActionUpTo(w, r, target, message, maxLibraryActionBytes)
}

// decodeStrictActionUpTo is decodeStrictAction for a body of at most limit
// bytes.
func decodeStrictActionUpTo(w http.ResponseWriter, r *http.Request, target any, message string, limit int) bool {
	if r.Body == nil {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, int64(limit)+1))
	if err != nil || len(body) > limit || len(body) == 0 {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	tokens := json.NewDecoder(bytes.NewReader(body))
	if err := uniqueLibraryJSON(tokens); err != nil {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	if _, err := tokens.Token(); !errors.Is(err, io.EOF) {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		_ = orihttp.RespondBadRequest(w, message)
		return false
	}
	return true
}

func uniqueLibraryJSON(decoder *json.Decoder) error {
	return libraryJSONValue(decoder, true)
}

func libraryJSONValue(decoder *json.Decoder, root bool) error {
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	opening, ok := token.(json.Delim)
	if !ok {
		if root {
			return errors.New("expected JSON object")
		}
		return nil
	}
	if root && opening != '{' {
		return errors.New("expected JSON object")
	}
	switch opening {
	case '{':
		seen := map[string]bool{}
		for decoder.More() {
			next, err := decoder.Token()
			if err != nil {
				return err
			}
			name, ok := next.(string)
			if !ok || seen[name] {
				return errors.New("duplicate JSON key")
			}
			seen[name] = true
			if err := libraryJSONValue(decoder, false); err != nil {
				return err
			}
		}
	case '[':
		for decoder.More() {
			if err := libraryJSONValue(decoder, false); err != nil {
				return err
			}
		}
	default:
		return errors.New("invalid JSON delimiter")
	}
	_, err = decoder.Token()
	return err
}

func emptyLibraryAction(w http.ResponseWriter, r *http.Request) bool {
	var request struct{}
	return decodeLibraryAction(w, r, &request)
}

func (h *Handler) libraryEntryExists(w http.ResponseWriter, scope projectlibrary.Scope, entryID string) bool {
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		respondLibraryActionError(w, err)
		return false
	}
	for _, entry := range doc.KeptEntries() {
		if entry.ID == entryID {
			return true
		}
	}
	_ = orihttp.RespondNotFound(w, "Library project not found")
	return false
}

// An ID from another Home is indistinguishable from an absent local ID.
func (h *Handler) libraryRootExists(w http.ResponseWriter, scope projectlibrary.Scope, rootID string) bool {
	doc, err := h.assistantLibraryStore().Read(scope)
	if err != nil {
		respondLibraryActionError(w, err)
		return false
	}
	for _, root := range doc.Roots {
		if root.ID == rootID {
			return true
		}
	}
	_ = orihttp.RespondNotFound(w, "Library root not found")
	return false
}

func respondLibraryActionError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projectlibrary.ErrSplitChanged):
		// A folder or row changed since the review that showed it becoming its
		// songs: nothing was applied, and the browser draws the review again.
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "A folder changed since its review; nothing was changed", "reason": "split_changed",
		})
	case errors.Is(err, projectlibrary.ErrConflict):
		// The Home moved on while a review was open. The reason lets the browser
		// re-read the current revision instead of retrying the stale one.
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
			"error": "Project library changed; review again", "reason": "stale_review",
		})
	case errors.Is(err, projectlibrary.ErrNotInitialized):
		_ = orihttp.RespondConflict(w, "Project library changed; review again")
	case errors.Is(err, projectlibrary.ErrUnavailable):
		// A reason lets the browser say what happened and whether choosing a
		// folder again could help; without one this stays the general message.
		if reason := projectlibrary.ReasonOf(err); reason != "" {
			_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{
				"error": libraryUnavailableMessage(reason), "reason": string(reason),
			})
			return
		}
		_ = orihttp.RespondConflict(w, "Project library or native picker is unavailable")
	case errors.Is(err, projectlibrary.ErrLimit):
		_ = orihttp.RespondBadRequest(w, "Project library limit exceeded")
	default:
		_ = orihttp.RespondInternalError(w, "Project library cannot be updated")
	}
}

// libraryUnavailableMessage names a cause a person can act on. None of these is
// a lost folder selection, and choosing a folder again fixes none of them.
func libraryUnavailableMessage(reason projectlibrary.UnavailableReason) string {
	switch reason {
	case projectlibrary.ReasonPickerUnavailable:
		return "The native folder picker is unavailable here"
	case projectlibrary.ReasonHomeUnavailable:
		return "That Base could not be found"
	case projectlibrary.ReasonProviderUnavailable:
		return "This Base's package is unavailable, so its library is read-only"
	default:
		return "Project library or native picker is unavailable"
	}
}

type libraryCommitRequest struct {
	ReviewToken    string `json:"review_token"`
	IdempotencyKey string `json:"idempotency_key"`
	Confirm        bool   `json:"confirm"`
}

func (h *Handler) ReviewAssistantLibraryInitialize(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok || !emptyLibraryAction(w, r) {
		return
	}
	review, err := h.assistantLibraryStore().ReviewInitialize(scope)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryInitialize(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reviewed library initialization")
		return
	}
	doc, replay, err := h.assistantLibraryStore().CommitInitialize(scope, request.ReviewToken, request.IdempotencyKey)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"revision": doc.Revision, "linked_count": len(doc.Entries), "replay": replay})
}

func (h *Handler) PickAssistantLibraryRoot(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok || !emptyLibraryAction(w, r) {
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	token, err := h.assistantLibraryRoots.Pick(r.Context(), scope)
	if errors.Is(err, projectlibrary.ErrPickCanceled) {
		// Dismissing the chooser is an answer, not a failure: nothing changed.
		_ = orihttp.RespondSuccess(w, map[string]any{"cancelled": true})
		return
	}
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]string{"selection_token": token})
}

type libraryOfferPickRequest struct {
	OfferID string `json:"offer_id"`
}

func (h *Handler) PickAssistantLibraryOfferRoot(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryOfferPickRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if h.assistantLibraryRoots == nil || h.assistantLibraryOfferResolver == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	token, err := h.assistantLibraryRoots.PickFromPortfolio(r.Context(), scope, request.OfferID,
		h.assistantLibraryOfferResolver)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	answer := map[string]string{"selection_token": token}
	// A folder this Home already approved needs its scan review, not a second
	// root review whose commit would be refused as a duplicate.
	if rootID, ok := h.assistantLibraryRoots.ApprovedRootFor(scope, token); ok {
		answer["existing_root_id"] = rootID
	}
	_ = orihttp.RespondSuccess(w, answer)
}

type libraryRootReviewRequest struct {
	SelectionToken string `json:"selection_token"`
	IfRevision     int64  `json:"if_revision"`
}

func (h *Handler) ReviewAssistantLibraryRoot(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryRootReviewRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	review, err := h.assistantLibraryRoots.Review(scope, request.SelectionToken, request.IfRevision)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryRoot(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reviewed root")
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	root, replay, err := h.assistantLibraryRoots.Commit(scope, request.ReviewToken, request.IdempotencyKey)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"root_id": root.ID, "revision": root.Revision, "replay": replay})
}

type libraryScanReviewRequest struct {
	Check             *projectlibrary.TreeCheck `json:"check,omitempty"`
	IncludeSubfolders bool                      `json:"include_subfolders,omitempty"`
	IfRevision        int64                     `json:"if_revision"`
	ScopeID           string                    `json:"scope_id,omitempty"`
}

type libraryScanCommitRequest struct {
	IncludeSubfolders bool `json:"include_subfolders,omitempty"`
	libraryCommitRequest
	ScopeID string `json:"scope_id,omitempty"`
	// ApplySplits says the owner confirmed the rows the review showed becoming
	// their songs (side-by-side-songs 17).
	ApplySplits bool `json:"apply_splits,omitempty"`
}

func (h *Handler) ReviewAssistantLibraryScan(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryScanReviewRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	rootID := r.PathValue("rootID")
	if !h.libraryRootExists(w, scope, rootID) {
		return
	}
	if request.Check != nil {
		if !request.IncludeSubfolders || request.ScopeID != "" || scope.ProviderID != musicProviderID || scope.ProgramID != musicProgramID {
			_ = orihttp.RespondBadRequest(w, "Check a linked music folder and its subfolders")
			return
		}
		same, err := h.assistantLibraryRoots.TreeUnchanged(r.Context(), scope, rootID, request.IfRevision, *request.Check)
		if err != nil {
			respondLibraryActionError(w, err)
			return
		}
		if same {
			_ = orihttp.RespondSuccess(w, map[string]any{"unchanged": true, "root_id": rootID})
			return
		}
	}
	var review projectlibrary.ScanReview
	var err error
	if request.IncludeSubfolders && request.ScopeID != "" {
		_ = orihttp.RespondBadRequest(w, "Choose either the folder tree or one smaller folder")
		return
	} else if request.IncludeSubfolders {
		review, err = h.assistantLibraryRoots.ReviewTreeScan(scope, rootID, request.IfRevision)
	} else if request.ScopeID == "" {
		review, err = h.assistantLibraryRoots.ReviewScan(scope, rootID, request.IfRevision)
	} else {
		review, err = h.assistantLibraryRoots.ReviewScopedScan(scope, rootID, request.ScopeID, request.IfRevision)
	}
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	if len(review.Splits) > 0 {
		// A dropped field the package declares is named as the package names it.
		labels := map[string]string{}
		if home, homeErr := h.workspaceStore.Get(scope.HomeID); homeErr == nil {
			for _, field := range h.projectCardWords(home).Fields {
				labels["extra:"+field.ID] = field.Label
			}
		}
		for i := range review.Splits {
			for j, dropped := range review.Splits[i].Dropped {
				if label := labels[dropped.Field]; label != "" {
					review.Splits[i].Dropped[j].Label = label
				}
			}
		}
	}
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryScan(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryScanCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm this metadata-only scan")
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	rootID := r.PathValue("rootID")
	if !h.libraryRootExists(w, scope, rootID) {
		return
	}
	var scan projectlibrary.Scan
	var replay bool
	var err error
	if request.IncludeSubfolders && request.ScopeID != "" {
		_ = orihttp.RespondBadRequest(w, "Choose either the folder tree or one smaller folder")
		return
	}
	scan, replay, err = h.assistantLibraryRoots.CommitReviewedScan(r.Context(), scope, rootID, request.ScopeID,
		request.IncludeSubfolders, request.ReviewToken, request.IdempotencyKey, request.ApplySplits)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"scan_id": scan.ID, "root_id": scan.RootID,
		"status": scan.Status, "entries_seen": scan.EntriesSeen,
		"skipped_links": scan.SkippedLinks, "skipped_other": scan.SkippedOther,
		"partial_reason": scan.PartialReason, "known_scope_count": len(scan.KnownScopes), "replay": replay})
}

type libraryFieldsReviewRequest struct {
	IfFieldsRevision int64                      `json:"if_fields_revision"`
	Patch            projectlibrary.FieldsPatch `json:"patch"`
}

type libraryFieldsCommitRequest struct {
	libraryCommitRequest
	IfFieldsRevision int64                      `json:"if_fields_revision"`
	Patch            projectlibrary.FieldsPatch `json:"patch"`
}

func (h *Handler) ReviewAssistantLibraryFields(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryFieldsReviewRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	entryID := r.PathValue("entryID")
	if !h.libraryEntryExists(w, scope, entryID) {
		return
	}
	patch, words, err := h.ownerFieldsPatch(scope, station, entryID, request.Patch)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	review, err := h.assistantLibraryStore().ReviewFields(scope, entryID, request.IfFieldsRevision, patch, scope.OwnerUserID)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	review.Before = projectlibrary.ShownFields(review.Before, words)
	review.After = projectlibrary.ShownFields(review.After, words)
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryFields(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryFieldsCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm the reviewed metadata changes")
		return
	}
	entryID := r.PathValue("entryID")
	if !h.libraryEntryExists(w, scope, entryID) {
		return
	}
	patch, words, err := h.ownerFieldsPatch(scope, station, entryID, request.Patch)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	entry, replay, err := h.assistantLibraryStore().CommitFields(scope, entryID,
		request.ReviewToken, request.IdempotencyKey, request.IfFieldsRevision, patch, scope.OwnerUserID)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"entry_id": entry.ID,
		"fields": projectlibrary.ShownFields(entry.Fields, words), "replay": replay})
}

type libraryBulkFieldsRequest struct {
	Entries []projectlibrary.BulkFieldsEntry `json:"entries"`
	Patch   projectlibrary.FieldsPatch       `json:"patch"`
	// ListAdd are words typed at a kind's "+" and used in this write
	// (tags-by-kind R16): recorded under their kind when it saves them.
	ListAdd        []projectlibrary.TagListAdd `json:"list_add,omitempty"`
	IdempotencyKey string                      `json:"idempotency_key"`
}

// CommitAssistantLibraryBulkFields sets stage, status or priority for the
// selected songs in one owner action (library-upkeep FR17). Each song is
// updated or skipped on its own; a patch naming any other field is refused.
func (h *Handler) CommitAssistantLibraryBulkFields(w http.ResponseWriter, r *http.Request) {
	scope, station, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryBulkFieldsRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if len(request.Entries) == 0 || len(request.Entries) > projectlibrary.MaxBulkEntries {
		_ = orihttp.RespondBadRequest(w, "Choose between 1 and 100 songs")
		return
	}
	// A tagging round's press gives each song its own tags or passes it
	// (home-songs-tagging); every other bulk edit shares one patch.
	perSong := projectlibrary.BulkPerSong(request.Entries)
	if !perSong && !projectlibrary.BulkPatchAllowed(request.Patch) {
		_ = orihttp.RespondBadRequest(w, "A bulk edit sets only stage, status, priority or the Base's tags")
		return
	}
	// A tags patch names the Home's own tags field, as its words declare it
	// now: a Home without one, or whose package is turned off, has none to set
	// and no round to pass a song in.
	words := h.projectCardWords(station)
	tags, declared := words.TagsField()
	if (request.Patch.Tags != nil || perSong) && !declared {
		_ = orihttp.RespondBadRequest(w, "This Base has no such field to set")
		return
	}
	if request.Patch.Tags != nil && tags.ID != request.Patch.Tags.ID {
		_ = orihttp.RespondBadRequest(w, "This Base has no such field to set")
		return
	}
	for _, entry := range request.Entries {
		if entry.Tags != nil && entry.Tags.ID != tags.ID {
			_ = orihttp.RespondBadRequest(w, "This Base has no such field to set")
			return
		}
	}
	if request.IdempotencyKey == "" || len(request.IdempotencyKey) > 160 {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	seen := make(map[string]bool, len(request.Entries))
	for _, entry := range request.Entries {
		if entry.EntryID == "" || len(entry.EntryID) > 160 || entry.IfFieldsRevision < 0 || seen[entry.EntryID] {
			_ = orihttp.RespondBadRequest(w, "Invalid library request")
			return
		}
		seen[entry.EntryID] = true
	}
	// A typed word is recorded only under a kind the Base's tags field
	// declares now; a Base without kinds has no "+" to type at.
	if len(request.ListAdd) > 0 && tags.TagKinds == nil {
		_ = orihttp.RespondBadRequest(w, "This Base has no kinds to add a word to")
		return
	}
	result, err := h.assistantLibraryStore().CommitBulkFieldsByKind(scope, request.Entries, request.Patch,
		request.ListAdd, tags.TagKinds, request.IdempotencyKey, scope.OwnerUserID)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	// Of the plugin fields a bulk edit sets only the tags; its answer shows
	// each song's declared ones, as every response does.
	for i := range result.Updated {
		result.Updated[i].Fields = projectlibrary.ShownFields(result.Updated[i].Fields, words)
	}
	_ = orihttp.RespondSuccess(w, result)
}

type libraryRevisionRequest struct {
	IfRevision int64 `json:"if_revision"`
}

func (h *Handler) ReviewAssistantLibraryRevoke(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryRevisionRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	review, err := h.assistantLibraryRoots.ReviewRevoke(scope, r.PathValue("rootID"), request.IfRevision)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, review)
}

func (h *Handler) CommitAssistantLibraryRevoke(w http.ResponseWriter, r *http.Request) {
	scope, _, ok := h.assistantLibraryScope(w, r)
	if !ok {
		return
	}
	var request libraryCommitRequest
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if !request.Confirm {
		_ = orihttp.RespondBadRequest(w, "Confirm disconnection of this root")
		return
	}
	if h.assistantLibraryRoots == nil {
		respondLibraryActionError(w, projectlibrary.ErrUnavailable)
		return
	}
	if !h.libraryRootExists(w, scope, r.PathValue("rootID")) {
		return
	}
	root, replay, err := h.assistantLibraryRoots.CommitRevoke(scope, r.PathValue("rootID"), request.ReviewToken, request.IdempotencyKey)
	if err != nil {
		respondLibraryActionError(w, err)
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"root_id": root.ID, "revision": root.Revision, "replay": replay})
}
