package sessionhttp

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	collectedPage     = 25
	collectedOverview = 5
	maxCollectedTitle = 120
	maxCollectedText  = 8000
	maxCollectedBody  = 80 << 10
	// A note grown in the notes editor is read there in full.
	maxCollectedShown = 20000

	collectedResource  = "resource"
	collectedIdea      = "idea"
	collectedReference = "reference"
)

// collectedItem is an idea or web reference as its owner reads it. Address is
// set only while the saved text still passes Ori's address check; otherwise
// the whole note is Text and nothing can be opened from it.
type collectedItem struct {
	Version   string                      `json:"version"`
	ID        string                      `json:"id"`
	Kind      string                      `json:"kind"`
	Title     string                      `json:"title"`
	Text      string                      `json:"text,omitempty"`
	Clipped   bool                        `json:"clipped,omitempty"`
	Address   string                      `json:"address,omitempty"`
	Host      string                      `json:"host,omitempty"`
	UpdatedAt time.Time                   `json:"updated_at"`
	Song      *projectlibrary.RelatedSong `json:"song,omitempty"`
}

type collectedView struct {
	Total      int             `json:"total"`
	Items      []collectedItem `json:"items"`
	NextOffset int             `json:"next_offset,omitempty"`
}

func collectedKind(tags []string) string {
	switch session.CollectedNoteTag(tags) {
	case session.NoteTagBaseResource:
		return collectedResource
	case session.NoteTagSongReference, session.NoteTagBaseReference:
		return collectedReference
	case session.NoteTagSongIdea, session.NoteTagBaseIdea:
		return collectedIdea
	}
	return ""
}

// collectedFromNote reads a note back. A reference keeps its address on the
// first line, so it stays an ordinary note a person can edit anywhere; the
// address is checked again on every read.
func collectedFromNote(note *session.WorkspaceNote) collectedItem {
	item := collectedItem{Version: musicNoteVersion(note), ID: note.ID, Kind: collectedKind(note.Tags), Title: note.Name, UpdatedAt: note.UpdatedAt}
	text := strings.TrimSpace(note.Content)
	if item.Kind == collectedReference {
		first, rest, _ := strings.Cut(text, "\n")
		first = strings.TrimSpace(first)
		if host, err := savedlinks.CheckAddress(first); err == nil {
			item.Address, item.Host, text = first, host, strings.TrimSpace(rest)
		}
	}
	if len(text) > maxCollectedShown {
		text, item.Clipped = strings.ToValidUTF8(text[:maxCollectedShown], ""), true
	}
	item.Text = text
	return item
}

// collected reads one page of the Base's ideas and references, newest first.
func (h *Handler) collected(ctx context.Context, scope projectlibrary.Scope, offset, limit int, section string) (collectedView, error) {
	// Filter before slicing. The count and next offset belong to the same
	// section as the page, even when many new resources precede an idea.
	keep := func(tags []string) bool {
		kind := collectedKind(tags)
		switch section {
		case "board":
			return kind == collectedIdea || kind == collectedReference
		case "shelf":
			return kind == collectedResource
		}
		return kind != ""
	}
	view := collectedView{Items: []collectedItem{}}
	listed, err := h.store.ListNotesByWorkspace(ctx, scope.HomeID)
	if err != nil {
		return view, err
	}
	kept := slices.DeleteFunc(listed, func(n session.WorkspaceNoteListItem) bool { return n.VaultRef != nil || !keep(n.Tags) })
	view.Total = len(kept)
	page := kept[min(offset, len(kept)):min(offset+limit, len(kept))]
	if offset+limit < len(kept) {
		view.NextOffset = offset + limit
	}
	ids := make([]string, 0, len(page))
	for _, n := range page {
		ids = append(ids, n.ID)
	}
	songs, err := h.collectedSongs(scope, ids)
	if err != nil {
		return view, err
	}
	for _, id := range ids {
		note, err := h.store.GetNote(ctx, id)
		if errors.Is(err, session.ErrNoteNotFound) {
			continue // deleted since the listing
		}
		if err != nil {
			return view, err
		}
		if note == nil || note.WorkspaceID != scope.HomeID || note.VaultRef != nil || !keep(note.Tags) {
			continue // moved or retagged in the notes editor
		}
		view.Items = append(view.Items, withSong(collectedFromNote(note), songs))
	}
	return view, nil
}

