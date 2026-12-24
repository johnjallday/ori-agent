package savedlinks

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

const (
	bakery      = "https://www.google.com/maps/place/Blue+Door+Bakery/data=!4m2!3m1!1s0x60188b5e:0x4c1"
	bakeryAgain = "https://www.google.com/maps/place/Blue+Door/@35.6,139.7,17z/data=!3m1!4b1!4m6!3m5!1s0x60188b5e:0x4C1!8m2"
	shortLink   = "https://maps.app.goo.gl/AbCdEf123"
	webPage     = "https://example.com/menu"
)

func place(name string) string {
	return "https://www.google.com/maps/place/" + name + "/@35.6,139.7,17z"
}

func row(url, title, note string, lists ...int) ImportRow {
	return ImportRow{URL: url, Title: title, Note: note, Lists: lists}
}

func review(t *testing.T, s *Store, in Import) []Outcome {
	t.Helper()
	before := dump(t, s)
	got, err := s.ReviewImport(t.Context(), "local", in)
	if err != nil {
		t.Fatal(err)
	}
	if dump(t, s) != before {
		t.Fatal("a review wrote something")
	}
	return got.Rows
}

// expecting is the save of a review with every row that can be saved ticked.
// Answers says which place a question's row is; without one it is another.
func expecting(t *testing.T, s *Store, in Import, answers map[string]string) Import {
	t.Helper()
	out := Import{ID: uuid.NewString(), Lists: in.Lists}
	for i, outcome := range review(t, s, in) {
		next := in.Rows[i]
		next.Expect = &outcome
		switch outcome.Do {
		case doOut, doDone:
			continue
		case doAsk:
			next.Same = answers[next.URL]
			next.Another = next.Same == ""
		}
		out.Rows = append(out.Rows, next)
	}
	return out
}

func mustImport(t *testing.T, s *Store, in Import) ([]Item, []Place) {
	t.Helper()
	items, places, err := s.Import(t.Context(), "local", in)
	if err != nil {
		t.Fatal(err)
	}
	return items, places
}

func does(outcomes []Outcome) (all []string) {
	for _, o := range outcomes {
		all = append(all, strings.TrimSuffix(o.Do+":"+o.Why, ":"))
	}
	return all
}

func TestMapsLinksAreJudgedAsThePageDoes(t *testing.T) {
	data, err := os.ReadFile("testdata/maps-links.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases [][2]any
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		address := c[0].(string)
		host, err := CheckAddress(address)
		if err != nil && c[1] == true {
			t.Errorf("CheckAddress(%q) = %v", address, err)
		}
		if got := err == nil && isMapsLink(address, host); got != c[1] {
			t.Errorf("isMapsLink(%q) = %v", address, got)
		}
	}
}

func TestFeatureOfReadsOneIDHoweverItIsWritten(t *testing.T) {
	for address, want := range map[string]string{
		bakery:      "1217",
		bakeryAgain: "1217",
		"https://www.google.com/maps?q=A&ftid=0x1:0x4c1&entry=gps":         "1217",
		"https://maps.google.com/?cid=1217":                                "1217",
		"https://www.google.com/maps/place/A/data=!4m2!3m1!1s0x1%3A0x4c1":  "1217",
		"https://www.google.com/maps/dir/A/B/data=!1s0x1:0x4c1!1s0x1:0x99": "",
		"https://www.google.com/maps/place/A/data=!1s0x0:0x0":              "",
		"https://example.com/?cid=1217":                                    "",
		place("A"):                                                         "",
		shortLink:                                                          "",
	} {
		if got := featureOf(address); got != want {
			t.Errorf("featureOf(%q) = %q; want %q", address, got, want)
		}
	}
}

