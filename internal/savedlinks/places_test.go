package savedlinks

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
)

const maps = "https://www.google.com/maps/place/Caf%C3%A9+Kits%C3%BAne/@35.6,139.7,17z/data=!3m1!4b1"

func mustPlace(t *testing.T, s *Store, in PlaceSave) (Place, []Item) {
	t.Helper()
	if in.ID == "" {
		in.ID = uuid.NewString()
	}
	place, links, created, err := s.CreatePlace(t.Context(), "local", in)
	if err != nil || !created {
		t.Fatalf("CreatePlace = created %v, %v", created, err)
	}
	return place, links
}

// dump is everything stored, to show that a refusal changed nothing.
func dump(t *testing.T, s *Store) string {
	t.Helper()
	items, places, err := both(s.Library(t.Context(), "local"))
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%+v\n%+v", items, places)
}

func placeNames(place Place) string { return names(Item{Collections: place.Collections}) }

func TestPlaceKeepsItsLinksAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ori.db")
	s := openStore(t, path)
	saved := mustSave(t, s, "local", Save{URL: reel, Title: "Reel", Note: "my note", Collection: "Food"})
	place, links := mustPlace(t, s, PlaceSave{Name: " Café Kitsúne ", Area: "Aoyama", Note: "anmitsu", Collection: "Tokyo",
		Destination: LinkRef{URL: maps}, Post: LinkRef{LinkID: saved.ID}})
	if place.Name != "Café Kitsúne" || place.WantToGo || place.Visited || place.Favorite || placeNames(place) != "Tokyo" ||
		len(links) != 2 || place.Destination != links[0].ID || links[0].URL != maps || links[0].Title != "Café Kitsúne" ||
		!reflect.DeepEqual(place.Posts, []string{saved.ID}) || !reflect.DeepEqual(links[1], saved) {
		t.Fatalf("place = %+v, links = %+v", place, links)
	}
	bare, _ := mustPlace(t, s, PlaceSave{Name: "Only a name"})
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	items, places, err := both(openStore(t, path).Library(t.Context(), "local"))
	if err != nil || len(items) != 2 || !reflect.DeepEqual(places, []Place{bare, place}) {
		t.Fatalf("after restart = %+v, %+v, %v", items, places, err)
	}
}

func TestARetryIsOnePlaceAndTheSameNameIsTwo(t *testing.T) {
	s := newStore(t)
	in := PlaceSave{ID: uuid.NewString(), Name: "Blue Bottle", Area: "Kyoto", Destination: LinkRef{URL: maps}}
	var wg sync.WaitGroup
	var mu sync.Mutex
	made := 0
	for range 8 {
		wg.Go(func() {
			_, _, created, err := s.CreatePlace(t.Context(), "local", in)
			if err != nil {
				t.Error(err)
			}
			mu.Lock()
			defer mu.Unlock()
			if created {
				made++
			}
		})
	}
	wg.Wait()
	place, _, err := s.EditPlace(t.Context(), "local", in.ID, PlaceEdit{Name: "Mine", Revision: 1})
	if err != nil {
		t.Fatal(err)
	}
	if again, _, created, err := s.CreatePlace(t.Context(), "local", in); err != nil || created || !reflect.DeepEqual(again, place) {
		t.Fatalf("replay = %+v, %v, %v", again, created, err)
	}
	mustPlace(t, s, PlaceSave{Name: "Blue Bottle", Area: "Kyoto"})
	mustPlace(t, s, PlaceSave{Name: "Blue Bottle", Area: "Kobe"})
	items, places, _ := both(s.Library(t.Context(), "local"))
	if made != 1 || len(items) != 1 || len(places) != 3 {
		t.Fatalf("created %d, %d links, %d places", made, len(items), len(places))
	}
}

