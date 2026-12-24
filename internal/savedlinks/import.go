package savedlinks

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Bringing over lists. The page reads the file the person chose and sends the
// rows of the lists they ticked. ReviewImport says what each row would do and
// writes nothing. Import takes the rows they kept, each with the outcome they
// saw, works every outcome out again with the same function in the transaction
// that writes, and writes all of them or none. Nothing about an import is
// stored: a later one knows a row by the link a place holds.

const (
	MaxImportLists = 500
	MaxImportRows  = 5000
	maxOffers      = 20
)

// What a row would do.
const (
	doNew   = "new"   // a new place, with the link as its destination
	doPlace = "place" // add the lists to the place with this destination
	doAsk   = "ask"   // it may be a place the person has: they say which
	doLink  = "link"  // not a place: a link in Saved, in the lists
	doDone  = "done"  // everything is there already
	doOut   = "out"   // left out, and Why says the reason
)

// Why a row is left out, why a place is offered, and why a question has no
// "another place" for an answer.
const (
	whyUnsafe  = "unsafe_address"
	whyLong    = "long_address"
	whyName    = "name"
	whyNote    = "note"
	whyNoName  = "no_name"
	whyFull    = "full"
	whyHeld    = "held" // the link is among this place's saved links
	whyFeature = "feature"
)

// Outcome is what a row would do to the library as it stands. In a question,
// Why says that the answer can only be one of the offers.
type Outcome struct {
	Do     string  `json:"do"`
	Why    string  `json:"why,omitempty"`
	Place  string  `json:"place,omitempty"`
	Saved  bool    `json:"saved,omitempty"` // the link is in Saved already
	Offers []Offer `json:"offers,omitempty"`
	More   int     `json:"more,omitempty"` // places with this name beyond Offers
}

// Offer is a place a row may be. Revision and Destination are the ones the
// person sees beside it, as PlaceJoin carries them.
type Offer struct {
	Place       string `json:"place"`
	Why         string `json:"why"`
	Revision    int64  `json:"revision"`
	Destination string `json:"destination"`
}

// ImportRow is one link of the chosen lists, with the positions of the lists it
// is in. Expect, and the answer to a question, are only in a save: Same is the
// place it is, and Another says that it is none of them.
type ImportRow struct {
	URL     string   `json:"url"`
	Title   string   `json:"title"`
	Note    string   `json:"note"`
	Lists   []int    `json:"lists"`
	Expect  *Outcome `json:"expect,omitempty"`
	Same    string   `json:"same,omitempty"`
	Another bool     `json:"another,omitempty"`
}

// Import is what the person chose. The page makes ID, and the id of each new
// place follows from it, so a save sent twice finds the places it made.
type Import struct {
	ID    string      `json:"id"`
	Lists []string    `json:"lists"`
	Rows  []ImportRow `json:"rows"`
}

// ImportReview has one outcome for each row, and the library they were worked
// out from. The two counts are what still fits.
type ImportReview struct {
	Rows       []Outcome `json:"rows"`
	Items      []Item    `json:"items"`
	Places     []Place   `json:"places"`
	PlacesLeft int       `json:"places_left"`
	LinksLeft  int       `json:"links_left"`
}

func (s *Store) ReviewImport(ctx context.Context, owner string, in Import) (review ImportReview, err error) {
	if err := in.check(); err != nil {
		return ImportReview{}, err
	}
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		have, err := loadShelf(ctx, tx, owner)
		if err != nil {
			return err
		}
		review = ImportReview{Rows: make([]Outcome, len(in.Rows)), Items: have.items, Places: have.places,
			PlacesLeft: max(0, s.placeLimit-len(have.places)), LinksLeft: max(0, s.limit-len(have.items))}
		for i, row := range in.Rows {
			review.Rows[i] = have.outcome(row, in.keysOf(row))
		}
		return nil
	})
	if err != nil {
		return ImportReview{}, err
	}
	return review, nil
}

