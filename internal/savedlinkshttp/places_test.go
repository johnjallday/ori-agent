package savedlinkshttp

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

const (
	placesPath = "/api/saved-places"
	mapsLink   = "https://www.google.com/maps/place/Caf%C3%A9/@35.6,139.7,17z"
)

type placeAnswer struct {
	Error   string             `json:"error"`
	Created bool               `json:"created"`
	Place   savedlinks.Place   `json:"place"`
	Links   []savedlinks.Item  `json:"links"`
	Places  []savedlinks.Place `json:"places"`
}

func (f *fixture) place(method, path, body string, status int) placeAnswer {
	f.t.Helper()
	w := f.send(method, path, body, nil)
	if w.Code != status {
		f.t.Fatalf("%s %s = %d %s; want %d", method, path, w.Code, w.Body, status)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		f.t.Errorf("%s %s may be cached", method, path)
	}
	var out placeAnswer
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			f.t.Fatal(err)
		}
	}
	return out
}

func newPlace(name, more string) string {
	return `{"id":"` + uuid.NewString() + `","name":"` + name + `"` + more + `}`
}

func TestAPlaceFromAPostToAJoinedCard(t *testing.T) {
	f := newFixture(t)
	reel := f.call("POST", "/api/saved-links", `{"url":"`+article+`","note":"mine"}`, 201).Item
	body := newPlace("Café", `,"area":"Aoyama","note":"why","collection":"Tokyo","destination":{"url":"`+mapsLink+`"},"post":{"link_id":"`+reel.ID+`"}`)
	first := f.place("POST", placesPath, body, 201)
	if again := f.place("POST", placesPath, body, 200); again.Created || again.Place.ID != first.Place.ID {
		t.Fatalf("repeat = %+v", again)
	}
	path := placesPath + "/" + first.Place.ID
	if all := f.place("GET", "/api/saved-links", "", 200); len(all.Places) != 1 || all.Places[0].Posts[0] != reel.ID {
		t.Fatalf("library = %+v", all.Places)
	}
	if marked := f.place("PUT", path+"/marks/visited", `{"on":true}`, 200); !marked.Place.Visited || marked.Place.WantToGo {
		t.Fatalf("mark = %+v", marked.Place)
	}
	f.place("PUT", path+"/marks/visited", `{}`, 400)
	f.place("PUT", path+"/marks/owner_id", `{"on":true}`, 400)
	f.place("PATCH", path, `{"name":"Café K","area":"","note":"","revision":1}`, 200)
	if stale := f.place("PATCH", path, `{"name":"Old","area":"","note":"","revision":1}`, 409); stale.Error != "changed" || stale.Place.Name != "Café K" {
		t.Fatalf("stale edit = %+v", stale)
	}
	added := f.place("POST", path+"/collections", `{"name":"Food"}`, 200)
	f.place("DELETE", path+"/collections/"+added.Place.Collections[0].ID, "", 200)

	second := f.place("POST", placesPath, newPlace("Café", ""), 201)
	secondPath := placesPath + "/" + second.Place.ID
	taken := f.place("PUT", secondPath+"/destination", `{"url":"`+mapsLink+`","expected":""}`, 409)
	if taken.Error != "taken" || taken.Place.ID != first.Place.ID {
		t.Fatalf("taken = %+v", taken)
	}
	if stale := f.place("PUT", path+"/destination", `{"url":"https://example.com/other","expected":""}`, 409); stale.Error != "changed" || stale.Place.Destination != first.Place.Destination {
		t.Fatalf("stale destination = %+v", stale)
	}
	joined := f.place("POST", secondPath+"/join", `{"name":"Café","area":"","note":"","revision":1,"other":"`+first.Place.ID+`","other_revision":2,"keep_destination":"","other_destination":"`+first.Place.Destination+`","destination":"`+first.Place.Destination+`"}`, 200)
	if joined.Place.Destination != first.Place.Destination || !joined.Place.Visited || len(joined.Links) != 2 {
		t.Fatalf("joined = %+v", joined)
	}
	f.place("DELETE", secondPath+"/links/"+reel.ID, "", 200)
	if back := f.place("POST", secondPath+"/links", `{"link_id":"`+reel.ID+`"}`, 200); len(back.Place.Posts) != 1 {
		t.Fatalf("post = %+v", back.Place)
	}
	f.place("DELETE", secondPath, "", 204)
	if gone := f.place("DELETE", secondPath, "", 404); gone.Error != "place_not_found" {
		t.Fatalf("second remove = %+v", gone)
	}
	if left := f.call("GET", "/api/saved-links", "", 200); len(left.Items) != 2 {
		t.Fatalf("links left = %+v", left.Items)
	}
}

