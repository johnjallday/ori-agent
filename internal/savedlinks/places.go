package savedlinks

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	MaxArea = 100
	// MaxPlaces bounds one owner's places, which Home loads whole.
	MaxPlaces        = 5000
	MaxLinksPerPlace = 100

	destination = "destination"
	post        = "post"
)

// Place is something the person named. Destination is the id of the saved link
// that leads there, or empty. Posts are the ids of its other saved links.
type Place struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	Area        string       `json:"area"`
	Note        string       `json:"note"`
	WantToGo    bool         `json:"want_to_go"`
	Visited     bool         `json:"visited"`
	Favorite    bool         `json:"favorite"`
	Revision    int64        `json:"revision"`
	CreatedAt   time.Time    `json:"created_at"`
	Destination string       `json:"destination"`
	Posts       []string     `json:"posts"`
	Collections []Collection `json:"collections"`
}

// links lists every link on the place, the destination first.
func (p Place) links() []string {
	if p.Destination == "" {
		return slices.Clone(p.Posts)
	}
	return append([]string{p.Destination}, p.Posts...)
}

// TakenError says that an address would end up on two places although it is the
// destination of one. Place is the one that has it now.
type TakenError struct{ Place Place }

func (*TakenError) Error() string { return "destination belongs to another place" }

// LinkRef names one of the owner's links: an address, saved now if it is new,
// or the id of a link already in Saved.
type LinkRef struct {
	URL    string `json:"url"`
	LinkID string `json:"link_id"`
}

func (r LinkRef) empty() bool { return r == LinkRef{} }

func (r LinkRef) check() error {
	if (r.URL == "") == (r.LinkID == "") {
		return ErrInvalid
	}
	if r.URL == "" {
		return nil
	}
	_, err := CheckAddress(r.URL)
	return err
}

// PlaceSave is a new place. The page makes ID, because two places may share
// everything else: only the id tells a retry from a second place.
type PlaceSave struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Area        string  `json:"area"`
	Note        string  `json:"note"`
	Collection  string  `json:"collection"`
	Destination LinkRef `json:"destination"`
	Post        LinkRef `json:"post"`
}

type PlaceEdit struct {
	Name     string `json:"name"`
	Area     string `json:"area"`
	Note     string `json:"note"`
	Revision int64  `json:"revision"`
}

// PlaceJoin makes two places one. The text is what the person confirmed after
// seeing both. Destination is the link they saw becoming the destination.
// KeepDestination and OtherDestination are the ones they saw on each place: a
// new destination does not raise a revision.
type PlaceJoin struct {
	PlaceEdit
	KeepDestination  string `json:"keep_destination"`
	Other            string `json:"other"`
	OtherRevision    int64  `json:"other_revision"`
	OtherDestination string `json:"other_destination"`
	Destination      string `json:"destination"`
}

// Library returns the owner's links and places as they stood at one moment.
func (s *Store) Library(ctx context.Context, owner string) (library Library, err error) {
	err = s.run(ctx, owner, func(tx *sql.Tx) (err error) {
		library, err = loadLibrary(ctx, tx, owner)
		return err
	})
	if err != nil {
		return Library{}, err
	}
	return library, nil
}

func loadLibrary(ctx context.Context, tx *sql.Tx, owner string) (library Library, err error) {
	if library.Items, err = load(ctx, tx, owner, ""); err != nil {
		return Library{}, err
	}
	if library.Places, err = loadPlaces(ctx, tx, owner, ""); err != nil {
		return Library{}, err
	}
	library.Pages, err = loadPages(ctx, tx, owner)
	return library, err
}