// Import saves every row or none, and returns the library afterwards. When a
// row no longer leads to the outcome in Expect it is ErrChanged.
func (s *Store) Import(ctx context.Context, owner string, in Import) (items []Item, places []Place, err error) {
	id, err := uuid.Parse(in.ID)
	if err != nil || id.String() != in.ID {
		return nil, nil, ErrInvalid
	}
	if err := in.check(); err != nil {
		return nil, nil, err
	}
	for _, row := range in.Rows {
		if !row.answered() {
			return nil, nil, ErrInvalid
		}
	}
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		have, err := loadShelf(ctx, tx, owner)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(in.Rows, func(row ImportRow) bool { return !have.landed(id, row, in.keysOf(row)) }) {
			items, places = have.items, have.places
			return nil // this save already landed
		}
		for _, row := range in.Rows {
			if !reflect.DeepEqual(have.outcome(row, in.keysOf(row)), *row.Expect) {
				return ErrChanged
			}
		}
		if err := s.write(ctx, tx, owner, id, in, have); err != nil {
			return err
		}
		if items, err = load(ctx, tx, owner, ""); err != nil {
			return err
		}
		places, err = loadPlaces(ctx, tx, owner, "")
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	return items, places, nil
}

func (in Import) check() error {
	if len(in.Lists) == 0 || len(in.Lists) > MaxImportLists || len(in.Rows) == 0 || len(in.Rows) > MaxImportRows {
		return ErrInvalid
	}
	for _, name := range in.Lists {
		if _, err := cleanLine(name, MaxCollectionName); err != nil {
			return err
		}
	}
	seen := make(map[string]bool, len(in.Rows))
	for _, row := range in.Rows {
		if row.URL == "" || seen[row.URL] || len(row.Lists) == 0 {
			return ErrInvalid
		}
		seen[row.URL] = true
		last := -1
		for _, list := range row.Lists {
			if list <= last || list >= len(in.Lists) {
				return ErrInvalid
			}
			last = list
		}
	}
	return nil
}

// answered reports whether a row of a save says what to do with it.
func (r ImportRow) answered() bool {
	if r.Expect == nil {
		return false
	}
	switch r.Expect.Do {
	case doNew, doPlace, doLink:
		return r.Same == "" && !r.Another
	case doAsk:
		if r.Another {
			return r.Same == "" && r.Expect.Why == ""
		}
		return slices.ContainsFunc(r.Expect.Offers, func(offer Offer) bool { return offer.Place == r.Same })
	}
	return false
}

// makesPlace reports whether saving the row adds a place.
func (r ImportRow) makesPlace() bool { return r.Expect.Do == doNew || r.Another }

// keysOf returns the collections the row is for, each once.
func (in Import) keysOf(row ImportRow) []string {
	keys := make([]string, 0, len(row.Lists))
	for _, list := range row.Lists {
		if key := nameKey(strings.TrimSpace(in.Lists[list])); !slices.Contains(keys, key) {
			keys = append(keys, key)
		}
	}
	return keys
}

// placeID is the id of the new place this import makes of an address.
func placeID(id uuid.UUID, address string) string { return uuid.NewSHA1(id, []byte(address)).String() }

// shelf is the owner's library, found by what a row can say.
type shelf struct {
	items    []Item
	places   []Place
	links    map[string]*Item    // by address
	byID     map[string]*Place   // by the place's id
	leads    map[string]*Place   // by its destination's address
	holders  map[string][]*Place // by the address of one of its other links
	names    map[string][]*Place
	features map[string][]*Place
}

func loadShelf(ctx context.Context, tx *sql.Tx, owner string) (*shelf, error) {
	items, err := load(ctx, tx, owner, "")
	if err != nil {
		return nil, err
	}
	places, err := loadPlaces(ctx, tx, owner, "")
	if err != nil {
		return nil, err
	}
	have := &shelf{items: items, places: places, links: map[string]*Item{}, byID: map[string]*Place{},
		leads: map[string]*Place{}, holders: map[string][]*Place{}, names: map[string][]*Place{}, features: map[string][]*Place{}}
	address := map[string]string{}
	for i := range items {
		have.links[items[i].URL] = &items[i]
		address[items[i].ID] = items[i].URL
	}
	for i := range places {
		place := &places[i]
		have.byID[place.ID] = place
		name := placeKey(place.Name)
		have.names[name] = append(have.names[name], place)
		if place.Destination != "" {
			have.leads[address[place.Destination]] = place
		}
		for _, link := range place.Posts {
			have.holders[address[link]] = append(have.holders[address[link]], place)
		}
		for _, link := range place.links() {
			if feature := featureOf(address[link]); feature != "" && !slices.Contains(have.features[feature], place) {
				have.features[feature] = append(have.features[feature], place)
			}
		}
	}
	return have, nil
}

