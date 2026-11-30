package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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

func TestHeadingOutRequiresACompleteRequest(t *testing.T) {
	s := &failedDepartureWeather{}
	var source headingOutWeather = s
	post := func(body string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		serveHeadingOut(w, httptest.NewRequest(http.MethodPost, "/api/heading-out", strings.NewReader(body)), source)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "private coordinates") || strings.Contains(w.Body.String(), `"rain":false`) {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
	const point = `{"latitude":0,"longitude":0}`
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
	source = nil
	post(point, http.StatusServiceUnavailable)
}