func TestOneDestinationIsOnePlace(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	first, _ := mustPlace(t, s, PlaceSave{Name: "First", Destination: LinkRef{URL: maps}})
	post := mustSave(t, s, "local", Save{URL: reel})
	second, _ := mustPlace(t, s, PlaceSave{Name: "Second", Post: LinkRef{LinkID: post.ID}})
	third, _ := mustPlace(t, s, PlaceSave{Name: "Third", Post: LinkRef{LinkID: post.ID}}) // one Reel, two venues
	before := dump(t, s)

	_, _, _, create := s.CreatePlace(ctx, "local", PlaceSave{ID: uuid.NewString(), Name: "New", Collection: "New list",
		Destination: LinkRef{URL: maps}, Post: LinkRef{URL: "https://example.com/new"}})
	_, _, set := s.SetDestination(ctx, "local", second.ID, LinkRef{URL: maps}, "")
	_, _, add := s.AddPost(ctx, "local", second.ID, LinkRef{URL: maps})
	for name, err := range map[string]error{"create": create, "set": set, "add": add} {
		var taken *TakenError
		if !errors.As(err, &taken) || taken.Place.ID != first.ID {
			t.Errorf("%s = %v; want the first place", name, err)
		}
	}
	// A post that is on another place cannot become a destination either.
	var taken *TakenError
	if _, _, err := s.SetDestination(ctx, "local", third.ID, LinkRef{LinkID: post.ID}, ""); !errors.As(err, &taken) || taken.Place.ID != second.ID {
		t.Errorf("another place's post as a destination = %v", err)
	}
	if after := dump(t, s); after != before {
		t.Fatalf("a refusal wrote something:\n%s\n%s", before, after)
	}
	// A different address is a different destination, however similar.
	if _, _, err := s.SetDestination(ctx, "local", second.ID, LinkRef{URL: maps + "?hl=en"}, ""); err != nil {
		t.Fatal(err)
	}
}

func TestChangingADestinationNeedsTheOneThatWasSeen(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	item := mustSave(t, s, "local", Save{URL: maps, Title: "My title", Note: "my note", Collection: "Food"})
	place, _ := mustPlace(t, s, PlaceSave{Name: "Place"})
	for range 2 {
		got, links, err := s.SetDestination(ctx, "local", place.ID, LinkRef{URL: maps}, "")
		if err != nil || got.Destination != item.ID || !reflect.DeepEqual(links, []Item{item}) {
			t.Fatalf("SetDestination = %+v, %+v, %v; want the saved item as it was", got, links, err)
		}
	}
	const other = "https://maps.app.goo.gl/AbCdEf"
	before := dump(t, s)
	if current, _, err := s.SetDestination(ctx, "local", place.ID, LinkRef{URL: other}, ""); !errors.Is(err, ErrChanged) || current.Destination != item.ID {
		t.Fatalf("stale change = %+v, %v", current, err)
	}
	if dump(t, s) != before {
		t.Fatal("a stale change wrote something")
	}
	got, _, err := s.SetDestination(ctx, "local", place.ID, LinkRef{URL: other}, item.ID)
	if err != nil || got.Destination == item.ID || len(got.Posts) != 0 {
		t.Fatalf("change = %+v, %v", got, err)
	}
	if items := list(t, s, "local"); len(items) != 2 || !reflect.DeepEqual(items[1], item) {
		t.Fatalf("the old destination = %+v", items)
	}
	// Unlinking twice is once, and leaves a place with a name only.
	for range 2 {
		if got, links, err := s.Unlink(ctx, "local", place.ID, got.Destination); err != nil || got.Destination != "" || len(links) != 0 {
			t.Fatalf("Unlink = %+v, %v", got, err)
		}
	}
	if len(list(t, s, "local")) != 2 {
		t.Fatal("unlinking removed a saved link")
	}
}

