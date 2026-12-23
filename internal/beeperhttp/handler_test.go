package beeperhttp

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/beeper"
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

func call(t *testing.T, handler http.HandlerFunc, method string) (int, map[string]any) {
	t.Helper()
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(method, "/", nil))
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	return rec.Code, body
}

func TestStatus_SaysHowBeeperAnswers(t *testing.T) {
	stand, target, stop := standinTarget(t)
	h := NewHandler(beeper.NewClient(target))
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

	none := NewHandler(beeper.NewClient(beeper.Target{}))
	if _, body := call(t, none.Status, http.MethodGet); body["state"] != "closed" {
		t.Fatalf("with no stand-in named: %v", body)
	}
}

func TestOpenBeeper_NeverFromATest(t *testing.T) {
	_, target, _ := standinTarget(t)
	for _, target := range []beeper.Target{target, {}} {
		h := NewHandler(beeper.NewClient(target))
		h.openApp = func(string) error { t.Error("opened an application"); return errors.New("no") }
		if code, body := call(t, h.OpenBeeper, http.MethodPost); code != http.StatusOK || body["opened"] != false {
			t.Fatalf("%d %v", code, body)
		}
	}
}