func TestImportMakesPlacesOfAListAndRecognizesItLater(t *testing.T) {
	s := newStore(t)
	saved := mustSave(t, s, "local", Save{URL: place("Kept"), Title: "My title", Note: "my note", Collection: "Food"})
	in := Import{Lists: []string{"Weekend", "Coffee"}, Rows: []ImportRow{
		row(place("One"), "One", "good, \"very\" good\nhttps://www.instagram.com/reel/x/", 0),
		row(place("Both"), "Both", "", 0, 1),
		row(place("Kept"), "Kept in file", "file note", 1),
		row(webPage, "Menu", "read", 1),
		row("https://me:pw@www.google.com/maps/place/A/", "A", "", 0),
		row(" "+place("Space"), "Space", "", 0),
		row("https://www.google.com/maps/place/"+strings.Repeat("a", MaxAddress), "Long", "", 0),
		row(place("NoName"), " ", "", 0),
		row(place("LongName"), strings.Repeat("é", MaxTitle+1), "", 0),
		row(place("LongNote"), "N", strings.Repeat("é", MaxNote+1), 0),
	}}
	outcomes := review(t, s, in)
	if got := does(outcomes); !slices.Equal(got, []string{"new", "new", "new", "link", "out:unsafe_address", "out:unsafe_address",
		"out:long_address", "out:no_name", "out:name", "out:note"}) || !outcomes[2].Saved || outcomes[0].Saved {
		t.Fatalf("outcomes = %+v", outcomes)
	}
	save := expecting(t, s, in, nil)
	items, places := mustImport(t, s, save)
	if len(places) != 3 || len(items) != 4 {
		t.Fatalf("%d places, %d links", len(places), len(items))
	}
	one, both, kept := places[0], places[1], places[2]
	if one.Name != "One" || one.Area != "" || one.Note != "good, \"very\" good\nhttps://www.instagram.com/reel/x/" ||
		one.WantToGo || one.Visited || one.Favorite || placeNames(one) != "Weekend" || placeNames(both) != "Coffee,Weekend" {
		t.Fatalf("places = %+v", places)
	}
	if kept.Destination != saved.ID || kept.Name != "Kept in file" || kept.Note != "file note" {
		t.Fatalf("kept = %+v", kept)
	}
	for _, item := range items {
		switch item.URL {
		case saved.URL:
			if item.Title != saved.Title || item.Note != saved.Note || names(item) != "Food" {
				t.Errorf("the saved link changed: %+v", item)
			}
		case webPage:
			if item.Title != "Menu" || item.Note != "read" || names(item) != "Coffee" {
				t.Errorf("web page = %+v", item)
			}
		}
	}

	// Edited since, the same file finds everything there and changes nothing.
	if _, _, err := s.EditPlace(t.Context(), "local", one.ID, PlaceEdit{Name: "Mine", Note: "changed", Revision: 1}); err != nil {
		t.Fatal(err)
	}
	if got := does(review(t, s, in))[:4]; !slices.Equal(got, []string{"done", "done", "done", "done"}) {
		t.Fatalf("second import = %v", got)
	}
	// In another list the places they are gain that list and nothing else.
	more := Import{Lists: []string{"weekend", "Third"}, Rows: []ImportRow{row(place("One"), "One", "file", 0, 1), row(webPage, "New title", "", 1)}}
	items, places = mustImport(t, s, expecting(t, s, more, nil))
	if len(places) != 3 || len(items) != 4 || places[0].Name != "Mine" || places[0].Note != "changed" ||
		places[0].Revision != 2 || placeNames(places[0]) != "Third,Weekend" {
		t.Fatalf("after another list = %+v", places)
	}
}

func TestAnImportSentTwiceLandsOnce(t *testing.T) {
	s := newStore(t)
	in := Import{Lists: []string{"L"}, Rows: []ImportRow{row(place("A"), "A", "n", 0), row(webPage, "W", "", 0)}}
	save := expecting(t, s, in, nil)
	window := save
	window.ID = uuid.NewString() // the same review, saved from another window
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if _, _, err := s.Import(t.Context(), "local", []Import{save, window}[i%2]); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	items, places := mustImport(t, s, save)
	if len(items) != 2 || len(places) != 1 {
		t.Fatalf("%d links, %d places", len(items), len(places))
	}
	// A place renamed or removed after a lost reply is not brought back changed.
	first := save
	if places[0].ID != placeID(uuid.MustParse(save.ID), place("A")) {
		first = window
	}
	if _, _, err := s.EditPlace(t.Context(), "local", places[0].ID, PlaceEdit{Name: "Renamed", Revision: 1}); err != nil {
		t.Fatal(err)
	}
	before := dump(t, s)
	mustImport(t, s, first)
	if dump(t, s) != before {
		t.Fatal("a repeat wrote something")
	}
}

