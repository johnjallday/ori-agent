package sessionhttp

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOpenLibraryAppRejectsBeforeDesktopDispatch(t *testing.T) {
	for _, tc := range []struct {
		name, origin, forwarded, url, body string
		status                             int
	}{
		{"foreign browser", "http://foreign.test", "", "/", `{}`, http.StatusForbidden},
		{"different port", "http://localhost:9912", "", "/", `{}`, http.StatusForbidden},
		{"foreign forwarded peer", "http://localhost:9911", "192.0.2.4", "/", `{}`, http.StatusForbidden},
		{"query path", "http://localhost:9911", "", "/?path=other.rpp", `{}`, http.StatusBadRequest},
		{"body path", "http://localhost:9911", "", "/", `{"workspace_id":"child","path":"other.rpp"}`, http.StatusBadRequest},
		{"chooser app", "http://localhost:9911", "", "/", `{"workspace_id":"child","app":"other"}`, http.StatusBadRequest},
		{"no expected child", "http://localhost:9911", "", "/", `{}`, http.StatusBadRequest},
		{"no Home owner", "http://localhost:9911", "", "/", `{"workspace_id":"child"}`, http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "http://localhost:9911"+tc.url, strings.NewReader(tc.body))
			r.RemoteAddr = "127.0.0.1:2312"
			r.Header.Set("Origin", tc.origin)
			if tc.forwarded != "" {
				r.Header.Set("X-Forwarded-For", tc.forwarded)
			}
			w := httptest.NewRecorder()
			(&Handler{}).OpenAssistantLibraryApp(w, r)
			if w.Code != tc.status {
				t.Fatalf("got %d; want %d: %s", w.Code, tc.status, w.Body)
			}
		})
	}
}