// CreatePlace keeps a new place with its links, all or nothing. An id that was
// already used returns that place with created false and changes nothing.
func (s *Store) CreatePlace(ctx context.Context, owner string, in PlaceSave) (place Place, links []Item, created bool, err error) {
	if id, err := uuid.Parse(in.ID); err != nil || id.String() != in.ID {
		return Place{}, nil, false, ErrInvalid
	}
	name, area, note, err := cleanPlace(in.Name, in.Area, in.Note)
	if err != nil {
		return Place{}, nil, false, err
	}
	collection := ""
	if strings.TrimSpace(in.Collection) != "" {
		if collection, err = cleanLine(in.Collection, MaxCollectionName); err != nil {
			return Place{}, nil, false, err
		}
	}
	for _, ref := range []LinkRef{in.Destination, in.Post} {
		if !ref.empty() {
			if err := ref.check(); err != nil {
				return Place{}, nil, false, err
			}
		}
	}
	place, links, err = s.withPlace(ctx, owner, in.ID, func(tx *sql.Tx) error {
		if _, err := loadPlace(ctx, tx, owner, in.ID); !errors.Is(err, ErrPlaceNotFound) {
			return err
		}
		created = true
		if err := s.insertPlace(ctx, tx, owner, in.ID, name, area, note); err != nil {
			return err
		}
		for _, link := range []struct {
			ref  LinkRef
			role string
		}{{in.Destination, destination}, {in.Post, post}} {
			if link.ref.empty() {
				continue
			}
			id, err := s.resolve(ctx, tx, owner, link.ref, name)
			if err != nil {
				return err
			}
			if err := attach(ctx, tx, owner, in.ID, id, link.role); err != nil {
				return err
			}
		}
		if collection == "" {
			return nil
		}
		return joinPlace(ctx, tx, owner, in.ID, collection)
	})
	return place, links, created && err == nil, err
}

func (s *Store) insertPlace(ctx context.Context, tx *sql.Tx, owner, id, name, area, note string) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_places WHERE owner_id=?`, owner).Scan(&count); err != nil {
		return err
	}
	if count >= s.placeLimit {
		return ErrLimit
	}
	return putPlace(ctx, tx, owner, id, name, area, note, time.Now().UnixMilli())
}

func putPlace(ctx context.Context, tx *sql.Tx, owner, id, name, area, note string, now int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO saved_places(owner_id,id,name,area,note,revision,created_at_ms,updated_at_ms)
		VALUES(?,?,?,?,?,1,?,?)`, owner, id, name, area, note, now, now)
	return err
}

// EditPlace replaces the text if the place is still at the revision the person
// was looking at, as Edit does for a link.
func (s *Store) EditPlace(ctx context.Context, owner, id string, in PlaceEdit) (Place, []Item, error) {
	name, area, note, err := cleanPlace(in.Name, in.Area, in.Note)
	if err != nil {
		return Place{}, nil, err
	}
	var current Place
	place, links, err := s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		var err error
		if current, err = loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		if current.Name == name && current.Area == area && current.Note == note {
			return nil
		}
		if current.Revision != in.Revision {
			return ErrChanged
		}
		return setText(ctx, tx, owner, id, name, area, note)
	})
	if errors.Is(err, ErrChanged) {
		return current, nil, err
	}
	return place, links, err
}

// SetMark sets one mark to a value and touches nothing else. It never flips, so
// a retry or a second window cannot undo it.
func (s *Store) SetMark(ctx context.Context, owner, id, mark string, on bool) (Place, []Item, error) {
	statement, ok := map[string]string{
		"want_to_go": `UPDATE saved_places SET want_to_go=?, updated_at_ms=? WHERE owner_id=? AND id=?`,
		"visited":    `UPDATE saved_places SET visited=?, updated_at_ms=? WHERE owner_id=? AND id=?`,
		"favorite":   `UPDATE saved_places SET favorite=?, updated_at_ms=? WHERE owner_id=? AND id=?`,
	}[mark]
	if !ok {
		return Place{}, nil, ErrInvalid
	}
	place, links, err := s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, statement, on, time.Now().UnixMilli(), owner, id)
		return err
	})
	return place, links, err
}

// SetDestination makes a link the place's destination. Expected is the
// destination the person was looking at; the one it replaces stays in Saved.
func (s *Store) SetDestination(ctx context.Context, owner, id string, ref LinkRef, expected string) (Place, []Item, error) {
	if err := ref.check(); err != nil {
		return Place{}, nil, err
	}
	var current Place
	place, links, err := s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		var err error
		if current, err = loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		link, err := s.resolve(ctx, tx, owner, ref, current.Name)
		if err != nil || current.Destination == link {
			return err
		}
		if current.Destination != expected {
			return ErrChanged
		}
		if err := detach(ctx, tx, owner, id, current.Destination); err != nil {
			return err
		}
		return attach(ctx, tx, owner, id, link, destination)
	})
	if errors.Is(err, ErrChanged) {
		return current, nil, err
	}
	return place, links, err
}

