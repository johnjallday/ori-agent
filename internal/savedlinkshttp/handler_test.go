package savedlinkshttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

const (
	origin  = "http://127.0.0.1:8765"
	article = "https://example.com/a%20b?x=1&y=caf%C3%A9#part-2"
)

type user struct {
	id  string
	err error
}

func (u *user) CurrentUserID(context.Context) (string, error) { return u.id, u.err }

type fixture struct {
	t    *testing.T
	db   *database.DB
	gate *resetstate.WorkGate
	user *user
	site *site // the web, for Fill in details
	mux  *http.ServeMux
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{t: t, db: db, gate: &resetstate.WorkGate{}, user: &user{id: "local"}, mux: http.NewServeMux()}
	f.site = &site{}
	pages := linkcontext.NewHTTPPages(&http.Client{Transport: f.site})
	NewHandler(savedlinks.NewStore(db), f.user, f.gate, pages).Register(f.mux)
	return f
}

type answer struct {
	Error   string            `json:"error"`
	Created bool              `json:"created"`
	Item    savedlinks.Item   `json:"item"`
	Items   []savedlinks.Item `json:"items"`
}

func (f *fixture) send(method, path, body string, edit func(*http.Request)) *httptest.ResponseRecorder {
	f.t.Helper()
	r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
	if method != http.MethodGet {
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
	}
	if edit != nil {
		edit(r)
	}
	w := httptest.NewRecorder()
	f.mux.ServeHTTP(w, r)
	return w
}

func (f *fixture) call(method, path, body string, status int) answer {
	f.t.Helper()
	w := f.send(method, path, body, nil)
	if w.Code != status {
		f.t.Fatalf("%s %s = %d %s; want %d", method, path, w.Code, w.Body, status)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		f.t.Errorf("%s %s may be cached", method, path)
	}
	var out answer
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			f.t.Fatal(err)
		}
	}
	return out
}

func (f *fixture) count() (n int) {
	f.t.Helper()
	if err := f.db.QueryRowContext(f.t.Context(), `SELECT COUNT(*) FROM saved_links`).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

func TestSaveEditOrganizeAndRemove(t *testing.T) {
	f := newFixture(t)
	if got := f.call("GET", "/api/saved-links", "", 200); got.Items == nil || len(got.Items) != 0 {
		t.Fatalf("empty library = %+v", got)
	}
	body := `{"url":"` + article + `","title":"Read","note":"","collection":"Later"}`
	first := f.call("POST", "/api/saved-links", body, 201)
	if again := f.call("POST", "/api/saved-links", body, 200); again.Created || again.Item.ID != first.Item.ID {
		t.Fatalf("repeat = %+v", again)
	}
	path := "/api/saved-links/" + first.Item.ID
	f.call("PATCH", path, `{"title":"New","note":"n","revision":1}`, 200)
	if stale := f.call("PATCH", path, `{"title":"Old","note":"","revision":1}`, 409); stale.Error != "changed" || stale.Item.Title != "New" {
		t.Fatalf("stale edit = %+v", stale)
	}
	added := f.call("POST", path+"/collections", `{"name":"Work"}`, 200)
	if len(added.Item.Collections) != 2 {
		t.Fatalf("collections = %+v", added.Item.Collections)
	}
	if dropped := f.call("DELETE", path+"/collections/"+added.Item.Collections[0].ID, "", 200); len(dropped.Item.Collections) != 1 {
		t.Fatalf("collections = %+v", dropped.Item.Collections)
	}
	for _, on := range []bool{true, true, false, false} {
		if got := f.call("PUT", path+"/pin", fmt.Sprintf(`{"on":%v}`, on), 200); got.Item.Pinned != on || got.Item.Revision != 2 {
			t.Fatalf("pin %v = %+v", on, got.Item)
		}
	}
	for _, body := range []string{``, `{}`, `{"on":null}`, `{"on":"yes"}`, `{"on":true,"owner_id":"other"}`} {
		f.call("PUT", path+"/pin", body, 400)
	}
	f.call("DELETE", path, "", 204)
	f.call("DELETE", path, "", 404)
	f.call("PUT", path+"/pin", `{"on":true}`, 404)
}

func TestOpenHandsOverOnlyTheOriginalSafeAddress(t *testing.T) {
	f := newFixture(t)
	item := f.call("POST", "/api/saved-links", `{"url":"`+article+`"}`, 201).Item
	path := "/api/saved-links/" + item.ID + "/open"
	w := f.send("GET", path, "", nil)
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != article || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0 {
		t.Fatalf("open = %d %v %s", w.Code, w.Header(), w.Body)
	}
	if _, err := f.db.ExecContext(t.Context(), `UPDATE saved_links SET url='https://u:secret@example.com/'`); err != nil {
		t.Fatal(err)
	}
	w = f.send("GET", path, "", nil)
	if w.Code != 422 || w.Header().Get("Location") != "" || strings.Contains(w.Body.String(), "example") {
		t.Fatalf("unsafe open = %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w = f.send("GET", "/api/saved-links/missing/open", "", nil); w.Code != 404 || w.Header().Get("Location") != "" {
		t.Fatalf("missing open = %d", w.Code)
	}
}

func TestRefusalsWriteNothingAndRepeatNoValue(t *testing.T) {
	f := newFixture(t)
	for body, status := range map[string]int{
		`{"url":"https://example.com/?password=hunter2"}`:   422,
		`{"url":"https://example.com/","owner_id":"other"}`: 400,
		`{"url":"https://example.com/"} {}`:                 400,
		`{`:                                                 400,
		`{"url":"https://example.com/","note":"` + strings.Repeat("a", maxBody) + `"}`: 400,
	} {
		w := f.send("POST", "/api/saved-links", body, nil)
		if w.Code != status || strings.Contains(w.Body.String(), "example") {
			t.Errorf("save %.60q = %d %s; want %d", body, w.Code, w.Body, status)
		}
	}
	good := `{"url":"https://example.com/"}`
	for name, tc := range map[string]struct {
		status int
		edit   func(*http.Request)
	}{
		"another site":    {403, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }},
		"no origin":       {403, func(r *http.Request) { r.Header.Del("Origin") }},
		"another host":    {403, func(r *http.Request) { r.Host = "evil.example" }},
		"form submission": {415, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }},
	} {
		if w := f.send("POST", "/api/saved-links", good, tc.edit); w.Code != tc.status {
			t.Errorf("%s = %d; want %d", name, w.Code, tc.status)
		}
	}
	if n := f.count(); n != 0 {
		t.Fatalf("%d rows written", n)
	}
}

