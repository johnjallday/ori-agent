package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

func TestSavedLinksProductionRoutesKeepAndOpenALink(t *testing.T) {
	_, h := newLearningTestServer(t)
	const address = "https://example.com/story?id=7#part"
	var saved struct{ Item savedlinks.Item }
	learningRoute(t, h, http.MethodPost, "/api/saved-links", map[string]any{"url": address}, 201, &saved)
	var all struct{ Items []savedlinks.Item }
	learningRoute(t, h, http.MethodGet, "/api/saved-links", nil, 200, &all)
	if len(all.Items) != 1 || all.Items[0].URL != address {
		t.Fatalf("items = %+v", all.Items)
	}
	learningRoute(t, h, http.MethodPost, "/api/saved-places", map[string]any{
		"id": "0b9c1f8e-1f0a-4a53-9d0e-2f6f5f0f7a11", "name": "Place", "destination": map[string]any{"link_id": saved.Item.ID},
	}, 201, nil)
	var library struct{ Places []savedlinks.Place }
	learningRoute(t, h, http.MethodGet, "/api/saved-links", nil, 200, &library)
	if len(library.Places) != 1 || library.Places[0].Destination != saved.Item.ID {
		t.Fatalf("places = %+v", library.Places)
	}
	// Fill in details is wired with a reader. Neither of these is ever requested.
	learningRoute(t, h, http.MethodPost, "/api/saved-links/details", map[string]any{"url": "http://127.0.0.1/"}, 422, nil)
	learningRoute(t, h, http.MethodPost, "/api/saved-links/details", map[string]any{"url": "https://example.com/?a;b"}, 422, nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765/api/saved-links/"+saved.Item.ID+"/open", nil))
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != address {
		t.Fatalf("open = %d %q", w.Code, w.Header().Get("Location"))
	}
}
