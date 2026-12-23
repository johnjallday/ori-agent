package beeperhttp

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// peopleRoutes serves the list's routes as the server does, and keeps every
// answer.
type peopleRoutes struct {
	t     *testing.T
	stand *standin.Beeper
	h     *Handler
	stop  func()
	mux   *http.ServeMux
	said  strings.Builder
}

func newPeopleRoutes(t *testing.T) *peopleRoutes {
	stand, target, stop := standinTarget(t)
	h, _ := newHandler(t, target)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/contacts/status", h.Status)
	mux.HandleFunc("GET /api/contacts/people", h.People)
	mux.HandleFunc("POST /api/contacts/people/read", h.ReadPeople)
	mux.HandleFunc("POST /api/contacts/people/suggest", h.SuggestClose)
	mux.HandleFunc("PUT /api/contacts/people/{key}", h.KeepClose)
	return &peopleRoutes{t: t, stand: stand, h: h, stop: stop, mux: mux}
}

func (p *peopleRoutes) connect() {
	p.t.Helper()
	_, body := call(p.t, p.h.Connect, http.MethodPost)
	back, err := p.stand.Answer(body["approval_url"].(string), true)
	if err != nil {
		p.t.Fatal(err)
	}
	send(p.h.Callback, http.MethodGet, back, "")
	_, status := call(p.t, p.h.Status, http.MethodGet)
	var keys []string
	for _, account := range status["accounts"].([]any) {
		if account := account.(map[string]any); account["name"] != "Telegram (Vale Studio)" {
			keys = append(keys, account["key"].(string))
		}
	}
	choice, _ := json.Marshal(map[string]any{"accounts": keys})
	if code, answer := callAt(p.t, p.h.Choose, http.MethodPut, "http://localhost:8765/", string(choice)); code != http.StatusOK {
		p.t.Fatal(answer)
	}
}

func (p *peopleRoutes) do(method, path, body string) (int, map[string]any) {
	p.t.Helper()
	rec := httptest.NewRecorder()
	p.mux.ServeHTTP(rec, httptest.NewRequest(method, "http://localhost:8765"+path, strings.NewReader(body)))
	p.said.WriteString(rec.Body.String())
	var answer map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		p.t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		p.t.Fatal("an answer about people may be stored")
	}
	return rec.Code, answer
}

func keyIn(answer map[string]any, part, name string) string {
	for _, row := range answer[part].([]any) {
		if row := row.(map[string]any); row["name"] == name {
			return row["key"].(string)
		}
	}
	return ""
}

func TestPeopleRoutes(t *testing.T) {
	var logged bytes.Buffer
	before := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(before) })
	p := newPeopleRoutes(t)

	if code, body := p.do("GET", "/api/contacts/people", ""); code != http.StatusOK || body["read_at"] != nil || len(body["close"].([]any)) != 0 {
		t.Fatalf("%d %v", code, body)
	}
	if _, body := p.do("POST", "/api/contacts/people/read", ""); body["problem"] != "connect" {
		t.Fatal(body)
	}
	p.connect()
	_, body := p.do("POST", "/api/contacts/people/read", "")
	if body["problem"] != nil || len(body["others"].([]any)) != 11 || body["picks"] != nil {
		t.Fatal(body)
	}
	_, body = p.do("POST", "/api/contacts/people/suggest", "")
	if len(body["close"].([]any)) != 6 || body["picks"] != "suggested" {
		t.Fatal(body)
	}

	// One pick is a key and yes or no.
	lena := keyIn(body, "others", "Lena Fischer")
	if code, body := p.do("PUT", "/api/contacts/people/"+url.PathEscape(lena), `{"close":true}`); code != http.StatusOK || keyIn(body, "close", "Lena Fischer") != lena || body["picks"] != "own" {
		t.Fatalf("%d %v", code, body)
	}
	if code, _ := p.do("PUT", "/api/contacts/people/"+lena, `{}`); code != http.StatusBadRequest {
		t.Fatal(code)
	}
	for _, unknown := range []string{"nobody", url.PathEscape("!standin-chat-jun:standin.test")} {
		if code, body := p.do("PUT", "/api/contacts/people/"+unknown, `{"close":true}`); code != http.StatusNotFound || !strings.Contains(body["message"].(string), "no longer on the list") {
			t.Fatalf("%d %v", code, body)
		}
	}
	if _, body := p.do("GET", "/api/contacts/status", ""); body["list"].(map[string]any)["close"] != float64(7) {
		t.Fatal(body)
	}

	p.stand.Set(func(b *standin.Beeper) { b.Nonsense = true })
	if _, body := p.do("POST", "/api/contacts/people/read", ""); body["problem"] != "unexpected" || len(body["close"].([]any)) != 7 {
		t.Fatal(body)
	}
	p.stop()
	if _, body := p.do("POST", "/api/contacts/people/read", ""); body["problem"] != "closed" || len(body["close"].([]any)) != 7 {
		t.Fatal(body)
	}

	if slices.ContainsFunc(p.stand.Tokens(), func(token standin.Token) bool {
		return strings.Contains(p.said.String()+logged.String(), token.Value)
	}) {
		t.Fatal("the token is in an answer or a log line")
	}
	for _, never := range []string{standin.PreviewMark, standin.MessageMark, standin.ChatMark, "_ba_", "555 01", "5550199", "standin-token"} {
		if strings.Contains(p.said.String()+logged.String(), never) {
			t.Fatalf("%q is in an answer or a log line", never)
		}
	}
}