func withSong(item collectedItem, songs map[string]projectlibrary.RelatedSong) collectedItem {
	if song, ok := songs[item.ID]; ok {
		item.Song = &song
	}
	return item
}

// General Bases never consult a song library, even for a retried save.
func (h *Handler) collectedSongs(scope projectlibrary.Scope, ids []string) (map[string]projectlibrary.RelatedSong, error) {
	if !isMusicBase(scope) {
		return nil, nil
	}
	return h.assistantLibraryStore().RelatedSongs(scope, ids)
}

// baseCollectionScope admits only the owner's marked group or a Music Home.
// The provider-free scope is good for notes and blank reviews only. Never
// infer it from a missing or disabled plugin.
func (h *Handler) baseCollectionScope(w http.ResponseWriter, r *http.Request) (projectlibrary.Scope, *workspace.Workspace, bool) {
	home, owner, ok := h.ownedWorkspace(w, r)
	if !ok {
		return projectlibrary.Scope{}, nil, false
	}
	if h.store != nil && isInterestBase(home, owner) {
		return projectlibrary.Scope{OwnerUserID: owner, HomeID: home.ID}, home, true
	}
	scope, home, ok := programLibraryScope(w, home, owner)
	if ok && (!isMusicBase(scope) || h.store == nil) {
		_ = orihttp.RespondNotFound(w, "Ideas and references are unavailable")
		return scope, nil, false
	}
	return scope, home, ok
}

// collectedScope is Music-only. Song and advice endpoints use it even
// when the same note can be read without a song.
func (h *Handler) collectedScope(w http.ResponseWriter, r *http.Request) (projectlibrary.Scope, *workspace.Workspace, bool) {
	scope, home, ok := h.baseCollectionScope(w, r)
	if ok && !isMusicBase(scope) {
		_ = orihttp.RespondNotFound(w, "Ideas and references are unavailable")
		return scope, nil, false
	}
	return scope, home, ok
}

func (h *Handler) collectedWritable(w http.ResponseWriter, scope projectlibrary.Scope, home *workspace.Workspace) bool {
	if h.assistantLibraryProviderEvidence(scope, home) {
		return true
	}
	respondCollected(w, http.StatusConflict, "read_only", "This Base is read-only. Check its plugin in Team and settings.")
	return false
}

func respondCollected(w http.ResponseWriter, status int, reason, message string) {
	_ = orihttp.RespondJSON(w, status, map[string]any{"error": message, "reason": reason})
}

// respondCollectedSong answers a refused relation.
func respondCollectedSong(w http.ResponseWriter, err error) {
	if errors.Is(err, projectlibrary.ErrNotCurrent) || errors.Is(err, projectlibrary.ErrNotInitialized) {
		respondCollected(w, http.StatusConflict, "not_current", "This song is not in a linked folder now. Choose another, or save without a song.")
		return
	}
	respondLibraryActionError(w, err)
}

// ListMusicCollected handles
// GET /api/workspaces/{workspaceID}/assistant-program/collected?offset=N.
func (h *Handler) ListMusicCollected(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope, _, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("room") == "1" && !isMusicBase(scope) {
		h.showBaseRoom(w, r, scope)
		return
	}
	offset := 0
	if raw := r.URL.Query().Get("offset"); raw != "" {
		var err error
		if offset, err = strconv.Atoi(raw); err != nil || offset < 0 || offset > 1_000_000 {
			_ = orihttp.RespondBadRequest(w, "Invalid page")
			return
		}
	}
	section := r.URL.Query().Get("section")
	if section != "" && (isMusicBase(scope) || (section != "board" && section != "shelf")) {
		_ = orihttp.RespondBadRequest(w, "Invalid collection section")
		return
	}
	view, err := h.collected(r.Context(), scope, offset, collectedPage, section)
	if err != nil {
		logger.Error("Failed to read ideas and references", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "Ideas and references could not be read")
		return
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"collected": view})
}

