package beeperhttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-beeper/standin"
)

// standinTarget starts a stand-in Beeper and names it the way a demo server is
// pointed at one.
func standinTarget(t *testing.T) (*standin.Beeper, beeper.Target, func()) {
	t.Helper()
	stand := standin.New()
	server := httptest.NewServer(stand.Handler())
	t.Cleanup(server.Close)
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(beeper.EnvStandInPort, port)
	target := beeper.Resolve()
	if target.Address() != server.URL {
		t.Fatalf("target %q, stand-in %q", target.Address(), server.URL)
	}
	return stand, target, server.Close
}

func newHandler(t *testing.T, target beeper.Target) (*Handler, *vault.Store) {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store := vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
	service := beeper.NewService(beeper.NewClient(target), store, vault.NewKeyring(store, vault.NewMemorySecretStore()))
	return NewHandler(service, nil), store
}

func send(handler http.HandlerFunc, method, address, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(method, address, strings.NewReader(body)))
	return rec
}

func call(t *testing.T, handler http.HandlerFunc, method string) (int, map[string]any) {
	t.Helper()
	return callAt(t, handler, method, "http://localhost:8765/", "")
}

func callAt(t *testing.T, handler http.HandlerFunc, method, address, body string) (int, map[string]any) {
	t.Helper()
	rec := send(handler, method, address, body)
	var answer map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	return rec.Code, answer
}

func TestStatus_SaysHowBeeperAnswers(t *testing.T) {
	stand, target, stop := standinTarget(t)
	h, _ := newHandler(t, target)
	state := func(want string) {
		t.Helper()
		if code, body := call(t, h.Status, http.MethodGet); code != http.StatusOK || body["state"] != want {
			t.Fatalf("%d %v, want %s", code, body, want)
		}
	}
	state("connect")
	stand.Set(func(b *standin.Beeper) { b.Nonsense = true })
	state("unexpected")
	stop()
	state("closed")

	none := NewHandler(beeper.NewService(beeper.NewClient(beeper.Target{}), nil, nil), nil)
	if _, body := call(t, none.Status, http.MethodGet); body["state"] != "closed" {
		t.Fatalf("with no stand-in named: %v", body)
	}
}

func TestOpenBeeper_NeverFromATest(t *testing.T) {
	_, target, _ := standinTarget(t)
	for _, target := range []beeper.Target{target, {}} {
		h, _ := newHandler(t, target)
		h.openApp = func(string) error { t.Error("opened an application"); return errors.New("no") }
		if code, body := call(t, h.OpenBeeper, http.MethodPost); code != http.StatusOK || body["opened"] != false {
			t.Fatalf("%d %v", code, body)
		}
	}
}

func TestConnect_OnlyFromALoopbackAddress(t *testing.T) {
	stand, target, _ := standinTarget(t)
	h, _ := newHandler(t, target)
	for _, host := range []string{"localhost:8765", "127.0.0.1:9000", "[::1]:8765"} {
		code, body := callAt(t, h.Connect, http.MethodPost, "http://"+host+"/api/contacts/connect", "")
		page, err := url.Parse(body["approval_url"].(string))
		if code != http.StatusOK || err != nil || page.Query().Get("redirect_uri") != "http://"+host+CallbackPath {
			t.Fatalf("%s: %d %v", host, code, body)
		}
	}
	registered := len(stand.Requests())
	for _, host := range []string{"studio.local:8765", "192.0.2.7:8765", "localhost.example:8765", "ori.test"} {
		code, body := callAt(t, h.Connect, http.MethodPost, "http://"+host+"/api/contacts/connect", "")
		if code != http.StatusConflict || !strings.Contains(body["message"].(string), "can’t connect to Beeper from here") {
			t.Fatalf("%s: %d %v", host, code, body)
		}
	}
	if len(stand.Requests()) != registered {
		t.Fatal("asked Beeper although its answer could not come back")
	}
}

func TestConnectChooseAndNothingSecretInAnyAnswer(t *testing.T) {
	stand, target, _ := standinTarget(t)
	h, store := newHandler(t, target)
	var said strings.Builder
	do := func(handler http.HandlerFunc, method, address, body string) (int, map[string]any) {
		t.Helper()
		code, answer := callAt(t, handler, method, address, body)
		text, _ := json.Marshal(answer)
		said.Write(text)
		return code, answer
	}

	_, body := do(h.Connect, http.MethodPost, "http://localhost:8765/", "")
	back, err := stand.Answer(body["approval_url"].(string), true)
	if err != nil {
		t.Fatal(err)
	}
	page := send(h.Callback, http.MethodGet, back, "")
	text, _ := io.ReadAll(page.Body)
	said.Write(text)
	if page.Code != http.StatusOK || !strings.Contains(string(text), "Connected") || page.Header().Get("Referrer-Policy") != "no-referrer" || page.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%d %v %s", page.Code, page.Header(), text)
	}
	if again := send(h.Callback, http.MethodGet, back, ""); again.Code != http.StatusBadRequest || !strings.Contains(again.Body.String(), "Nothing changed") {
		t.Fatalf("the same answer twice: %d %s", again.Code, again.Body.String())
	}

	_, status := do(h.Status, http.MethodGet, "http://localhost:8765/", "")
	first := status["accounts"].([]any)[0].(map[string]any)
	if code, answer := do(h.Choose, http.MethodPut, "http://localhost:8765/", `{"accounts":[]}`); code != http.StatusConflict {
		t.Fatalf("nothing ticked: %d %v", code, answer)
	}
	if code, answer := do(h.Choose, http.MethodPut, "http://localhost:8765/", `{"accounts":["`+first["key"].(string)+`"]}`); code != http.StatusOK || answer["state"] != "connected" {
		t.Fatalf("%d %v", code, answer)
	}

	login, _, err := store.ReadBeeperLogin(context.Background(), "local")
	if err != nil {
		t.Fatal(err)
	}
	if code, answer := do(h.Unlock, http.MethodPost, "http://localhost:8765/", ""); code != http.StatusOK || answer["state"] != "connected" {
		t.Fatalf("%d %v", code, answer)
	}
	if code, answer := do(h.Disconnect, http.MethodDelete, "http://localhost:8765/", ""); code != http.StatusOK || answer["state"] != "connect" || answer["connected"] != false {
		t.Fatalf("%d %v", code, answer)
	}
	if tokens := stand.Tokens(); len(tokens) != 1 || tokens[0].State() != "revoked" {
		t.Fatalf("%d tokens, the first is not revoked", len(tokens))
	}
	if strings.Contains(said.String(), login.Token) || strings.Contains(said.String(), "local-whatsapp") || strings.Contains(said.String(), "555 01") {
		t.Fatal("an answer of Ori's holds the token, Beeper's ID or a phone number")
	}
}

func TestCallback_Refused(t *testing.T) {
	stand, target, _ := standinTarget(t)
	h, _ := newHandler(t, target)
	_, body := call(t, h.Connect, http.MethodPost)
	back, err := stand.Answer(body["approval_url"].(string), false)
	if err != nil {
		t.Fatal(err)
	}
	if page := send(h.Callback, http.MethodGet, back, ""); page.Code != http.StatusOK || !strings.Contains(page.Body.String(), "You said no in Beeper") {
		t.Fatalf("%d %s", page.Code, page.Body.String())
	}
	if _, status := call(t, h.Status, http.MethodGet); status["state"] != "connect" || status["notice"] != "refused" {
		t.Fatalf("%v", status)
	}
}
