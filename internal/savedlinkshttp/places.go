package savedlinkshttp

import (
	"context"
	"errors"
	"net/http"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

func (h *Handler) registerPlaces(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/saved-places", h.createPlace)
	mux.HandleFunc("PATCH /api/saved-places/{id}", h.editPlace)
	mux.HandleFunc("DELETE /api/saved-places/{id}", h.removePlace)
	mux.HandleFunc("PUT /api/saved-places/{id}/marks/{mark}", h.setMark)
	mux.HandleFunc("PUT /api/saved-places/{id}/destination", h.setDestination)
	mux.HandleFunc("POST /api/saved-places/{id}/links", h.addPost)
	mux.HandleFunc("DELETE /api/saved-places/{id}/links/{link}", h.unlink)
	mux.HandleFunc("POST /api/saved-places/{id}/collections", h.addPlaceCollection)
	mux.HandleFunc("DELETE /api/saved-places/{id}/collections/{collection}", h.removePlaceCollection)
	mux.HandleFunc("POST /api/saved-places/{id}/join", h.joinPlaces)
	mux.HandleFunc("GET /api/saved-places/{id}/search", h.search)
	mux.HandleFunc("GET /api/saved-places/{id}/directions", h.directions)
	mux.HandleFunc("POST /api/saved-places/import/review", h.reviewImport)
	mux.HandleFunc("POST /api/saved-places/import", h.importPlaces)
}

// maxImport bounds the rows of the chosen lists, which the page holds to 8 MiB
// before JSON escapes their quotes and line breaks. They are read in memory.
const maxImport = 16 << 20

// reviewImport says what each row would do. It writes nothing, and the answer
// names a row only by its position.
func (h *Handler) reviewImport(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.Import
	h.changeUpTo(maxImport, w, r, &in, func(owner string) error {
		review, err := h.store.ReviewImport(r.Context(), owner, in)
		if err != nil {
			return err
		}
		_ = orihttp.RespondJSON(w, http.StatusOK, review)
		return nil
	})
}

func (h *Handler) importPlaces(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.Import
	h.changeUpTo(maxImport, w, r, &in, func(owner string) error {
		items, places, err := h.store.Import(r.Context(), owner, in)
		if err != nil {
			return err
		}
		_ = orihttp.RespondJSON(w, http.StatusOK, map[string]any{"items": items, "places": places})
		return nil
	})
}

func (h *Handler) createPlace(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.PlaceSave
	h.change(w, r, &in, func(owner string) error {
		place, links, created, err := h.store.CreatePlace(r.Context(), owner, in)
		if err != nil {
			return failPlace(w, err, nil)
		}
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		_ = orihttp.RespondJSON(w, status, map[string]any{"place": place, "links": links, "created": created})
		return nil
	})
}

func (h *Handler) editPlace(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.PlaceEdit
	h.change(w, r, &in, func(owner string) error {
		place, links, err := h.store.EditPlace(r.Context(), owner, r.PathValue("id"), in)
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) removePlace(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		if err := h.store.RemovePlace(r.Context(), owner, r.PathValue("id")); err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}

func (h *Handler) setMark(w http.ResponseWriter, r *http.Request) {
	var in struct {
		// A pointer, so that a body without it is refused, not read as off.
		On *bool `json:"on"`
	}
	h.change(w, r, &in, func(owner string) error {
		if in.On == nil {
			return savedlinks.ErrInvalid
		}
		place, links, err := h.store.SetMark(r.Context(), owner, r.PathValue("id"), r.PathValue("mark"), *in.On)
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) setDestination(w http.ResponseWriter, r *http.Request) {
	var in struct {
		savedlinks.LinkRef
		Expected string `json:"expected"`
	}
	h.change(w, r, &in, func(owner string) error {
		place, links, err := h.store.SetDestination(r.Context(), owner, r.PathValue("id"), in.LinkRef, in.Expected)
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) addPost(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.LinkRef
	h.change(w, r, &in, func(owner string) error {
		place, links, err := h.store.AddPost(r.Context(), owner, r.PathValue("id"), in)
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) unlink(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		place, links, err := h.store.Unlink(r.Context(), owner, r.PathValue("id"), r.PathValue("link"))
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) addPlaceCollection(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	h.change(w, r, &in, func(owner string) error {
		place, links, err := h.store.AddPlaceCollection(r.Context(), owner, r.PathValue("id"), in.Name)
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) removePlaceCollection(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		place, links, err := h.store.RemovePlaceCollection(r.Context(), owner, r.PathValue("id"), r.PathValue("collection"))
		return respondPlace(w, place, links, err)
	})
}

func (h *Handler) joinPlaces(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.PlaceJoin
	h.change(w, r, &in, func(owner string) error {
		place, links, err := h.store.JoinPlaces(r.Context(), owner, r.PathValue("id"), in)
		return respondPlace(w, place, links, err)
	})
}

// search is a handoff like open: the person's own press, a new tab and no
// referrer. Google gets the name and area. Ori stores nothing about it.
func (h *Handler) search(w http.ResponseWriter, r *http.Request) {
	h.toMaps(w, r, h.store.SearchAddress, "Ori could not open this search. Nothing was opened. Close this tab and try again.")
}

// directions is the same handoff, for a place that has a destination. Google
// gets the name and area, never the saved link or where the route starts.
func (h *Handler) directions(w http.ResponseWriter, r *http.Request) {
	h.toMaps(w, r, h.store.DirectionsAddress, "Ori could not ask for directions. Nothing was opened. Close this tab and try again.")
}

func (h *Handler) toMaps(w http.ResponseWriter, r *http.Request, build func(ctx context.Context, owner, id string) (string, error), failed string) {
	owner, ok := h.owner(w, r, false)
	if !ok {
		return
	}
	address, err := build(r.Context(), owner, r.PathValue("id"))
	switch {
	case err == nil:
		handOver(w, address)
	case errors.Is(err, savedlinks.ErrPlaceNotFound):
		http.Error(w, "This place is no longer in My Places. Close this tab to go back.", http.StatusNotFound)
	case errors.Is(err, savedlinks.ErrNoDestination):
		http.Error(w, "This place has no destination now, so Ori did not ask for directions. Nothing was opened. Close this tab to go back.", http.StatusConflict)
	default:
		http.Error(w, failed, http.StatusServiceUnavailable)
	}
}

func respondPlace(w http.ResponseWriter, place savedlinks.Place, links []savedlinks.Item, err error) error {
	if err != nil {
		return failPlace(w, err, &place)
	}
	body := map[string]any{"place": place}
	if links != nil {
		body["links"] = links
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, body)
	return nil
}

// failPlace answers the two refusals that show a place: the current one when
// the request was stale, and the other one when it has the destination already.
func failPlace(w http.ResponseWriter, err error, current *savedlinks.Place) error {
	var taken *savedlinks.TakenError
	switch {
	case errors.As(err, &taken):
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "taken", "place": taken.Place})
		return nil
	case errors.Is(err, savedlinks.ErrChanged) && current != nil && current.ID != "":
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "changed", "place": current})
		return nil
	}
	return err
}
