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
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765/api/saved-links/"+saved.Item.ID+"/open", nil))
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != address {
		t.Fatalf("open = %d %q", w.Code, w.Header().Get("Location"))
	}
}
