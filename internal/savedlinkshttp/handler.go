// Package savedlinkshttp exposes the owner's saved links to Ori's own pages.
// Nothing here is a tool, and no response or log line repeats a rejected value.
// Nothing here contacts an address either, with two exceptions, each for one
// press. Fill in details, in details.go, reads one link, and in Saved then
// fetches the one picture that page names, in pictures.go. A page the person
// hands over as theirs is read in posted.go, and then the one feed it names.
// A file of their likes is read by the page: keeping some of them, in likes.go,
// contacts nothing.
package savedlinkshttp

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/learningmissionshttp"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

// The largest valid body is a new place: an 8,000 byte address and some 4,400
// characters of text, which JSON can escape to twelve bytes for an emoji.
const maxBody = 64 << 10

type Handler struct {
	instance string
	store    *savedlinks.Store
	users    userprofile.UserProvider
	gate     *resetstate.WorkGate
	pages    Pages
}

// NewHandler takes the page reader for Fill in details and a page handed over;
// nothing else uses it.
func NewHandler(store *savedlinks.Store, users userprofile.UserProvider, gate *resetstate.WorkGate, pages Pages) *Handler {
	return &Handler{instance: rand.Text(), store: store, users: users, gate: gate, pages: pages}
}

func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("HEAD /api/saved-links/connection", h.connection)
	mux.HandleFunc("GET /api/saved-links", h.list)
	mux.HandleFunc("POST /api/saved-links", h.save)
	mux.HandleFunc("PATCH /api/saved-links/{id}", h.edit)
	mux.HandleFunc("DELETE /api/saved-links/{id}", h.remove)
	mux.HandleFunc("PUT /api/saved-links/{id}/pin", h.setPin)
	mux.HandleFunc("POST /api/saved-links/{id}/collections", h.addCollection)
	mux.HandleFunc("DELETE /api/saved-links/{id}/collections/{collection}", h.removeCollection)
	mux.HandleFunc("GET /api/saved-links/{id}/open", h.open)
	mux.HandleFunc("POST /api/saved-links/{id}/details", h.savedDetails)
	mux.HandleFunc("POST /api/saved-links/details", h.draftDetails)
	mux.HandleFunc("GET /api/saved-links/{id}/picture", h.showPicture)
	mux.HandleFunc("PUT /api/saved-links/{id}/picture", h.keepPicture)
	mux.HandleFunc("DELETE /api/saved-links/{id}/picture", h.takeOffPicture)
	h.registerPages(mux)
	mux.HandleFunc("POST /api/saved-likes", h.keepLikes)
	h.registerPlaces(mux)
}

const sessionHeader = "X-Ori-Saved-Session"

// A tab which received an extension handoff can outlive the server on its
// port. Bind it to this handler and local owner without exposing that owner.
// This value is only a precondition. It never grants access.
func (h *Handler) session(owner string) string {
	id := sha256.Sum256([]byte(h.instance + owner))
	return hex.EncodeToString(id[:])
}

func (h *Handler) connection(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r, false)
	if !ok {
		return
	}
	w.Header().Set(sessionHeader, h.session(owner))
	w.WriteHeader(http.StatusNoContent)
}

// owner resolves who is asking on every request, from the server and never the
// request body, and refuses when that is unavailable.
func (h *Handler) owner(w http.ResponseWriter, r *http.Request, mutation bool) (string, bool) {
	w.Header().Set("Cache-Control", "no-store")
	owner, err := learningmissionshttp.LocalOwner(r, h.users, mutation)
	switch {
	case err == nil:
		if session := r.Header.Get(sessionHeader); session != "" && session != h.session(owner) {
			reply(w, http.StatusPreconditionFailed, "session_changed", nil)
			return "", false
		}
		return owner, true
	case errors.Is(err, learningmissionshttp.ErrOwnerUnavailable):
		reply(w, http.StatusUnauthorized, "owner_unavailable", nil)
	case errors.Is(err, learningmissionshttp.ErrJSONRequired):
		reply(w, http.StatusUnsupportedMediaType, "json_required", nil)
	default:
		reply(w, http.StatusForbidden, "origin_unavailable", nil)
	}
	return "", false
}

// change admits one write: the owner, then the app reset fence, then the body.
func (h *Handler) change(w http.ResponseWriter, r *http.Request, into any, fn func(owner string) error) {
	h.changeUpTo(maxBody, w, r, into, fn)
}