// AddPost puts a link on a place. Repeating it is harmless.
func (s *Store) AddPost(ctx context.Context, owner, id string, ref LinkRef) (Place, []Item, error) {
	if err := ref.check(); err != nil {
		return Place{}, nil, err
	}
	return s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		if _, err := loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		link, err := s.resolve(ctx, tx, owner, ref, "")
		if err != nil {
			return err
		}
		return attach(ctx, tx, owner, id, link, post)
	})
}

// Unlink takes a link off a place, whatever its role. The link stays in Saved
// as it was. Repeating it is harmless.
func (s *Store) Unlink(ctx context.Context, owner, id, link string) (Place, []Item, error) {
	return s.withPlace(ctx, owner, id, func(tx *sql.Tx) error { return detach(ctx, tx, owner, id, link) })
}

// AddPlaceCollection puts the place in one of the owner's collections, the same
// ones their links use.
func (s *Store) AddPlaceCollection(ctx context.Context, owner, id, name string) (Place, []Item, error) {
	name, err := cleanLine(name, MaxCollectionName)
	if err != nil {
		return Place{}, nil, err
	}
	place, links, err := s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		if _, err := loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		return joinPlace(ctx, tx, owner, id, name)
	})
	return place, links, err
}

// RemovePlaceCollection takes the place out of one collection.
func (s *Store) RemovePlaceCollection(ctx context.Context, owner, id, collectionID string) (Place, []Item, error) {
	place, links, err := s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM saved_place_members WHERE owner_id=? AND place_id=? AND collection_id=?`,
			owner, id, collectionID); err != nil {
			return err
		}
		return dropEmptyCollections(ctx, tx, owner)
	})
	return place, links, err
}

// RemovePlace deletes the place. Its links stay in Saved.
func (s *Store) RemovePlace(ctx context.Context, owner, id string) error {
	return s.run(ctx, owner, func(tx *sql.Tx) error {
		if _, err := loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM saved_places WHERE owner_id=? AND id=?`, owner, id); err != nil {
			return err
		}
		return dropEmptyCollections(ctx, tx, owner)
	})
}

// JoinPlaces moves everything the other place holds onto this one and removes
// the other. Links, collections and marks of both are kept. When a text or the
// destination is no longer what the person was shown, it is ErrChanged.
func (s *Store) JoinPlaces(ctx context.Context, owner, id string, in PlaceJoin) (Place, []Item, error) {
	name, area, note, err := cleanPlace(in.Name, in.Area, in.Note)
	if err != nil {
		return Place{}, nil, err
	}
	if id == in.Other {
		return Place{}, nil, ErrInvalid
	}
	return s.withPlace(ctx, owner, id, func(tx *sql.Tx) error {
		keep, err := loadPlace(ctx, tx, owner, id)
		if err != nil {
			return err
		}
		other, err := loadPlace(ctx, tx, owner, in.Other)
		if errors.Is(err, ErrPlaceNotFound) && keep.Name == name && keep.Area == area && keep.Note == note &&
			keep.Destination == in.Destination && keep.Revision == in.Revision+1 {
			return nil // this join already landed
		}
		if err != nil {
			return err
		}
		held := append(keep.links(), other.links()...)
		if keep.Revision != in.Revision || other.Revision != in.OtherRevision ||
			keep.Destination != in.KeepDestination || other.Destination != in.OtherDestination ||
			in.Destination == "" && keep.Destination+other.Destination != "" ||
			in.Destination != "" && !slices.Contains(held, in.Destination) {
			return ErrChanged
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO saved_place_members(owner_id,place_id,collection_id)
			SELECT owner_id,?,collection_id FROM saved_place_members WHERE owner_id=? AND place_id=?`, id, owner, other.ID); err != nil {
			return err
		}
		if err := checkMembers(ctx, tx, owner, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM saved_places WHERE owner_id=? AND id=?`, owner, other.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM saved_place_links WHERE owner_id=? AND place_id=?`, owner, id); err != nil {
			return err
		}
		if in.Destination != "" {
			if err := attach(ctx, tx, owner, id, in.Destination, destination); err != nil {
				return err
			}
		}
		for _, link := range held {
			if err := attach(ctx, tx, owner, id, link, post); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE saved_places SET want_to_go=?, visited=?, favorite=? WHERE owner_id=? AND id=?`,
			keep.WantToGo || other.WantToGo, keep.Visited || other.Visited, keep.Favorite || other.Favorite, owner, id); err != nil {
			return err
		}
		return setText(ctx, tx, owner, id, name, area, note)
	})
}