type collectedRequest struct {
	// ID is the note's own, chosen by the page, so a repeated save after a lost
	// answer finds the note instead of writing a second one.
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Text    string `json:"text"`
	Address string `json:"address"`
	EntryID string `json:"entry_id"`
}

// note checks the request and turns it into the note it asks for. The message
// is empty when it is fine.
func (c collectedRequest) note(scope projectlibrary.Scope) (*session.WorkspaceNote, string, string) {
	title, text := strings.TrimSpace(c.Title), strings.TrimSpace(c.Text)
	id, err := uuid.Parse(c.ID)
	switch {
	case err != nil || id.String() != c.ID:
		return nil, "invalid", "This could not be saved. Close it and try again."
	case title == "" || utf8.RuneCountInString(title) > maxCollectedTitle || strings.ContainsFunc(title, func(r rune) bool { return r < ' ' || r == 0x7f }):
		return nil, "title", "Add a title of up to 120 characters."
	case utf8.RuneCountInString(text) > maxCollectedText:
		return nil, "text", "Keep the text under 8,000 characters."
	}
	now := time.Now()
	idea, reference := session.NoteTagBaseIdea, session.NoteTagBaseReference
	if isMusicBase(scope) {
		idea, reference = session.NoteTagSongIdea, session.NoteTagSongReference
	}
	note := &session.WorkspaceNote{ID: c.ID, WorkspaceID: scope.HomeID, Name: title, Content: text, CreatedAt: now, UpdatedAt: now}
	switch {
	case c.Kind == collectedResource && c.Address == "" && !isMusicBase(scope):
		note.Tags = []string{session.NoteTagBaseResource, workspace.NoteTagOwnerOnly}
	case c.Kind == collectedIdea && c.Address == "":
		note.Tags = []string{idea, workspace.NoteTagOwnerOnly}
	case c.Kind == collectedReference:
		address := strings.TrimSpace(c.Address)
		if _, err := savedlinks.CheckAddress(address); err != nil {
			return nil, "address", "Ori can’t save this address. Use a public web address with no sign-in details in it."
		}
		note.Tags = []string{reference, workspace.NoteTagOwnerOnly}
		note.Content = strings.TrimSpace(address + "\n\n" + text)
	default:
		return nil, "invalid", "This could not be saved. Close it and try again."
	}
	return note, "", ""
}

// SaveMusicCollected handles
// POST /api/workspaces/{workspaceID}/assistant-program/collected. It writes one
// note of this Base and, when a song was chosen, their relation. The address
// is checked as text: it is never opened, read or previewed.
func (h *Handler) SaveMusicCollected(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	var request collectedRequest
	if !decodeStrictActionUpTo(w, r, &request, "Invalid idea or reference", maxCollectedBody) {
		return
	}
	if request.EntryID != "" && !isMusicBase(scope) {
		_ = orihttp.RespondBadRequest(w, "This Base has no song library")
		return
	}
	note, reason, message := request.note(scope)
	if note == nil {
		respondCollected(w, http.StatusBadRequest, reason, message)
		return
	}
	if isMusicBase(scope) && !h.collectedWritable(w, scope, home) {
		return
	}
	if h.respondCollectedSaved(w, r, scope, request, note) {
		return
	}
	if request.EntryID != "" {
		if err := h.relateCollected(r.Context(), scope, note.ID, request.EntryID); err != nil {
			respondCollectedSong(w, err)
			return
		}
	}
	if err := h.store.CreateNote(r.Context(), note); err != nil {
		// Another request with this ID may have landed since the check above.
		if errors.Is(err, session.ErrDuplicateID) && h.respondCollectedSaved(w, r, scope, request, note) {
			return
		}
		logger.Error("Failed to save an idea or reference", logger.Fields{"error": err})
		_ = orihttp.RespondInternalError(w, "This was not saved. Try again.")
		return
	}
	// No file in the notes folder: the Base's agents may read that folder.
	h.publishNoteCreated(note.WorkspaceID, note.ID)
	h.respondCollectedItem(w, scope, note)
}

