package observe

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestObserveStopSurvivesConcurrentMark(t *testing.T) {
	f := setup(t)
	f.pair(t)
	view := f.act(t, "view")
	g := f.open(t.Context(), false)
	if g.categories != "web" || !g.finish("css") {
		t.Fatal("missing visit")
	}
	out, err := f.control(t.Context(), request{HQ: "home", Vault: f.id, Action: "pause", Version: view.Version, Consent: view.Consent})
	if err != nil || !out.Paused || f.open(t.Context(), false).key != "" {
		t.Fatal("pause failed", err)
	}
	f.day = f.day.Add(-24 * time.Hour)
	if len(f.act(t, "view").Days) != 1 {
		t.Fatal("westward travel erased the next day")
	}
}

func TestObserveChangesRefusesNetworkPeer(t *testing.T) {
	r := httptest.NewRequest("GET", "/api/observe/changes", nil)
	r.RemoteAddr = "192.0.2.10:9876"
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	w := httptest.NewRecorder()
	s := &Service{}
	s.Changes(w, r)
	if w.Code != 404 {
		t.Fatal(w.Code)
	}
}

func TestObserveCancelledInvitationAndLostSiteData(t *testing.T) {
	f := setup(t)
	f.act(t, "pair")
	pending := f.open(t.Context(), true)
	f.act(t, "cancel")
	if pending.finish(randomKey()) {
		t.Fatal("deferred code activated")
	}
	f.pair(t)
	out, err := f.control(t.Context(), request{Action: "selection", HQ: "home"})
	if err != nil || out.Vault != f.id || len(out.Days) > 0 {
		t.Fatal("cannot recover selected Vault", err)
	}
}
