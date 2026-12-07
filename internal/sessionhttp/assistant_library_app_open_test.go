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
		// A picked file is a name inside the project's own folder, never a path.
		{"file below the folder", "http://localhost:9911", "", "/", `{"workspace_id":"child","selected_file":"Takes/Deep.rpp"}`, http.StatusBadRequest},
		{"file above the folder", "http://localhost:9911", "", "/", `{"workspace_id":"child","selected_file":".."}`, http.StatusBadRequest},
		{"file by a Windows path", "http://localhost:9911", "", "/", `{"workspace_id":"child","selected_file":"..\\Other.rpp"}`, http.StatusBadRequest},
		{"file name with a line break", "http://localhost:9911", "", "/", `{"workspace_id":"child","selected_file":"A.rpp\nB.rpp"}`, http.StatusBadRequest},
		{"a named file still needs its Home", "http://localhost:9911", "", "/", `{"workspace_id":"child","selected_file":"Song v2.rpp"}`, http.StatusNotFound},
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
