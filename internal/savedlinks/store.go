package savedlinks

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/publicread"
)

const (
	MaxTitle              = 200
	MaxNote               = 4000
	MaxCollectionName     = 60
	MaxCollectionsPerLink = 20
	// MaxLinks bounds one owner's library, which Home loads whole to search it
	// on this device.
	MaxLinks = 5000
)

var (
	ErrUnsafeAddress = errors.New("address cannot be kept or opened")
	ErrInvalid       = errors.New("invalid saved link")
	ErrNotFound      = errors.New("saved link not found")
	ErrPlaceNotFound = errors.New("saved place not found")
	ErrNoDestination = errors.New("saved place has no destination")
	ErrChanged       = errors.New("saved link changed")
	ErrLimit         = errors.New("saved link limit reached")
	ErrPageNotFound  = errors.New("saved page not found")
	ErrPageLimit     = errors.New("saved page limit reached")
	ErrUnavailable   = errors.New("saved links unavailable")
)

// Mark says how a save is the person's. It is set when the save is made and
// nothing changes it.
type Mark string

const (
	MarkMade  Mark = "made"  // kept from a page they handed over as theirs
	MarkSaved Mark = "saved" // every other way
	MarkLiked Mark = "liked" // kept from a file of their likes
)

type Collection struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Item is one saved link. Host is empty and Openable false when the stored
// address no longer passes CheckAddress: it is shown, but never handed over.
// Readable says whether Fill in details could contact it: Ori keeps and opens
// some addresses, such as very long ones, that it will not send itself. Picture
// is the version of the kept picture, or empty: never the picture itself. LikedAt
// is only on a like, and only when its day is known.
type Item struct {
	ID          string       `json:"id"`
	URL         string       `json:"url"`
	Host        string       `json:"host"`
	Openable    bool         `json:"openable"`
	Readable    bool         `json:"readable"`
	Title       string       `json:"title"`
	Note        string       `json:"note"`
	Pinned      bool         `json:"pinned"`
	Mark        Mark         `json:"mark"`
	LikedAt     *time.Time   `json:"liked_at,omitempty"`
	Picture     string       `json:"picture"`
	Revision    int64        `json:"revision"`
	CreatedAt   time.Time    `json:"created_at"`
	Collections []Collection `json:"collections"`
}

type Save struct {
	URL        string `json:"url"`
	Title      string `json:"title"`
	Note       string `json:"note"`
	Collection string `json:"collection"`
}

type Edit struct {
	Title    string `json:"title"`
	Note     string `json:"note"`
	Revision int64  `json:"revision"`
}

// Store is owner-scoped: every statement names the owner, and an id that
// belongs to someone else reads as not found.
type Store struct {
	db         *database.DB
	limit      int
	placeLimit int
	pageLimit  int
}

func NewStore(db *database.DB) *Store {
	return &Store{db: db, limit: MaxLinks, placeLimit: MaxPlaces, pageLimit: MaxPages}
}

// Save keeps a link once. When the owner already has the identical address it
// returns that item with created false and changes nothing, so a retry, a
// double click or a replay can neither duplicate a save nor undo an edit.
func (s *Store) Save(ctx context.Context, owner string, in Save) (item Item, created bool, err error) {
	if _, err := CheckAddress(in.URL); err != nil {
		return Item{}, false, err
	}
	title, note, err := cleanText(in.Title, in.Note)
	if err != nil {
		return Item{}, false, err
	}
	collection := ""
	if strings.TrimSpace(in.Collection) != "" {
		if collection, err = cleanLine(in.Collection, MaxCollectionName); err != nil {
			return Item{}, false, err
		}
	}
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		var id string
		err := tx.QueryRowContext(ctx, `SELECT id FROM saved_links WHERE owner_id=? AND url=?`, owner, in.URL).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			id, created = uuid.NewString(), true
			err = s.insert(ctx, tx, owner, id, in.URL, title, note, collection)
		}
		if err != nil {
			return err
		}
		item, err = loadOne(ctx, tx, owner, id)
		return err
	})
	if err != nil {
		return Item{}, false, err
	}
	return item, created, nil
}

func (s *Store) insert(ctx context.Context, tx *sql.Tx, owner, id, address, title, note, collection string) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_links WHERE owner_id=?`, owner).Scan(&count); err != nil {
		return err
	}
	if count >= s.limit {
		return ErrLimit
	}
	if err := putLink(ctx, tx, owner, id, address, title, note, MarkSaved, time.Now().UnixMilli()); err != nil {
		return err
	}
	if collection == "" {
		return nil
	}
	return join(ctx, tx, owner, id, collection)
}

func putLink(ctx context.Context, tx *sql.Tx, owner, id, address, title, note string, mark Mark, now int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO saved_links(owner_id,id,url,title,note,mark,revision,created_at_ms,updated_at_ms)
		VALUES(?,?,?,?,?,?,1,?,?)`, owner, id, address, title, note, mark, now, now)
	return err
}