func TestAPostCanBecomeTheDestinationOfItsPlace(t *testing.T) {
	s := newStore(t)
	place, links := mustPlace(t, s, PlaceSave{Name: "Place", Post: LinkRef{URL: maps}})
	for range 2 {
		got, _, err := s.SetDestination(t.Context(), "local", place.ID, LinkRef{LinkID: links[0].ID}, "")
		if err != nil || got.Destination != links[0].ID || len(got.Posts) != 0 {
			t.Fatalf("SetDestination = %+v, %v", got, err)
		}
		// Adding it as a post again does not take the destination away.
		got, _, err = s.AddPost(t.Context(), "local", place.ID, LinkRef{URL: maps})
		if err != nil || got.Destination != links[0].ID || len(got.Posts) != 0 {
			t.Fatalf("AddPost = %+v, %v", got, err)
		}
	}
}

func TestRemovingEitherSideLeavesTheOther(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	saved := mustSave(t, s, "local", Save{URL: reel, Title: "Reel", Note: "n", Collection: "Food"})
	place, links := mustPlace(t, s, PlaceSave{Name: "Place", Collection: "Tokyo", Destination: LinkRef{URL: maps}, Post: LinkRef{LinkID: saved.ID}})
	if err := s.Remove(ctx, "local", links[0].ID); err != nil {
		t.Fatal(err)
	}
	_, places, _ := both(s.Library(ctx, "local"))
	if len(places) != 1 || places[0].Destination != "" || len(places[0].Posts) != 1 {
		t.Fatalf("after removing its destination = %+v", places)
	}
	if err := s.RemovePlace(ctx, "local", place.ID); err != nil {
		t.Fatal(err)
	}
	items, places, _ := both(s.Library(ctx, "local"))
	if len(places) != 0 || !reflect.DeepEqual(items, []Item{saved}) {
		t.Fatalf("after removing the place = %+v, %+v", items, places)
	}
	if got := rows(t, s); got != [3]int{1, 1, 1} {
		t.Fatalf("rows = %v; the place's own collection should be gone", got)
	}
	if err := s.RemovePlace(ctx, "local", place.ID); !errors.Is(err, ErrPlaceNotFound) {
		t.Fatalf("second remove = %v", err)
	}
	if _, _, err := s.AddPost(ctx, "local", place.ID, LinkRef{URL: "https://example.com/a"}); !errors.Is(err, ErrPlaceNotFound) {
		t.Fatalf("adding to a removed place = %v", err)
	}
	other, _ := mustPlace(t, s, PlaceSave{Name: "Other"})
	if _, _, err := s.AddPost(ctx, "local", other.ID, LinkRef{LinkID: links[0].ID}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("adding a removed link = %v", err)
	}
	if len(list(t, s, "local")) != 1 {
		t.Fatal("a refused pairing kept its link")
	}
}