func TestAChangedLibraryRefusesTheWholeImport(t *testing.T) {
	for name, change := range map[string]func(*Store, Place){
		"a new row's link got a place": func(s *Store, _ Place) {
			mustPlace(t, s, PlaceSave{Name: "Else", Destination: LinkRef{URL: place("New")}})
		},
		"a place of that name appeared": func(s *Store, _ Place) { mustPlace(t, s, PlaceSave{Name: "new"}) },
		"the place was removed": func(s *Store, p Place) {
			if err := s.RemovePlace(t.Context(), "local", p.ID); err != nil {
				t.Fatal(err)
			}
		},
		"the offered place was edited": func(s *Store, _ Place) {
			_, places, _ := both(s.Library(t.Context(), "local"))
			for _, p := range places {
				if p.Name == "Asked" {
					if _, _, err := s.EditPlace(t.Context(), "local", p.ID, PlaceEdit{Name: "Asked", Note: "x", Revision: 1}); err != nil {
						t.Fatal(err)
					}
				}
			}
		},
		"the offered place got a destination": func(s *Store, _ Place) {
			_, places, _ := both(s.Library(t.Context(), "local"))
			for _, p := range places {
				if p.Name == "Asked" {
					if _, _, err := s.SetDestination(t.Context(), "local", p.ID, LinkRef{URL: shortLink}, ""); err != nil {
						t.Fatal(err)
					}
				}
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			s := newStore(t)
			had, _ := mustPlace(t, s, PlaceSave{Name: "Had", Destination: LinkRef{URL: place("Had")}})
			asked, _ := mustPlace(t, s, PlaceSave{Name: "Asked"})
			save := expecting(t, s, Import{Lists: []string{"L"}, Rows: []ImportRow{
				row(place("Extra"), "Extra", "", 0), row(place("New"), "New", "", 0), row(place("Had"), "Had", "", 0), row(place("Asked"), "Asked", "", 0),
			}}, map[string]string{place("Asked"): asked.ID})
			change(s, had)
			before := dump(t, s)
			if _, _, err := s.Import(t.Context(), "local", save); !errors.Is(err, ErrChanged) {
				t.Fatalf("Import = %v", err)
			}
			if dump(t, s) != before {
				t.Fatal("a refused import wrote something")
			}
		})
	}
}

func TestALimitPassedPartWayWritesNothing(t *testing.T) {
	rows := func(n int) (all []ImportRow) {
		for i := range n {
			all = append(all, row(place(fmt.Sprint("P", i)), fmt.Sprint("P", i), "", 0))
		}
		return all
	}
	for name, limit := range map[string]func(*Store){"places": func(s *Store) { s.placeLimit = 3 }, "links": func(s *Store) { s.limit = 3 }} {
		t.Run(name, func(t *testing.T) {
			s := newStore(t)
			limit(s)
			if _, _, err := s.Import(t.Context(), "local", expecting(t, s, Import{Lists: []string{"L"}, Rows: rows(4)}, nil)); !errors.Is(err, ErrLimit) {
				t.Fatalf("Import = %v", err)
			}
			if items, places, _ := both(s.Library(t.Context(), "local")); len(items)+len(places) != 0 {
				t.Fatalf("left %d links and %d places", len(items), len(places))
			}
			mustImport(t, s, expecting(t, s, Import{Lists: []string{"L"}, Rows: rows(3)}, nil))
		})
	}
	// One place's own limits, met only while the second pair is written.
	s := newStore(t)
	full, _ := mustPlace(t, s, PlaceSave{Name: "Full"})
	for i := range MaxCollectionsPerLink - 1 {
		if _, _, err := s.AddPlaceCollection(t.Context(), "local", full.ID, fmt.Sprint("c", i)); err != nil {
			t.Fatal(err)
		}
	}
	in := Import{Lists: []string{"L", "M"}, Rows: []ImportRow{row(place("X"), "Full", "", 0), row(place("Y"), "full", "", 1), row(place("Z"), "Z", "", 0)}}
	before := dump(t, s)
	_, _, err := s.Import(t.Context(), "local", expecting(t, s, in, map[string]string{place("X"): full.ID, place("Y"): full.ID}))
	if !errors.Is(err, ErrLimit) || dump(t, s) != before {
		t.Fatalf("Import = %v", err)
	}
	many := Import{Rows: []ImportRow{row(place("Q"), "Q", "")}}
	for i := range MaxCollectionsPerLink + 1 {
		many.Lists = append(many.Lists, fmt.Sprint("list", i))
		many.Rows[0].Lists = append(many.Rows[0].Lists, i)
	}
	if got := does(review(t, s, many)); got[0] != "out:full" {
		t.Fatalf("a place in too many lists = %v", got)
	}
}