// Edit replaces the title and note if the item is still at the revision the
// person was looking at. Otherwise it returns the current item with ErrChanged.
// Repeating an edit that already landed succeeds.
func (s *Store) Edit(ctx context.Context, owner, id string, in Edit) (Item, error) {
	title, note, err := cleanText(in.Title, in.Note)
	if err != nil {
		return Item{}, err
	}
	var item Item
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		var err error
		if item, err = loadOne(ctx, tx, owner, id); err != nil {
			return err
		}
		if item.Title == title && item.Note == note {
			return nil
		}
		if item.Revision != in.Revision {
			return ErrChanged
		}
		if _, err := tx.ExecContext(ctx, `UPDATE saved_links SET title=?, note=?, revision=revision+1, updated_at_ms=?
			WHERE owner_id=? AND id=?`, title, note, time.Now().UnixMilli(), owner, id); err != nil {
			return err
		}
		item, err = loadOne(ctx, tx, owner, id)
		return err
	})
	if err != nil && !errors.Is(err, ErrChanged) {
		return Item{}, err
	}
	return item, err
}

// AddCollection puts the item in a named collection, reusing the owner's
// collection of that name whatever its letter case. Repeating it is harmless.
func (s *Store) AddCollection(ctx context.Context, owner, id, name string) (Item, error) {
	name, err := cleanLine(name, MaxCollectionName)
	if err != nil {
		return Item{}, err
	}
	return s.change(ctx, owner, id, func(tx *sql.Tx) error { return join(ctx, tx, owner, id, name) })
}

// RemoveCollection takes the item out of one collection.
func (s *Store) RemoveCollection(ctx context.Context, owner, id, collectionID string) (Item, error) {
	return s.change(ctx, owner, id, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM saved_link_members WHERE owner_id=? AND link_id=? AND collection_id=?`,
			owner, id, collectionID); err != nil {
			return err
		}
		return dropEmptyCollections(ctx, tx, owner)
	})
}

// SetPin pins a save or takes the pin off. It never flips, so a retry or a
// second window cannot undo it. Like a place's marks it leaves the revision, so
// an edit that is open elsewhere is not refused because of a pin.
func (s *Store) SetPin(ctx context.Context, owner, id string, on bool) (Item, error) {
	return s.change(ctx, owner, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE saved_links SET pinned=?, updated_at_ms=? WHERE owner_id=? AND id=?`,
			on, time.Now().UnixMilli(), owner, id)
		return err
	})
}

// Remove deletes one saved link, with its picture, and nothing else the person
// saved. A place it was on stays, without it.
func (s *Store) Remove(ctx context.Context, owner, id string) error {
	erased := false
	err := s.run(ctx, owner, func(tx *sql.Tx) (err error) {
		if erased, err = erasePicture(ctx, tx, owner, id); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `DELETE FROM saved_links WHERE owner_id=? AND id=?`, owner, id)
		if err != nil {
			return err
		}
		removed, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if removed == 0 {
			return ErrNotFound
		}
		return dropEmptyCollections(ctx, tx, owner)
	})
	if err == nil {
		s.forget(ctx, erased)
	}
	return err
}

// Destination returns the stored address for an explicit Open, checked again
// now: the stored value may predate a rule or have been changed on disk.
func (s *Store) Destination(ctx context.Context, owner, id string) (string, error) {
	var address string
	err := s.run(ctx, owner, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT url FROM saved_links WHERE owner_id=? AND id=?`, owner, id).Scan(&address)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	})
	if err != nil {
		return "", err
	}
	if _, err := CheckAddress(address); err != nil {
		return "", err
	}
	return address, nil
}

// run is one transaction: a failed change leaves nothing behind.
func (s *Store) run(ctx context.Context, owner string, fn func(*sql.Tx) error) error {
	if s == nil || s.db == nil || owner == "" {
		return ErrUnavailable
	}
	return s.db.InTransaction(ctx, fn)
}

func (s *Store) change(ctx context.Context, owner, id string, fn func(*sql.Tx) error) (Item, error) {
	var item Item
	err := s.run(ctx, owner, func(tx *sql.Tx) error {
		if _, err := loadOne(ctx, tx, owner, id); err != nil {
			return err
		}
		if err := fn(tx); err != nil {
			return err
		}
		var err error
		item, err = loadOne(ctx, tx, owner, id)
		return err
	})
	if err != nil {
		return Item{}, err
	}
	return item, nil
}

func join(ctx context.Context, tx *sql.Tx, owner, id, name string) error {
	collection, err := collectionNamed(ctx, tx, owner, name)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO saved_link_members(owner_id,link_id,collection_id) VALUES(?,?,?)`, owner, id, collection); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_link_members WHERE owner_id=? AND link_id=?`, owner, id).Scan(&count); err != nil {
		return err
	}
	if count > MaxCollectionsPerLink {
		return ErrLimit
	}
	return nil
}

// nameKey is equal for names that differ only in letter case or width.
func nameKey(name string) string { return cases.Fold().String(norm.NFKC.String(name)) }

// collectionNamed returns the id of the owner's collection of that name, making
// it when there is none.
func collectionNamed(ctx context.Context, tx *sql.Tx, owner, name string) (id string, err error) {
	key := nameKey(name)
	if _, err := tx.ExecContext(ctx, `INSERT INTO saved_link_collections(owner_id,id,name,name_key) VALUES(?,?,?,?)
		ON CONFLICT(owner_id,name_key) DO NOTHING`, owner, uuid.NewString(), name, key); err != nil {
		return "", err
	}
	err = tx.QueryRowContext(ctx, `SELECT id FROM saved_link_collections WHERE owner_id=? AND name_key=?`, owner, key).Scan(&id)
	return id, err
}

// A collection is only a name that links and places share, so it goes with the
// last of either.
func dropEmptyCollections(ctx context.Context, tx *sql.Tx, owner string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM saved_link_collections WHERE owner_id=?
		AND id NOT IN (SELECT collection_id FROM saved_link_members WHERE owner_id=?)
		AND id NOT IN (SELECT collection_id FROM saved_place_members WHERE owner_id=?)`, owner, owner, owner)
	return err
}