func TestACollectionStaysWhileALinkOrAPlaceIsInIt(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	link := mustSave(t, s, "local", Save{URL: reel, Collection: "Tokyo"})
	place, _ := mustPlace(t, s, PlaceSave{Name: "No link at all", Collection: "ＴＯＫＹＯ"})
	if place.Collections[0] != link.Collections[0] {
		t.Fatalf("collections = %+v, %+v", place.Collections, link.Collections)
	}
	if err := s.Remove(ctx, "local", link.ID); err != nil {
		t.Fatal(err)
	}
	_, places, _ := both(s.Library(ctx, "local"))
	if placeNames(places[0]) != "Tokyo" {
		t.Fatal("the list went with its last link although a place is in it")
	}
	for range 2 {
		if got, _, err := s.AddPlaceCollection(ctx, "local", place.ID, "Food"); err != nil || placeNames(got) != "Food,Tokyo" {
			t.Fatalf("AddPlaceCollection = %+v, %v", got, err)
		}
	}
	for _, c := range place.Collections {
		if got, _, err := s.RemovePlaceCollection(ctx, "local", place.ID, c.ID); err != nil || placeNames(got) != "Food" {
			t.Fatalf("RemovePlaceCollection = %+v, %v", got, err)
		}
	}
	if got := rows(t, s); got[1] != 1 {
		t.Fatalf("rows = %v", got)
	}
	for i := 1; i < MaxCollectionsPerLink; i++ {
		if _, _, err := s.AddPlaceCollection(ctx, "local", place.ID, fmt.Sprint("c", i)); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := s.AddPlaceCollection(ctx, "local", place.ID, "one more"); !errors.Is(err, ErrLimit) {
		t.Fatalf("too many = %v", err)
	}
}

func TestMarksAreSetOneAtATime(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	place, _ := mustPlace(t, s, PlaceSave{Name: "A"})
	other, _ := mustPlace(t, s, PlaceSave{Name: "A"})
	if _, _, err := s.SetMark(ctx, "local", place.ID, "favorite", true); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got, _, err := s.SetMark(ctx, "local", place.ID, "visited", true)
		if err != nil || !got.Visited || !got.Favorite || got.WantToGo {
			t.Fatalf("SetMark = %+v, %v", got, err)
		}
	}
	// An edit begun before the marks still lands, and leaves them.
	got, _, err := s.EditPlace(ctx, "local", place.ID, PlaceEdit{Name: "B", Area: "x", Note: "y", Revision: place.Revision})
	if err != nil || !got.Visited || !got.Favorite || got.Name != "B" || got.Area != "x" || got.Note != "y" {
		t.Fatalf("EditPlace = %+v, %v", got, err)
	}
	if current, _, err := s.EditPlace(ctx, "local", place.ID, PlaceEdit{Name: "C", Revision: place.Revision}); !errors.Is(err, ErrChanged) || current.Name != "B" {
		t.Fatalf("stale edit = %+v, %v", current, err)
	}
	if again, _, err := s.EditPlace(ctx, "local", place.ID, PlaceEdit{Name: "B", Area: "x", Note: "y", Revision: place.Revision}); err != nil || again.Revision != 2 {
		t.Fatalf("repeated edit = %+v, %v", again, err)
	}
	// The answer brings the links too: the page may not have seen them yet.
	linked, _, err := s.SetDestination(ctx, "local", place.ID, LinkRef{URL: maps}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, links, err := s.SetMark(ctx, "local", place.ID, "visited", true); err != nil || len(links) != 1 || links[0].ID != linked.Destination {
		t.Fatalf("links after a mark = %+v, %v", links, err)
	}
	if _, _, err := s.SetMark(ctx, "local", place.ID, "revision", true); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown mark = %v", err)
	}
	if _, _, err := s.SetMark(ctx, "local", uuid.NewString(), "visited", true); !errors.Is(err, ErrPlaceNotFound) {
		t.Fatalf("mark on a missing place = %v", err)
	}
	_, places, _ := both(s.Library(ctx, "local"))
	if !reflect.DeepEqual(places[0], other) {
		t.Fatalf("the other place = %+v", places[0])
	}
}