func TestALikenessIsAQuestionAndTheAnswerIsRemembered(t *testing.T) {
	s := newStore(t)
	reel := mustSave(t, s, "local", Save{URL: reel})
	hand, _ := mustPlace(t, s, PlaceSave{Name: "blue door  BAKERY", Area: "Ueno", Note: "the rye", Post: LinkRef{LinkID: reel.ID}})
	if _, _, err := s.SetMark(t.Context(), "local", hand.ID, "visited", true); err != nil {
		t.Fatal(err)
	}
	short, _ := mustPlace(t, s, PlaceSave{Name: "Corner", Destination: LinkRef{URL: shortLink}})
	in := Import{Lists: []string{"Weekend"}, Rows: []ImportRow{
		row(bakery, "Blue Door Bakery", "file note", 0),
		row(place("Corner"), "Corner", "", 0),
		row(place("Twin1"), "Twin", "", 0), row(place("Twin2"), "Twin", "", 0), // two of the file ask nothing
	}}
	outcomes := review(t, s, in)
	if got := does(outcomes); !slices.Equal(got, []string{"ask", "ask", "new", "new"}) {
		t.Fatalf("outcomes = %v", got)
	}
	if offer := outcomes[0].Offers; len(offer) != 1 || offer[0] != (Offer{Place: hand.ID, Why: "name", Revision: 1}) {
		t.Fatalf("offer = %+v", offer)
	}
	unanswered := expecting(t, s, in, nil)
	unanswered.Rows[0].Another = false
	if _, _, err := s.Import(t.Context(), "local", unanswered); !errors.Is(err, ErrInvalid) {
		t.Fatalf("an unanswered row = %v", err)
	}
	_, places := mustImport(t, s, expecting(t, s, in, map[string]string{bakery: hand.ID, place("Corner"): short.ID}))
	if len(places) != 4 {
		t.Fatalf("places = %+v", places)
	}
	items, places, _ := both(s.Library(t.Context(), "local"))
	at := func(id string) string {
		return items[slices.IndexFunc(items, func(i Item) bool { return i.ID == id })].URL
	}
	for _, p := range places {
		switch p.ID {
		case hand.ID:
			if p.Name != hand.Name || p.Area != "Ueno" || p.Note != "the rye" || !p.Visited || p.Revision != 1 ||
				at(p.Destination) != bakery || !slices.Equal(p.Posts, []string{reel.ID}) || placeNames(p) != "Weekend" {
				t.Errorf("paired by hand = %+v", p)
			}
		case short.ID:
			if at(p.Destination) != shortLink || len(p.Posts) != 1 || at(p.Posts[0]) != place("Corner") {
				t.Errorf("paired under a short link = %+v", p)
			}
		}
	}
	if got := does(review(t, s, in)); !slices.Equal(got, []string{"done", "done", "done", "done"}) {
		t.Fatalf("the same file again = %v", got)
	}
	// Another list: the short one holds the link without leading there.
	other := Import{Lists: []string{"Other"}, Rows: []ImportRow{row(place("Corner"), "Corner", "", 0), row(bakeryAgain, "Other name", "", 0)}}
	outcomes = review(t, s, other)
	if got := does(outcomes); !slices.Equal(got, []string{"ask:held", "ask"}) || outcomes[1].Offers[0].Why != "feature" {
		t.Fatalf("another list = %+v", outcomes)
	}
	save := expecting(t, s, other, nil)
	if _, _, err := s.Import(t.Context(), "local", save); !errors.Is(err, ErrInvalid) {
		t.Fatalf("a second place for a held link = %v", err)
	}
	_, places = mustImport(t, s, expecting(t, s, other, map[string]string{place("Corner"): short.ID}))
	if len(places) != 5 {
		t.Fatalf("another one = %d places", len(places))
	}
	if got := does(review(t, s, other)); !slices.Equal(got, []string{"done", "done"}) {
		t.Fatalf("after both answers = %v", got)
	}
	// Taken off the card, the link is in Saved and on no place: asked again.
	if _, _, err := s.Unlink(t.Context(), "local", short.ID, itemID(items, place("Corner"))); err != nil {
		t.Fatal(err)
	}
	if got := review(t, s, other)[0]; got.Do != doAsk || got.Why != "" || !got.Saved {
		t.Fatalf("after unlinking = %+v", got)
	}
}

func TestAPlaceThatLeadsToAWebPageIsKnownByIt(t *testing.T) {
	s := newStore(t)
	cafe, _ := mustPlace(t, s, PlaceSave{Name: "Cafe", Destination: LinkRef{URL: webPage}})
	in := Import{Lists: []string{"Food"}, Rows: []ImportRow{row(webPage, "Menu", "", 0)}}
	if got := review(t, s, in)[0]; got.Do != doPlace || got.Place != cafe.ID {
		t.Fatalf("outcome = %+v", got)
	}
	items, places := mustImport(t, s, expecting(t, s, in, nil))
	if len(places) != 1 || placeNames(places[0]) != "Food" || places[0].Name != "Cafe" || len(items) != 1 || names(items[0]) != "" {
		t.Fatalf("places = %+v, links = %+v", places, items)
	}
	if got := review(t, s, in)[0]; got.Do != doDone {
		t.Fatalf("again = %+v", got)
	}
}

