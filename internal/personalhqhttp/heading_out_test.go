package personalhqhttp

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
)

type failedDepartureWeather struct{ calls int }

func (s *failedDepartureWeather) LookupTown(context.Context, string) (string, float64, float64, error) {
	s.calls++
	return "", 0, 0, nil
}
func (s *failedDepartureWeather) RainNextHour(context.Context, float64, float64) (bool, error) {
	s.calls++
	return false, errors.New("URL with private coordinates")
}

func TestHeadingOutRequiresHQAndACompleteRequest(t *testing.T) {
	h, store := newTestHandler(t)
	s := &failedDepartureWeather{}
	h.SetHeadingOutWeather(func() HeadingOutWeather { return s })
	post := func(body string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		h.HeadingOut(w, httptest.NewRequest(http.MethodPost, "/api/personal-hq/heading-out", strings.NewReader(body)))
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "private coordinates") || strings.Contains(w.Body.String(), `"rain":false`) {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
	const point = `{"latitude":0,"longitude":0}`
	post(point, http.StatusConflict)
	createWorkspace(t, store, "hq", session.WorkspaceKindWorkspace, session.WorkspaceStatusActive)
	if _, err := h.service.Designate(t.Context(), "local", "hq"); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{`{}`, `{"latitude":0}`, `{"latitude":91,"longitude":0}`, `{"latitude":0,"longitude":-181}`, `{"town":"York","latitude":0,"longitude":0}`, strings.Repeat("x", 2049)} {
		post(body, http.StatusBadRequest)
	}
	if s.calls != 0 {
		t.Fatal("weather lookup before validated input")
	}
	post(`{"town":"Unknown"}`, http.StatusNotFound)
	post(point, http.StatusServiceUnavailable)
	if s.calls != 2 {
		t.Fatal("expected separate town and point lookups")
	}
	h.SetHeadingOutWeather(func() HeadingOutWeather { return nil })
	post(point, http.StatusServiceUnavailable)
}