func placeKey(name string) string { return nameKey(strings.Join(strings.Fields(name), " ")) }

func inAll(collections []Collection, keys []string) bool {
	return missing(collections, keys) == 0
}

func missing(collections []Collection, keys []string) (count int) {
	for _, key := range keys {
		if !slices.ContainsFunc(collections, func(c Collection) bool { return nameKey(c.Name) == key }) {
			count++
		}
	}
	return count
}

func fits(collections []Collection, keys []string) bool {
	return len(collections)+missing(collections, keys) <= MaxCollectionsPerLink
}

// outcome is the one rule for what a row does. Only the identical address joins
// a row to a place. A weaker likeness is a question, and Ori leaves the answer
// to the person.
func (l *shelf) outcome(row ImportRow, keys []string) Outcome {
	host, err := CheckAddress(row.URL)
	switch {
	case errors.Is(err, ErrInvalid):
		return Outcome{Do: doOut, Why: whyLong}
	case err != nil:
		return Outcome{Do: doOut, Why: whyUnsafe}
	}
	saved := l.links[row.URL]
	title, _, titleErr := cleanText(row.Title, "")
	_, _, noteErr := cleanText("", row.Note)
	text := ""
	if titleErr != nil {
		text = whyName
	} else if noteErr != nil {
		text = whyNote
	}

	// A place may lead to any link the person gave it, not only to Google Maps.
	if place := l.leads[row.URL]; place != nil {
		switch {
		case inAll(place.Collections, keys):
			return Outcome{Do: doDone, Place: place.ID, Saved: true}
		case !fits(place.Collections, keys):
			return Outcome{Do: doOut, Why: whyFull, Place: place.ID, Saved: true}
		}
		return Outcome{Do: doPlace, Place: place.ID, Saved: true}
	}
	if !isMapsLink(row.URL, host) {
		switch {
		case saved != nil && inAll(saved.Collections, keys):
			return Outcome{Do: doDone, Saved: true}
		case saved != nil && !fits(saved.Collections, keys), !fits(nil, keys):
			return Outcome{Do: doOut, Why: whyFull, Saved: saved != nil}
		case saved == nil && text != "":
			return Outcome{Do: doOut, Why: text}
		}
		return Outcome{Do: doLink, Saved: saved != nil}
	}

	if holders := l.holders[row.URL]; len(holders) > 0 {
		for _, place := range holders {
			if inAll(place.Collections, keys) {
				return Outcome{Do: doDone, Place: place.ID, Saved: true}
			}
		}
		return ask(Outcome{Why: whyHeld, Saved: true}, holders, whyHeld)
	}
	out := Outcome{Saved: saved != nil}
	if feature := featureOf(row.URL); feature != "" {
		out = ask(out, l.features[feature], whyFeature)
	}
	if title != "" {
		out = ask(out, l.names[placeKey(title)], whyName)
	}
	switch {
	case text != "":
		return Outcome{Do: doOut, Why: text, Saved: saved != nil}
	case !fits(nil, keys):
		return Outcome{Do: doOut, Why: whyFull, Saved: saved != nil}
	case title == "" && len(out.Offers) == 0:
		return Outcome{Do: doOut, Why: whyNoName, Saved: saved != nil}
	case title == "":
		out.Why = whyNoName
	case len(out.Offers) == 0:
		out.Do = doNew
	}
	return out
}

// ask adds places to a question, each once and with its first reason.
func ask(out Outcome, places []*Place, why string) Outcome {
	for _, place := range places {
		if slices.ContainsFunc(out.Offers, func(offer Offer) bool { return offer.Place == place.ID }) {
			continue
		}
		if len(out.Offers) == maxOffers {
			out.More++
			continue
		}
		out.Do = doAsk
		out.Offers = append(out.Offers, Offer{Place: place.ID, Why: why, Revision: place.Revision, Destination: place.Destination})
	}
	return out
}