// SearchAddress is a Google Maps search for the place's name and area, and
// nothing else about it.
func (s *Store) SearchAddress(ctx context.Context, owner, id string) (string, error) {
	place, _, err := s.withPlace(ctx, owner, id, func(*sql.Tx) error { return nil })
	if err != nil {
		return "", err
	}
	return "https://www.google.com/maps/search/?api=1&query=" + place.words(), nil
}

// DirectionsAddress is Google's published directions form with the place's name
// and area as the destination, and nothing else: no origin, and nothing of the
// saved link. It is only for a place with a destination, so that Ori never asks
// for a route to somewhere the person has not settled.
func (s *Store) DirectionsAddress(ctx context.Context, owner, id string) (string, error) {
	place, _, err := s.withPlace(ctx, owner, id, func(*sql.Tx) error { return nil })
	if err != nil {
		return "", err
	}
	if place.Destination == "" {
		return "", ErrNoDestination
	}
	return "https://www.google.com/maps/dir/?api=1&destination=" + place.words(), nil
}

// words are what Google Maps is given to find the place by, escaped.
func (p Place) words() string {
	return url.QueryEscape(strings.TrimSpace(p.Name + " " + p.Area))
}

// withPlace makes one change and returns the place with its links afterwards.
func (s *Store) withPlace(ctx context.Context, owner, id string, fn func(*sql.Tx) error) (place Place, links []Item, err error) {
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		if err := fn(tx); err != nil {
			return err
		}
		var err error
		if place, err = loadPlace(ctx, tx, owner, id); err != nil {
			return err
		}
		links = []Item{}
		for _, link := range place.links() {
			item, err := loadOne(ctx, tx, owner, link)
			if err != nil {
				return err
			}
			links = append(links, item)
		}
		return nil
	})
	if err != nil {
		return Place{}, nil, err
	}
	return place, links, nil
}

// resolve returns the id of the owner's link. An address already in Saved is
// that same item, unchanged; a new one is saved under the given title.
func (s *Store) resolve(ctx context.Context, tx *sql.Tx, owner string, ref LinkRef, title string) (string, error) {
	if ref.LinkID != "" {
		item, err := loadOne(ctx, tx, owner, ref.LinkID)
		return item.ID, err
	}
	var id string
	err := tx.QueryRowContext(ctx, `SELECT id FROM saved_links WHERE owner_id=? AND url=?`, owner, ref.URL).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		id = uuid.NewString()
		err = s.insert(ctx, tx, owner, id, ref.URL, title, "", "")
	}
	return id, err
}

// attach puts a link on a place. A link that is already the place's destination
// stays that when it is added as a post.
func attach(ctx context.Context, tx *sql.Tx, owner, place, link, role string) error {
	var holder string
	err := tx.QueryRowContext(ctx, `SELECT place_id FROM saved_place_links
		WHERE owner_id=? AND link_id=? AND place_id<>? AND 'destination' IN (role,?) ORDER BY rowid LIMIT 1`,
		owner, link, place, role).Scan(&holder)
	if err == nil {
		taken, err := loadPlace(ctx, tx, owner, holder)
		if err != nil {
			return err
		}
		return &TakenError{Place: taken}
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var held string
	err = tx.QueryRowContext(ctx, `SELECT role FROM saved_place_links WHERE owner_id=? AND place_id=? AND link_id=?`, owner, place, link).Scan(&held)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if held == role || held == destination {
		return nil
	}
	if err := detach(ctx, tx, owner, place, link); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO saved_place_links(owner_id,place_id,link_id,role) VALUES(?,?,?,?)`, owner, place, link, role); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_place_links WHERE owner_id=? AND place_id=?`, owner, place).Scan(&count); err != nil {
		return err
	}
	if count > MaxLinksPerPlace {
		return ErrLimit
	}
	return nil
}