func TestEveryRouteNeedsTheCurrentOwner(t *testing.T) {
	f := newFixture(t)
	item := f.call("POST", "/api/saved-links", `{"url":"`+article+`","collection":"C"}`, 201).Item
	path := "/api/saved-links/" + item.ID
	routes := []struct{ method, path, body string }{
		{"GET", path + "/open", ""},
		{"PATCH", path, `{"title":"x","revision":1}`},
		{"PUT", path + "/pin", `{"on":true}`},
		{"POST", path + "/details", ""},
		{"POST", path + "/collections", `{"name":"x"}`},
		{"DELETE", path + "/collections/" + item.Collections[0].ID, ""},
		{"DELETE", path, ""},
	}
	f.user.id = "someone-else"
	if got := f.call("GET", "/api/saved-links", "", 200); len(got.Items) != 0 {
		t.Fatalf("another owner sees %+v", got.Items)
	}
	for _, route := range routes {
		if w := f.send(route.method, route.path, route.body, nil); w.Code != 404 || w.Header().Get("Location") != "" {
			t.Errorf("another owner: %s %s = %d", route.method, route.path, w.Code)
		}
	}
	routes = append(routes, struct{ method, path, body string }{"GET", "/api/saved-links", ""},
		struct{ method, path, body string }{"POST", "/api/saved-links/details", `{"url":"https://example.com/z"}`},
		struct{ method, path, body string }{"POST", "/api/saved-links", `{"url":"https://example.com/z"}`})
	for _, missing := range []user{{}, {id: "local", err: errors.New("offline")}} {
		*f.user = missing
		for _, route := range routes {
			if w := f.send(route.method, route.path, route.body, nil); w.Code != 401 || w.Header().Get("Location") != "" {
				t.Errorf("no owner: %s %s = %d", route.method, route.path, w.Code)
			}
		}
	}
	if len(f.site.asked) != 0 {
		t.Fatalf("a refused request contacted %v", f.site.asked)
	}
	*f.user = user{id: "local"}
	if got := f.call("GET", "/api/saved-links", "", 200); len(got.Items) != 1 || got.Items[0].Revision != 1 || got.Items[0].Pinned || len(got.Items[0].Collections) != 1 {
		t.Fatalf("owner's library = %+v", got.Items)
	}
}

func TestWritesStopAtTheResetFence(t *testing.T) {
	f := newFixture(t)
	kept := f.call("POST", "/api/saved-links", `{"url":"https://example.com/kept"}`, 201).Item
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	f.call("POST", "/api/saved-links", `{"url":"`+article+`"}`, 503)
	f.call("PUT", "/api/saved-links/"+kept.ID+"/pin", `{"on":true}`, 503)
	if got := f.call("GET", "/api/saved-links", "", 200); len(got.Items) != 1 || got.Items[0].Pinned {
		t.Fatalf("written after the fence: %+v", got.Items)
	}
}

func TestSavedSessionPinsAnOptionalHandoffToTheSameOwnerAndServer(t *testing.T) {
	f := newFixture(t)
	const route = "/api/saved-links/connection"
	probe := func(f *fixture) string {
		t.Helper()
		w := f.send("HEAD", route, "", nil)
		id := w.Header().Get(sessionHeader)
		if w.Code != 204 || len(id) != 64 || w.Body.Len() != 0 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("expected a non-cacheable, opaque session and no response body")
		}
		return id
	}
	id := probe(f)
	if id != probe(f) {
		t.Fatal("changed within one session")
	}
	bind := func(r *http.Request) { r.Header.Set(sessionHeader, id) }
	const body = `{"url":"` + article + `"}`
	replacement := newFixture(t)
	f.user.id = "other"
	for _, dest := range []*fixture{f, replacement} {
		if id == probe(dest) {
			t.Fatal("reused after changing owner or handler")
		}
		if w := dest.send("POST", "/api/saved-links", body, bind); w.Code != 412 || !strings.Contains(w.Body.String(), "session_changed") || dest.count() != 0 {
			t.Fatalf("stale session accepted: %d %s", w.Code, w.Body)
		}
	}
	f.user.id = "local"
	if w := f.send("HEAD", route, "", func(r *http.Request) {
		bind(r)
		r.Header.Set("Origin", "https://example.org")
	}); w.Code != 403 || w.Header().Get(sessionHeader) != "" {
		t.Fatal("session bypassed origin guard")
	}
	if w := f.send("POST", "/api/saved-links", body, bind); w.Code != 201 || f.count() != 1 {
		t.Fatalf("matching owner and handler refused: %d %s", w.Code, w.Body)
	}
	replacement.call("POST", "/api/saved-links", body, 201)
}