func TestJoiningKeepsWhatBothHeld(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	keep, keepLinks := mustPlace(t, s, PlaceSave{Name: "Mine", Note: "why", Collection: "Tokyo", Destination: LinkRef{URL: "https://maps.app.goo.gl/x"}, Post: LinkRef{URL: reel}})
	other, otherLinks := mustPlace(t, s, PlaceSave{Name: "Theirs", Collection: "Food", Destination: LinkRef{URL: maps}, Post: LinkRef{URL: reel}})
	for id, mark := range map[string]string{keep.ID: "want_to_go", other.ID: "visited"} {
		if _, _, err := s.SetMark(ctx, "local", id, mark, true); err != nil {
			t.Fatal(err)
		}
	}
	good := PlaceJoin{PlaceEdit: PlaceEdit{Name: "Both", Area: "Aoyama", Note: "why", Revision: 1}, KeepDestination: keep.Destination, Other: other.ID, OtherRevision: 1, OtherDestination: other.Destination, Destination: other.Destination}
	before := dump(t, s)
	for name, spoil := range map[string]func(*PlaceJoin){
		"stale place":               func(in *PlaceJoin) { in.Revision = 9 },
		"stale other":               func(in *PlaceJoin) { in.OtherRevision = 9 },
		"a destination nobody has":  func(in *PlaceJoin) { in.Destination = uuid.NewString() },
		"a destination left unsaid": func(in *PlaceJoin) { in.Destination = "" },
		// Another window gave a place a destination the person was not shown.
		"a new destination on the place": func(in *PlaceJoin) { in.KeepDestination = "" },
		"a new destination on the other": func(in *PlaceJoin) { in.OtherDestination, in.Destination = "", in.KeepDestination },
	} {
		in := good
		spoil(&in)
		if _, _, err := s.JoinPlaces(ctx, "local", keep.ID, in); !errors.Is(err, ErrChanged) {
			t.Errorf("%s = %v", name, err)
		}
	}
	itself := good
	itself.Other = keep.ID
	if _, _, err := s.JoinPlaces(ctx, "local", keep.ID, itself); !errors.Is(err, ErrInvalid) {
		t.Errorf("joining a place to itself = %v", err)
	}
	if after := dump(t, s); after != before {
		t.Fatalf("a refused join wrote something:\n%s\n%s", before, after)
	}
	for range 2 { // the second is a retry of a join that landed
		got, links, err := s.JoinPlaces(ctx, "local", keep.ID, good)
		if err != nil || got.Name != "Both" || got.Area != "Aoyama" || got.Note != "why" || !got.WantToGo || !got.Visited || got.Favorite ||
			placeNames(got) != "Food,Tokyo" || got.Destination != other.Destination || got.Revision != 2 ||
			!reflect.DeepEqual(got.Posts, []string{keepLinks[0].ID, keepLinks[1].ID}) || len(links) != 3 {
			t.Fatalf("JoinPlaces = %+v, %d links, %v", got, len(links), err)
		}
	}
	items, places, _ := both(s.Library(ctx, "local"))
	if len(places) != 1 || len(items) != 3 || !reflect.DeepEqual(items[0], otherLinks[0]) {
		t.Fatalf("after joining = %+v, %+v", items, places)
	}
	gone := good
	gone.Revision, gone.Name = 2, "Again"
	if _, _, err := s.JoinPlaces(ctx, "local", keep.ID, gone); !errors.Is(err, ErrPlaceNotFound) {
		t.Fatalf("joining a removed place = %v", err)
	}
}

func TestJoiningStopsAtALimitAndChangesNothing(t *testing.T) {
	s := newStore(t)
	keep, _ := mustPlace(t, s, PlaceSave{Name: "A"})
	other, _ := mustPlace(t, s, PlaceSave{Name: "B", Collection: "last"})
	for i := range MaxCollectionsPerLink {
		if _, _, err := s.AddPlaceCollection(t.Context(), "local", keep.ID, fmt.Sprint("c", i)); err != nil {
			t.Fatal(err)
		}
	}
	before := dump(t, s)
	if _, _, err := s.JoinPlaces(t.Context(), "local", keep.ID, PlaceJoin{PlaceEdit: PlaceEdit{Name: "A", Revision: 1}, Other: other.ID, OtherRevision: 1}); !errors.Is(err, ErrLimit) {
		t.Fatalf("JoinPlaces = %v", err)
	}
	if dump(t, s) != before {
		t.Fatal("a join over the limit wrote something")
	}
}