// respondCollectedSaved answers for a note that already has the request's ID:
// the same save again, whose song may have been chosen anew. It never writes
// over the note, and never passes off different words as saved.
func (h *Handler) respondCollectedSaved(w http.ResponseWriter, r *http.Request, scope projectlibrary.Scope, request collectedRequest, asked *session.WorkspaceNote) bool {
	saved, err := h.store.GetNote(r.Context(), request.ID)
	if errors.Is(err, session.ErrNoteNotFound) {
		return false
	}
	if err != nil {
		_ = orihttp.RespondInternalError(w, "This was not saved. Try again.")
		return true
	}
	if saved.WorkspaceID != scope.HomeID || saved.VaultRef != nil || collectedKind(saved.Tags) != request.Kind {
		respondCollected(w, http.StatusConflict, "invalid", "This could not be saved. Close it and try again.")
		return true
	}
	if saved.Name != asked.Name || saved.Content != asked.Content {
		respondCollected(w, http.StatusConflict, "already_saved", "An earlier press already saved this. Open it in Ideas & references to change it.")
		return true
	}
	songs, err := h.collectedSongs(scope, []string{saved.ID})
	if err == nil && songs[saved.ID].EntryID != request.EntryID {
		err = h.relateCollected(r.Context(), scope, saved.ID, request.EntryID)
	}
	if err != nil {
		respondCollectedSong(w, err)
		return true
	}
	h.respondCollectedItem(w, scope, saved)
	return true
}

func (h *Handler) respondCollectedItem(w http.ResponseWriter, scope projectlibrary.Scope, note *session.WorkspaceNote) {
	songs, err := h.collectedSongs(scope, []string{note.ID})
	if err != nil {
		// The note is saved; only its song's current name could not be read.
		logger.Warn("Failed to read the song of an idea or reference", logger.Fields{"error": err})
	}
	_ = orihttp.RespondSuccess(w, map[string]any{"item": withSong(collectedFromNote(note), songs)})
}

func (h *Handler) relateCollected(ctx context.Context, scope projectlibrary.Scope, noteID, entryID string) error {
	listed, err := h.store.ListNotesByWorkspace(ctx, scope.HomeID)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(listed))
	for _, n := range listed {
		ids = append(ids, n.ID)
	}
	return h.assistantLibraryStore().SetNoteSong(scope, noteID, entryID, ids)
}

// SetMusicCollectedSong handles
// POST /api/workspaces/{workspaceID}/assistant-program/collected/{noteID}/song
// {entry_id}: the one song this idea or reference is about, or "" for none.
func (h *Handler) SetMusicCollectedSong(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.collectedScope(w, r)
	if !ok {
		return
	}
	var request struct {
		EntryID *string `json:"entry_id"`
	}
	if !decodeLibraryAction(w, r, &request) {
		return
	}
	if request.EntryID == nil {
		_ = orihttp.RespondBadRequest(w, "Invalid library request")
		return
	}
	note, err := h.store.GetNote(r.Context(), r.PathValue("noteID"))
	if err != nil || note.WorkspaceID != scope.HomeID || collectedKind(note.Tags) == "" {
		_ = orihttp.RespondNotFound(w, "This idea or reference is no longer in your Base")
		return
	}
	if !h.collectedWritable(w, scope, home) {
		return
	}
	if err := h.relateCollected(r.Context(), scope, note.ID, *request.EntryID); err != nil {
		respondCollectedSong(w, err)
		return
	}
	h.respondCollectedItem(w, scope, note)
}