func itemID(items []Item, url string) string {
	return items[slices.IndexFunc(items, func(i Item) bool { return i.URL == url })].ID
}

func TestTwoRowsPairedWithOnePlaceAndALinkOnTwo(t *testing.T) {
	s := newStore(t)
	hand, _ := mustPlace(t, s, PlaceSave{Name: "Same"})
	in := Import{Lists: []string{"L"}, Rows: []ImportRow{row(place("S1"), "Same", "", 0), row(place("S2"), "same", "", 0)}}
	items, places := mustImport(t, s, expecting(t, s, in, map[string]string{place("S1"): hand.ID, place("S2"): hand.ID}))
	if len(places) != 1 || places[0].Destination != itemID(items, place("S1")) || !slices.Equal(places[0].Posts, []string{itemID(items, place("S2"))}) {
		t.Fatalf("places = %+v", places)
	}
	link := mustSave(t, s, "local", Save{URL: place("Shared")})
	for _, name := range []string{"P", "Q"} {
		mustPlace(t, s, PlaceSave{Name: name, Post: LinkRef{LinkID: link.ID}})
	}
	got := review(t, s, Import{Lists: []string{"L"}, Rows: []ImportRow{row(place("Shared"), "Same", "", 0)}})[0]
	if got.Do != doAsk || got.Why != "held" || len(got.Offers) != 2 {
		t.Fatalf("a link on two places = %+v", got)
	}
}

func TestImportRefusesAMalformedRequestAndAnotherOwner(t *testing.T) {
	s := newStore(t)
	good := Import{Lists: []string{"L"}, Rows: []ImportRow{row(place("A"), "A", "", 0)}}
	for name, edit := range map[string]func(*Import){
		"no lists":      func(in *Import) { in.Lists = nil },
		"long list":     func(in *Import) { in.Lists = []string{strings.Repeat("a", MaxCollectionName+1)} },
		"no rows":       func(in *Import) { in.Rows = nil },
		"unknown list":  func(in *Import) { in.Rows[0].Lists = []int{1} },
		"negative list": func(in *Import) { in.Rows[0].Lists = []int{-1} },
		"twice":         func(in *Import) { in.Rows = append(in.Rows, in.Rows[0]) },
		"too many":      func(in *Import) { in.Rows = make([]ImportRow, MaxImportRows+1) },
	} {
		in := Import{Lists: good.Lists, Rows: slices.Clone(good.Rows)}
		edit(&in)
		if _, err := s.ReviewImport(t.Context(), "local", in); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	save := expecting(t, s, good, nil)
	for name, edit := range map[string]func(*Import){
		"no id":     func(in *Import) { in.ID = "x" },
		"no expect": func(in *Import) { in.Rows[0].Expect = nil },
		"left out":  func(in *Import) { in.Rows[0].Expect = &Outcome{Do: doOut} },
		"an answer to no question": func(in *Import) {
			in.Rows[0].Same = "p"
		},
	} {
		in := Import{ID: save.ID, Lists: save.Lists, Rows: slices.Clone(save.Rows)}
		edit(&in)
		if _, _, err := s.Import(t.Context(), "local", in); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	mustImport(t, s, save)
	theirs, err := s.ReviewImport(t.Context(), "other", good)
	if err != nil || theirs.Rows[0].Do != doNew || len(theirs.Places)+len(theirs.Items) != 0 {
		t.Fatalf("another owner sees %+v, %v", theirs, err)
	}
}

func TestAFullLibraryIsImportedInReasonableTime(t *testing.T) {
	s := newStore(t)
	in := Import{Lists: []string{"L"}}
	for i := range MaxImportRows {
		in.Rows = append(in.Rows, row(place(fmt.Sprint("P", i)), fmt.Sprint("P", i), "note", 0))
	}
	start := time.Now()
	save := expecting(t, s, in, nil)
	reviewed := time.Since(start)
	mustImport(t, s, save)
	t.Logf("review %v, save %v", reviewed, time.Since(start)-reviewed)
	if got := does(review(t, s, in)); slices.ContainsFunc(got, func(do string) bool { return do != "done" }) {
		t.Fatal("the same file again is not recognized")
	}
}