func TestSearchHandsOverTheNameAndArea(t *testing.T) {
	f := newFixture(t)
	made := f.place("POST", placesPath, newPlace("A & B", `,"area":"Ueno","note":"private"`), 201)
	w := f.send("GET", placesPath+"/"+made.Place.ID+"/search", "", nil)
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "https://www.google.com/maps/search/?api=1&query=A+%26+B+Ueno" ||
		w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0 {
		t.Fatalf("search = %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w = f.send("GET", placesPath+"/missing/search", "", nil); w.Code != 404 || w.Header().Get("Location") != "" {
		t.Fatalf("missing search = %d", w.Code)
	}
}

func TestDirectionsHandOverTheNameAndAreaOfAPlaceWithADestination(t *testing.T) {
	f := newFixture(t)
	made := f.place("POST", placesPath, newPlace("A & B", `,"area":"Ueno","note":"private","destination":{"url":"`+mapsLink+`"}`), 201)
	path := placesPath + "/" + made.Place.ID
	w := f.send("GET", path+"/directions", "", nil)
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "https://www.google.com/maps/dir/?api=1&destination=A+%26+B+Ueno" ||
		w.Header().Get("Referrer-Policy") != "no-referrer" || w.Header().Get("Cache-Control") != "no-store" || w.Body.Len() != 0 {
		t.Fatalf("directions = %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w = f.send("GET", placesPath+"/missing/directions", "", nil); w.Code != 404 || w.Header().Get("Location") != "" || !strings.Contains(w.Body.String(), "no longer in My Places") {
		t.Fatalf("missing directions = %d %s", w.Code, w.Body)
	}
	// The destination was taken off in another window before the press.
	f.place("DELETE", path+"/links/"+made.Place.Destination, "", 200)
	if w = f.send("GET", path+"/directions", "", nil); w.Code != 409 || w.Header().Get("Location") != "" || !strings.Contains(w.Body.String(), "no destination") {
		t.Fatalf("directions without a destination = %d %s", w.Code, w.Body)
	}
}

func TestPlaceRefusalsRepeatNoValueAndNeedTheOwner(t *testing.T) {
	f := newFixture(t)
	for body, status := range map[string]int{
		newPlace("hunter", `,"destination":{"url":"https://hunter:hunter2@example.com/"}`): 422,
		newPlace("hunter", `,"owner_id":"other"`):                                          400,
		`{"name":"hunter"}`: 400,
		newPlace("hunter", `,"note":"`+strings.Repeat("a", maxBody)+`"`): 400,
	} {
		if w := f.send("POST", placesPath, body, nil); w.Code != status || strings.Contains(w.Body.String(), "hunter") {
			t.Errorf("create %.80q = %d %s; want %d", body, w.Code, w.Body, status)
		}
	}
	made := f.place("POST", placesPath, newPlace("Mine", `,"collection":"C","destination":{"url":"`+mapsLink+`"}`), 201)
	path := placesPath + "/" + made.Place.ID
	routes := []struct{ method, path, body string }{
		{"GET", path + "/search", ""},
		{"GET", path + "/directions", ""},
		{"PATCH", path, `{"name":"x","revision":1}`},
		{"PUT", path + "/marks/visited", `{"on":true}`},
		{"PUT", path + "/destination", `{"url":"https://example.com/"}`},
		{"POST", path + "/links", `{"url":"https://example.com/"}`},
		{"DELETE", path + "/links/" + made.Place.Destination, ""},
		{"POST", path + "/collections", `{"name":"x"}`},
		{"DELETE", path + "/collections/" + made.Place.Collections[0].ID, ""},
		{"POST", path + "/join", `{"name":"x","other":"y"}`},
		{"DELETE", path, ""},
	}
	for _, route := range routes[2:] {
		if w := f.send(route.method, route.path, route.body, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }); w.Code != 403 {
			t.Errorf("another site: %s %s = %d", route.method, route.path, w.Code)
		}
	}
	for who, status := range map[string]int{"someone-else": 404, "": 401} {
		f.user.id = who
		for _, route := range routes {
			if w := f.send(route.method, route.path, route.body, nil); w.Code != status || w.Header().Get("Location") != "" || strings.Contains(w.Body.String(), "Mine") {
				t.Errorf("owner %q: %s %s = %d %s", who, route.method, route.path, w.Code, w.Body)
			}
		}
	}
	f.user.id = "someone-else"
	if all := f.place("GET", "/api/saved-links", "", 200); all.Places == nil || len(all.Places) != 0 {
		t.Fatalf("another owner sees %+v", all.Places)
	}
	f.user.id = "local"
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, route := range routes[2:] {
		if w := f.send(route.method, route.path, route.body, nil); w.Code != 503 {
			t.Errorf("after the reset fence: %s %s = %d", route.method, route.path, w.Code)
		}
	}
	f.place("POST", placesPath, newPlace("Late", ""), 503)
	if all := f.place("GET", "/api/saved-links", "", 200); len(all.Places) != 1 || all.Places[0].Revision != 1 || all.Places[0].Visited {
		t.Fatalf("owner's places = %+v", all.Places)
	}
}