func loadOne(ctx context.Context, tx *sql.Tx, owner, id string) (Item, error) {
	if id == "" {
		return Item{}, ErrNotFound
	}
	items, err := load(ctx, tx, owner, id)
	if err != nil {
		return Item{}, err
	}
	if len(items) == 0 {
		return Item{}, ErrNotFound
	}
	return items[0], nil
}

// load reads the owner's items, newest first, or only the one with the given id.
// A pin does not change this order: the page puts pinned saves ahead when it
// shows Saved, so it can take one off again without asking where it belongs.
func load(ctx context.Context, tx *sql.Tx, owner, id string) ([]Item, error) {
	rows, err := tx.QueryContext(ctx, `SELECT l.id,l.url,l.title,l.note,l.pinned,l.mark,l.liked_at_ms,COALESCE(p.version,''),l.revision,l.created_at_ms,
		COALESCE(c.id,''),COALESCE(c.name,'')
		FROM saved_links l
		LEFT JOIN saved_link_pictures p ON p.owner_id=l.owner_id AND p.link_id=l.id
		LEFT JOIN saved_link_members m ON m.owner_id=l.owner_id AND m.link_id=l.id
		LEFT JOIN saved_link_collections c ON c.owner_id=m.owner_id AND c.id=m.collection_id
		WHERE l.owner_id=? AND (?='' OR l.id=?)
		ORDER BY l.created_at_ms DESC, l.rowid DESC, c.name_key`, owner, id, id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []Item{}
	for rows.Next() {
		var item Item
		var collection Collection
		var created int64
		var likedAt sql.NullInt64
		if err := rows.Scan(&item.ID, &item.URL, &item.Title, &item.Note, &item.Pinned, &item.Mark, &likedAt, &item.Picture, &item.Revision, &created, &collection.ID, &collection.Name); err != nil {
			return nil, err
		}
		if n := len(items); n == 0 || items[n-1].ID != item.ID {
			host, err := CheckAddress(item.URL)
			item.Host, item.Openable = host, err == nil
			if item.Openable {
				_, err = publicread.ValidateURL(item.URL)
				item.Readable = err == nil
			}
			item.CreatedAt = time.UnixMilli(created).UTC()
			if likedAt.Valid {
				at := time.UnixMilli(likedAt.Int64).UTC()
				item.LikedAt = &at
			}
			item.Collections = []Collection{}
			items = append(items, item)
		}
		if collection.ID != "" {
			last := &items[len(items)-1]
			last.Collections = append(last.Collections, collection)
		}
	}
	return items, rows.Err()
}

func cleanText(title, note string) (string, string, error) {
	if strings.TrimSpace(title) == "" {
		title = ""
	} else {
		var err error
		if title, err = cleanLine(title, MaxTitle); err != nil {
			return "", "", err
		}
	}
	note = strings.ReplaceAll(note, "\r\n", "\n")
	if strings.TrimSpace(note) == "" {
		note = ""
	}
	if !utf8.ValidString(note) || utf8.RuneCountInString(note) > MaxNote ||
		strings.ContainsFunc(note, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) {
		return "", "", ErrInvalid
	}
	return title, note, nil
}

func cleanLine(text string, limit int) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > limit || strings.ContainsFunc(text, unicode.IsControl) {
		return "", ErrInvalid
	}
	return text, nil
}