func TestRefusedPlacesWriteNothing(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	for name, tc := range map[string]struct {
		want  error
		spoil func(*PlaceSave)
	}{
		"no name":         {ErrInvalid, func(in *PlaceSave) { in.Name = "  " }},
		"long name":       {ErrInvalid, func(in *PlaceSave) { in.Name = strings.Repeat("é", MaxTitle+1) }},
		"long area":       {ErrInvalid, func(in *PlaceSave) { in.Area = strings.Repeat("é", MaxArea+1) }},
		"long reason":     {ErrInvalid, func(in *PlaceSave) { in.Note = strings.Repeat("n", MaxNote+1) }},
		"long collection": {ErrInvalid, func(in *PlaceSave) { in.Collection = strings.Repeat("c", MaxCollectionName+1) }},
		"no id":           {ErrInvalid, func(in *PlaceSave) { in.ID = "" }},
		"odd id":          {ErrInvalid, func(in *PlaceSave) { in.ID = "{" + uuid.NewString() + "}" }},
		"two references":  {ErrInvalid, func(in *PlaceSave) { in.Destination.LinkID = "x" }},
		"password":        {ErrUnsafeAddress, func(in *PlaceSave) { in.Destination.URL = "https://u:pw@www.google.com/maps/place/X" }},
		"unsafe post":     {ErrUnsafeAddress, func(in *PlaceSave) { in.Post = LinkRef{URL: "javascript:alert(1)"} }},
		"missing post":    {ErrNotFound, func(in *PlaceSave) { in.Post = LinkRef{LinkID: "gone"} }},
	} {
		in := PlaceSave{ID: uuid.NewString(), Name: "A", Collection: "New", Destination: LinkRef{URL: maps}}
		tc.spoil(&in)
		if _, _, created, err := s.CreatePlace(ctx, "local", in); !errors.Is(err, tc.want) || created {
			t.Errorf("%s = %v, %v; want %v", name, created, err, tc.want)
		}
	}
	empty := dump(t, s)
	if empty != "[]\n[]" || rows(t, s) != [3]int{} {
		t.Fatalf("stored = %s", empty)
	}
	// Full: neither half of a new place is kept.
	s.placeLimit = 1
	mustPlace(t, s, PlaceSave{Name: "A"})
	if _, _, _, err := s.CreatePlace(ctx, "local", PlaceSave{ID: uuid.NewString(), Name: "B", Destination: LinkRef{URL: maps}}); !errors.Is(err, ErrLimit) {
		t.Fatalf("over the place limit = %v", err)
	}
	s.placeLimit, s.limit = 9, 0
	if _, _, _, err := s.CreatePlace(ctx, "local", PlaceSave{ID: uuid.NewString(), Name: "B", Destination: LinkRef{URL: maps}}); !errors.Is(err, ErrLimit) {
		t.Fatalf("over the link limit = %v", err)
	}
	if items, places, _ := both(s.Library(ctx, "local")); len(items) != 0 || len(places) != 1 {
		t.Fatalf("stored = %+v, %+v", items, places)
	}
}

func TestSearchSendsOnlyTheNameAndArea(t *testing.T) {
	s := newStore(t)
	place, _ := mustPlace(t, s, PlaceSave{Name: "Café & 喫茶#1", Area: "Ōsaka", Note: "secret reason", Collection: "List", Post: LinkRef{URL: reel}})
	got, err := s.SearchAddress(t.Context(), "local", place.ID)
	if want := "https://www.google.com/maps/search/?api=1&query=Caf%C3%A9+%26+%E5%96%AB%E8%8C%B6%231+%C5%8Csaka"; err != nil || got != want {
		t.Fatalf("SearchAddress = %q, %v; want %q", got, err, want)
	}
	_, places, _ := both(s.Library(t.Context(), "local"))
	if !reflect.DeepEqual(places, []Place{place}) {
		t.Fatalf("a search changed the place: %+v", places)
	}
}