func detach(ctx context.Context, tx *sql.Tx, owner, place, link string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM saved_place_links WHERE owner_id=? AND place_id=? AND link_id=?`, owner, place, link)
	return err
}

func joinPlace(ctx context.Context, tx *sql.Tx, owner, id, name string) error {
	collection, err := collectionNamed(ctx, tx, owner, name)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO saved_place_members(owner_id,place_id,collection_id) VALUES(?,?,?)`, owner, id, collection); err != nil {
		return err
	}
	return checkMembers(ctx, tx, owner, id)
}

func checkMembers(ctx context.Context, tx *sql.Tx, owner, id string) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_place_members WHERE owner_id=? AND place_id=?`, owner, id).Scan(&count); err != nil {
		return err
	}
	if count > MaxCollectionsPerLink {
		return ErrLimit
	}
	return nil
}

func setText(ctx context.Context, tx *sql.Tx, owner, id, name, area, note string) error {
	_, err := tx.ExecContext(ctx, `UPDATE saved_places SET name=?, area=?, note=?, revision=revision+1, updated_at_ms=? WHERE owner_id=? AND id=?`,
		name, area, note, time.Now().UnixMilli(), owner, id)
	return err
}

func loadPlace(ctx context.Context, tx *sql.Tx, owner, id string) (Place, error) {
	if id == "" {
		return Place{}, ErrPlaceNotFound
	}
	places, err := loadPlaces(ctx, tx, owner, id)
	if err != nil {
		return Place{}, err
	}
	if len(places) == 0 {
		return Place{}, ErrPlaceNotFound
	}
	return places[0], nil
}

// loadPlaces reads the owner's places, newest first, or only the given one.
func loadPlaces(ctx context.Context, tx *sql.Tx, owner, id string) ([]Place, error) {
	places := []Place{}
	at := map[string]int{}
	err := each(ctx, tx, `SELECT id,name,area,note,want_to_go,visited,favorite,revision,created_at_ms FROM saved_places
		WHERE owner_id=? AND (?='' OR id=?) ORDER BY created_at_ms DESC, rowid DESC`, func(rows *sql.Rows) error {
		place := Place{Posts: []string{}, Collections: []Collection{}}
		var created int64
		if err := rows.Scan(&place.ID, &place.Name, &place.Area, &place.Note, &place.WantToGo, &place.Visited, &place.Favorite, &place.Revision, &created); err != nil {
			return err
		}
		place.CreatedAt = time.UnixMilli(created).UTC()
		at[place.ID] = len(places)
		places = append(places, place)
		return nil
	}, owner, id, id)
	if err != nil {
		return nil, err
	}
	err = each(ctx, tx, `SELECT place_id,link_id,role FROM saved_place_links
		WHERE owner_id=? AND (?='' OR place_id=?) ORDER BY rowid`, func(rows *sql.Rows) error {
		var holder, link, role string
		if err := rows.Scan(&holder, &link, &role); err != nil {
			return err
		}
		place := &places[at[holder]]
		if role == destination {
			place.Destination = link
		} else {
			place.Posts = append(place.Posts, link)
		}
		return nil
	}, owner, id, id)
	if err != nil {
		return nil, err
	}
	err = each(ctx, tx, `SELECT m.place_id,c.id,c.name FROM saved_place_members m
		JOIN saved_link_collections c ON c.owner_id=m.owner_id AND c.id=m.collection_id
		WHERE m.owner_id=? AND (?='' OR m.place_id=?) ORDER BY c.name_key`, func(rows *sql.Rows) error {
		var holder string
		var collection Collection
		if err := rows.Scan(&holder, &collection.ID, &collection.Name); err != nil {
			return err
		}
		place := &places[at[holder]]
		place.Collections = append(place.Collections, collection)
		return nil
	}, owner, id, id)
	if err != nil {
		return nil, err
	}
	return places, nil
}

func each(ctx context.Context, tx *sql.Tx, query string, scan func(*sql.Rows) error, args ...any) error {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

func cleanPlace(name, area, note string) (string, string, string, error) {
	name, err := cleanLine(name, MaxTitle)
	if err != nil {
		return "", "", "", err
	}
	if strings.TrimSpace(area) == "" {
		area = ""
	} else if area, err = cleanLine(area, MaxArea); err != nil {
		return "", "", "", err
	}
	if _, note, err = cleanText("", note); err != nil {
		return "", "", "", err
	}
	return name, area, note, nil
}