func (h *Handler) changeUpTo(limit int64, w http.ResponseWriter, r *http.Request, into any, fn func(owner string) error) {
	owner, ok := h.owner(w, r, true)
	if !ok {
		return
	}
	release, err := h.gate.Enter()
	if err != nil {
		fail(w, savedlinks.ErrUnavailable, nil)
		return
	}
	defer release()
	if into != nil {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
		decoder.DisallowUnknownFields()
		if decoder.Decode(into) != nil || !errors.Is(decoder.Decode(&struct{}{}), io.EOF) {
			fail(w, savedlinks.ErrInvalid, nil)
			return
		}
	}
	if err := fn(owner); err != nil {
		fail(w, err, nil)
	}
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r, false)
	if !ok {
		return
	}
	library, err := h.store.Library(r.Context(), owner)
	if err != nil {
		fail(w, err, nil)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, library)
}

func (h *Handler) save(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.Save
	h.change(w, r, &in, func(owner string) error {
		item, created, err := h.store.Save(r.Context(), owner, in)
		if err != nil {
			return err
		}
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		_ = orihttp.RespondJSON(w, status, map[string]any{"item": item, "created": created})
		return nil
	})
}

func (h *Handler) edit(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.Edit
	h.change(w, r, &in, func(owner string) error {
		item, err := h.store.Edit(r.Context(), owner, r.PathValue("id"), in)
		if errors.Is(err, savedlinks.ErrChanged) {
			fail(w, err, &item)
			return nil
		}
		return respondItem(w, item, err)
	})
}

func (h *Handler) setPin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		// A pointer, so that a body without it is refused, not read as off.
		On *bool `json:"on"`
	}
	h.change(w, r, &in, func(owner string) error {
		if in.On == nil {
			return savedlinks.ErrInvalid
		}
		item, err := h.store.SetPin(r.Context(), owner, r.PathValue("id"), *in.On)
		return respondItem(w, item, err)
	})
}

func (h *Handler) addCollection(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	h.change(w, r, &in, func(owner string) error {
		item, err := h.store.AddCollection(r.Context(), owner, r.PathValue("id"), in.Name)
		return respondItem(w, item, err)
	})
}

func (h *Handler) removeCollection(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		item, err := h.store.RemoveCollection(r.Context(), owner, r.PathValue("id"), r.PathValue("collection"))
		return respondItem(w, item, err)
	})
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		if err := h.store.Remove(r.Context(), owner, r.PathValue("id")); err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}

func handOver(w http.ResponseWriter, address string) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Location", address)
	w.WriteHeader(http.StatusSeeOther)
}

// open is the only way a saved address reaches the browser: the person's own click
// follows this link in a new tab. The stored address is checked again, and the
// site is not told which page the click came from.
func (h *Handler) open(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r, false)
	if !ok {
		return
	}
	address, err := h.store.Destination(r.Context(), owner, r.PathValue("id"))
	if err == nil {
		handOver(w, address)
		return
	}
	status, message := http.StatusServiceUnavailable, "Ori could not open this save. Nothing was opened. Close this tab and try again."
	switch {
	case errors.Is(err, savedlinks.ErrUnsafeAddress):
		status, message = http.StatusUnprocessableEntity, "Ori did not open this save because its address is not safe to open. Close this tab to go back to Saved."
	case errors.Is(err, savedlinks.ErrNotFound):
		status, message = http.StatusNotFound, "This link is no longer in Saved. Close this tab to go back."
	}
	http.Error(w, message, status)
}

func respondItem(w http.ResponseWriter, item savedlinks.Item, err error) error {
	if err != nil {
		return err
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{"item": item})
	return nil
}

func fail(w http.ResponseWriter, err error, current *savedlinks.Item) {
	status, code := http.StatusServiceUnavailable, "unavailable"
	switch {
	case errors.Is(err, savedlinks.ErrUnsafeAddress):
		status, code = http.StatusUnprocessableEntity, "unsafe_address"
	case errors.Is(err, savedlinks.ErrInvalid):
		status, code = http.StatusBadRequest, "invalid"
	case errors.Is(err, savedlinks.ErrNotFound):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, savedlinks.ErrPlaceNotFound):
		status, code = http.StatusNotFound, "place_not_found"
	case errors.Is(err, savedlinks.ErrPageNotFound):
		status, code = http.StatusNotFound, "page_not_found"
	case errors.Is(err, savedlinks.ErrPageLimit):
		status, code = http.StatusConflict, "page_limit"
	case errors.Is(err, savedlinks.ErrChanged):
		status, code = http.StatusConflict, "changed"
	case errors.Is(err, savedlinks.ErrLimit):
		status, code = http.StatusConflict, "limit"
	}
	reply(w, status, code, current)
}

func reply(w http.ResponseWriter, status int, code string, current *savedlinks.Item) {
	body := map[string]any{"error": code}
	if current != nil {
		body["item"] = current
	}
	_ = orihttp.RespondJSON(w, status, body)
}