func TestDirectionsSendOnlyTheNameAndArea(t *testing.T) {
	s := newStore(t)
	place, _ := mustPlace(t, s, PlaceSave{Name: "Café & 喫茶#1", Area: "Ōsaka", Note: "secret reason", Collection: "List",
		Destination: LinkRef{URL: maps}, Post: LinkRef{URL: reel}})
	bare, _ := mustPlace(t, s, PlaceSave{Name: "Bare", Destination: LinkRef{URL: "https://example.com/bare"}})
	none, _ := mustPlace(t, s, PlaceSave{Name: "None", Post: LinkRef{URL: reel}})
	before := dump(t, s)
	got, err := s.DirectionsAddress(t.Context(), "local", place.ID)
	if want := "https://www.google.com/maps/dir/?api=1&destination=Caf%C3%A9+%26+%E5%96%AB%E8%8C%B6%231+%C5%8Csaka"; err != nil || got != want {
		t.Fatalf("DirectionsAddress = %q, %v; want %q", got, err, want)
	}
	// Without an area, nothing is added in its place.
	if got, err := s.DirectionsAddress(t.Context(), "local", bare.ID); err != nil || got != "https://www.google.com/maps/dir/?api=1&destination=Bare" {
		t.Fatalf("without an area = %q, %v", got, err)
	}
	// Not settled where it is: a search is what fits, not a route.
	if got, err := s.DirectionsAddress(t.Context(), "local", none.ID); got != "" || !errors.Is(err, ErrNoDestination) {
		t.Fatalf("without a destination = %q, %v", got, err)
	}
	if after := dump(t, s); after != before {
		t.Fatalf("directions changed what is stored:\n%s\n%s", before, after)
	}
}

func TestPlacesOfOneOwnerAreOutOfReachOfAnother(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	mine, links := mustPlace(t, s, PlaceSave{Name: "Mine", Collection: "Tokyo", Destination: LinkRef{URL: maps}})
	// The other owner may use the same address, id and name for their own.
	theirs, _, created, err := s.CreatePlace(ctx, "other", PlaceSave{ID: mine.ID, Name: "Mine", Destination: LinkRef{URL: maps}})
	if err != nil || !created || theirs.Destination == mine.Destination {
		t.Fatalf("another owner's place = %+v, %v, %v", theirs, created, err)
	}
	if err := s.RemovePlace(ctx, "other", mine.ID); err != nil {
		t.Fatal(err)
	}
	apart, _, _, err := s.CreatePlace(ctx, "other", PlaceSave{ID: uuid.NewString(), Name: "Apart"})
	if err != nil {
		t.Fatal(err)
	}
	before := dump(t, s)
	_, _, edit := s.EditPlace(ctx, "other", mine.ID, PlaceEdit{Name: "x", Revision: 1})
	_, _, mark := s.SetMark(ctx, "other", mine.ID, "visited", true)
	_, _, set := s.SetDestination(ctx, "other", mine.ID, LinkRef{URL: reel}, "")
	_, _, add := s.AddPost(ctx, "other", mine.ID, LinkRef{URL: reel})
	_, _, unlink := s.Unlink(ctx, "other", mine.ID, links[0].ID)
	_, _, collect := s.AddPlaceCollection(ctx, "other", mine.ID, "x")
	_, _, drop := s.RemovePlaceCollection(ctx, "other", mine.ID, mine.Collections[0].ID)
	_, search := s.SearchAddress(ctx, "other", mine.ID)
	_, directions := s.DirectionsAddress(ctx, "other", mine.ID)
	_, _, join := s.JoinPlaces(ctx, "other", apart.ID, PlaceJoin{PlaceEdit: PlaceEdit{Name: "x", Revision: 1}, Other: mine.ID, OtherRevision: 1, Destination: mine.Destination})
	for name, err := range map[string]error{"edit": edit, "mark": mark, "set": set, "add": add, "unlink": unlink, "collect": collect,
		"drop": drop, "search": search, "directions": directions, "join": join, "remove": s.RemovePlace(ctx, "other", mine.ID)} {
		if !errors.Is(err, ErrPlaceNotFound) {
			t.Errorf("%s across owners = %v", name, err)
		}
	}
	if _, _, err := s.AddPost(ctx, "other", apart.ID, LinkRef{LinkID: links[0].ID}); !errors.Is(err, ErrNotFound) {
		t.Errorf("another owner's link = %v", err)
	}
	if after := dump(t, s); after != before {
		t.Fatalf("another owner changed mine:\n%s\n%s", before, after)
	}
	if _, _, err := both(s.Library(ctx, "")); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("no owner = %v", err)
	}
}
