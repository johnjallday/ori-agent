package server

import (
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

func TestAwayReviewLocalOwnerAndStrictChoices(t *testing.T) {
	h := newRoutesTestHandler(t)
	const endpoint = "http://localhost/api/heading-out/review"
	const view = `{"action":"view"}`
	const collections = `{"action":"collection","collection":{}}`
	post := func(url, peer, origin, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, url, strings.NewReader(body))
		r.RemoteAddr = peer
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	const local = "127.0.0.1:9000"
	const same = "http://localhost"
	if w := post("http://localhost/api/onboarding/skip", local, same, "{}"); w.Code != 200 {
		t.Fatalf("skip: %d", w.Code)
	}
	for _, r := range []struct{ url, peer, origin string }{{endpoint, "192.0.2.1:1234", same}, {endpoint, local, "http://localhost:7777"}, {endpoint, local, ""}, {endpoint + "?owner=local", local, same}} {
		for _, body := range []string{view, collections} {
			if w := post(r.url, r.peer, r.origin, body); w.Code != http.StatusForbidden {
				t.Fatalf("%+v: %d", r, w.Code)
			}
		}
	}
	const chat = same + chatScanPath
	const list = `{"action":"list","conversation":"thread"}`
	for _, r := range []struct{ url, peer, origin string }{{chat, "192.0.2.1:1234", same}, {chat, local, "http://localhost:7777"}, {chat, local, ""}, {chat + "?owner=local", local, same}} {
		if w := post(r.url, r.peer, r.origin, list); w.Code != http.StatusForbidden {
			t.Fatal(r, w.Code)
		}
	}
	w := post(endpoint, local, same, view)
	if runtime.GOOS != "darwin" {
		if w.Code != http.StatusServiceUnavailable {
			t.Fatal(w.Code)
		}
		return
	}
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Body.String(), "documents") {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := post(chat, local, same, list); w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || strings.TrimSpace(w.Body.String()) != "{}" {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, body := range []string{
		list + list,
		collections,
		`{"action":"start","saved_scan":{"id":"private"}}`,
		`{"action":"start","choice":{"token":"picked"}}`,
		`{"action":"start","workspace_id":"w"}`,
		`{"action":"report","review":"scan-1"}`,
		`{"action":"share","recipient":"other"}`,
	} {
		if w := post(chat, local, same, body); w.Code != http.StatusBadRequest {
			t.Fatal(w.Code, body)
		}
	}
	for _, body := range []string{
		view + view,
		`{"action":"collection","collection":{"path":"/"}}`,
		`{"action":"collection","collection":{"workspace_id":"other"}}`,
		`{"action":"collection","collection":{"source":{"proof":"grant"}}}`,
		`{"action":"scan-save","definition":{"proof":"grant"}}`,
		`{"action":"scan-save","definition":{"contents":true}}`,
		`{"action":"scan-save","definition":{"token":"old"}}`,
		`{"action":"scan-pick","path":"/"}`,
		`{"action":"scan","choice":{"token":"picked","location":"/"}}`,
		`{"action":"activate","path":"/"}`,
		`{"action":"scan","selected":[{"key":"documents","path":"/"}]}`,
		`{"action":"view","owner":"local"}`,
	} {
		if w := post(endpoint, local, same, body); w.Code != http.StatusBadRequest {
			t.Fatal(w.Code, body)
		}
	}
}