// landed reports whether the library already is as saving this row leaves it.
// A new place counts by the id this import gives it, or, for the same save from
// another window, by saying the same.
func (l *shelf) landed(id uuid.UUID, row ImportRow, keys []string) bool {
	lead := l.leads[row.URL]
	switch {
	case row.makesPlace():
		if l.byID[placeID(id, row.URL)] != nil {
			return true
		}
		if lead == nil {
			return false
		}
		name, _, note, err := cleanPlace(row.Title, "", row.Note)
		return err == nil && lead.Name == name && lead.Note == note && inAll(lead.Collections, keys)
	case row.Expect.Do == doPlace:
		return lead != nil && lead.ID == row.Expect.Place && inAll(lead.Collections, keys)
	case row.Expect.Do == doAsk:
		place := l.byID[row.Same]
		return place != nil && (lead == place || slices.Contains(l.holders[row.URL], place)) && inAll(place.Collections, keys)
	}
	saved := l.links[row.URL]
	return saved != nil && inAll(saved.Collections, keys)
}

// write saves rows whose outcomes were just checked against have.
func (s *Store) write(ctx context.Context, tx *sql.Tx, owner string, id uuid.UUID, in Import, have *shelf) error {
	newPlaces, newLinks := 0, 0
	for _, row := range in.Rows {
		if row.makesPlace() {
			newPlaces++
		}
		if have.links[row.URL] == nil {
			newLinks++
		}
	}
	if len(have.places)+newPlaces > s.placeLimit || len(have.items)+newLinks > s.limit {
		return ErrLimit
	}
	collections := make([]string, len(in.Lists))
	for _, row := range in.Rows {
		for _, list := range row.Lists {
			if collections[list] != "" {
				continue
			}
			var err error
			if collections[list], err = collectionNamed(ctx, tx, owner, strings.TrimSpace(in.Lists[list])); err != nil {
				return err
			}
		}
	}
	now := time.Now().UnixMilli()
	// The newest is shown first, so the last row goes in first. But of two rows
	// that are one place the person has, the first is where it leads.
	order := make([]ImportRow, 0, len(in.Rows))
	for _, row := range in.Rows {
		if row.Same != "" {
			order = append(order, row)
		}
	}
	for _, row := range slices.Backward(in.Rows) {
		if row.Same == "" {
			order = append(order, row)
		}
	}
	for _, row := range order {
		title, note, err := cleanText(row.Title, row.Note)
		if err != nil {
			title, note = "", "" // a row that adds to what is there: its text is not kept
		}
		var link string
		if saved := have.links[row.URL]; saved != nil {
			link = saved.ID
		} else {
			link = uuid.NewString()
			about := ""
			if row.Expect.Do == doLink {
				about = note
			}
			if err := putLink(ctx, tx, owner, link, row.URL, title, about, MarkSaved, now); err != nil {
				return err
			}
		}
		table, holder := "saved_place_members", ""
		switch {
		case row.makesPlace():
			holder = placeID(id, row.URL)
			if err := putPlace(ctx, tx, owner, holder, title, "", note, now); err != nil {
				return err
			}
			if err := attach(ctx, tx, owner, holder, link, destination); err != nil {
				return taken(err)
			}
		case row.Expect.Do == doPlace:
			holder = row.Expect.Place
		case row.Expect.Do == doAsk:
			holder = row.Same
			place := have.byID[holder]
			// A place that leads nowhere yet gets somewhere to lead. A link it
			// already has keeps its role.
			if role := post; !slices.Contains(place.Posts, link) {
				if place.Destination == "" {
					role, place.Destination = destination, link
				}
				if err := attach(ctx, tx, owner, holder, link, role); err != nil {
					return taken(err)
				}
			}
		default:
			table, holder = "saved_link_members", link
		}
		for _, list := range row.Lists {
			if err := addMember(ctx, tx, table, owner, holder, collections[list]); err != nil {
				return err
			}
		}
		if table == "saved_place_members" {
			if err := checkMembers(ctx, tx, owner, holder); err != nil {
				return err
			}
		}
	}
	return nil
}

// taken turns a destination that is on another place after all into a change.
func taken(err error) error {
	var other *TakenError
	if errors.As(err, &other) {
		return ErrChanged
	}
	return err
}

func addMember(ctx context.Context, tx *sql.Tx, table, owner, holder, collection string) error {
	statement := `INSERT OR IGNORE INTO saved_place_members(owner_id,place_id,collection_id) VALUES(?,?,?)`
	if table == "saved_link_members" {
		statement = `INSERT OR IGNORE INTO saved_link_members(owner_id,link_id,collection_id) VALUES(?,?,?)`
	}
	_, err := tx.ExecContext(ctx, statement, owner, holder, collection)
	return err
}
