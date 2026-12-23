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
	reviewPath = placesPath + "/import/review"
	importPath = placesPath + "/import"
)

func (f *fixture) importBody(in savedlinks.Import) string {
	f.t.Helper()
	body, err := json.Marshal(in)
	if err != nil {
		f.t.Fatal(err)
	}
	return string(body)
}

func (f *fixture) review(in savedlinks.Import) savedlinks.ImportReview {
	f.t.Helper()
	w := f.send("POST", reviewPath, f.importBody(in), nil)
	var out savedlinks.ImportReview
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &out) != nil {
		f.t.Fatalf("review = %d %s", w.Code, w.Body)
	}
	return out
}

func TestAReviewedListIsSavedOnceAndAStaleOneIsNot(t *testing.T) {
	f := newFixture(t)
	in := savedlinks.Import{Lists: []string{"Coffee"}, Rows: []savedlinks.ImportRow{
		{URL: mapsLink, Title: "Café", Note: "why", Lists: []int{0}},
		{URL: "https://hunter:hunter2@example.com/", Title: "hunter", Lists: []int{0}},
	}}
	seen := f.review(in)
	if seen.Rows[0].Do != "new" || seen.Rows[1].Do != "out" || seen.PlacesLeft != savedlinks.MaxPlaces || seen.LinksLeft != savedlinks.MaxLinks || seen.Items == nil || seen.Places == nil {
		t.Fatalf("review = %+v", seen)
	}
	if w := f.send("POST", reviewPath, f.importBody(in), nil); strings.Contains(w.Body.String(), "hunter") {
		t.Fatalf("the review repeats a refused value: %s", w.Body)
	}
	if all := f.place("GET", "/api/saved-links", "", 200); len(all.Places) != 0 {
		t.Fatalf("a review wrote %+v", all.Places)
	}
	save := savedlinks.Import{ID: uuid.NewString(), Lists: in.Lists, Rows: in.Rows[:1]}
	save.Rows[0].Expect = &seen.Rows[0]
	for range 2 {
		if got := f.place("POST", importPath, f.importBody(save), 200); len(got.Places) != 1 || got.Places[0].Note != "why" {
			t.Fatalf("save = %+v", got.Places)
		}
	}
	f.place("PATCH", placesPath+"/"+f.place("GET", "/api/saved-links", "", 200).Places[0].ID, `{"name":"Mine","revision":1}`, 200)
	save.ID = uuid.NewString()
	if stale := f.place("POST", importPath, f.importBody(save), 409); stale.Error != "changed" {
		t.Fatalf("stale = %+v", stale)
	}
}

func TestImportRoutesTakeALargerBodyWithinABoundAndNeedTheOwner(t *testing.T) {
	f := newFixture(t)
	in := savedlinks.Import{Lists: []string{"L"}}
	for i := range 40 {
		in.Rows = append(in.Rows, savedlinks.ImportRow{URL: mapsLink + strings.Repeat("a", i+1), Title: "T", Note: strings.Repeat("n", savedlinks.MaxNote), Lists: []int{0}})
	}
	body := f.importBody(in)
	if len(body) <= maxBody {
		t.Fatalf("the body is only %d bytes", len(body))
	}
	f.review(in)
	for _, path := range []string{reviewPath, importPath} {
		if w := f.send("POST", path, `{"lists":["hunter`+strings.Repeat("a", maxImport)+`"]}`, nil); w.Code != 400 || strings.Contains(w.Body.String(), "hunter") {
			t.Errorf("%s over the bound = %d", path, w.Code)
		}
		if w := f.send("POST", path, `{"lists":["hunter"],"file":"hunter"}`, nil); w.Code != 400 || strings.Contains(w.Body.String(), "hunter") {
			t.Errorf("%s with an unknown field = %d %s", path, w.Code, w.Body)
		}
		if w := f.send("POST", path, body, func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }); w.Code != 403 {
			t.Errorf("%s from another site = %d", path, w.Code)
		}
		if w := f.send("POST", path, body, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }); w.Code != 415 {
			t.Errorf("%s as text = %d", path, w.Code)
		}
	}
	f.place("POST", placesPath, newPlace("Mine", `,"destination":{"url":"`+mapsLink+`"}`), 201)
	one := savedlinks.Import{ID: uuid.NewString(), Lists: []string{"L"}, Rows: []savedlinks.ImportRow{{URL: mapsLink, Title: "T", Lists: []int{0}}}}
	one.Rows[0].Expect = &f.review(one).Rows[0]
	f.user.id = "someone-else"
	if w := f.send("POST", importPath, f.importBody(one), nil); w.Code != 409 || strings.Contains(w.Body.String(), "Mine") {
		t.Errorf("another owner's place = %d %s", w.Code, w.Body)
	}
	f.user.id = ""
	if w := f.send("POST", importPath, f.importBody(one), nil); w.Code != 401 {
		t.Errorf("no owner = %d", w.Code)
	}
	f.user.id = "local"
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	if w := f.send("POST", importPath, f.importBody(one), nil); w.Code != 503 {
		t.Errorf("after the reset fence = %d", w.Code)
	}
	if all := f.place("GET", "/api/saved-links", "", 200); len(all.Places) != 1 || len(all.Places[0].Collections) != 0 {
		t.Fatalf("owner's places = %+v", all.Places)
	}
}
