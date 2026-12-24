package savedlinks

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
)

// Pages a person handed over as theirs. A record says which page it was and
// when Ori read it, and holds nothing that a site sent. Only Keep makes one.
// Nothing ties a save to the page it was kept from.

const (
	// MaxPages bounds one owner's list, which Home loads whole.
	MaxPages = 200
	// MaxKeep is the most entries of a page that one press keeps.
	MaxKeep = 100
)

// Page is one page handed over. ReadAt is the read that the person last kept
// something from, so a read that kept nothing does not move it.
type Page struct {
	ID     string    `json:"id"`
	URL    string    `json:"url"`
	Host   string    `json:"host"`
	ReadAt time.Time `json:"read_at"`
}

// Library is everything one owner has in Saved and My Places, at one moment.
type Library struct {
	Items  []Item  `json:"items"`
	Places []Place `json:"places"`
	Pages  []Page  `json:"pages"`
}

// Keep is what the person ticked of one read of a page, in the feed's order.
type Keep struct {
	URL     string      `json:"url"`
	ReadAt  time.Time   `json:"read_at"`
	Entries []KeepEntry `json:"entries"`
}

type KeepEntry struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

// RoomError is the ErrLimit of a Keep. Room is how many more saves would fit.
type RoomError struct{ Room int }

func (e *RoomError) Error() string { return ErrLimit.Error() }
func (e *RoomError) Unwrap() error { return ErrLimit }

// KeepPage makes every entry a save marked made and lists the page, or does
// nothing. A link that is in Saved already stays exactly as it is, so the same
// Keep sent twice changes nothing. It returns how many saves it made.
func (s *Store) KeepPage(ctx context.Context, owner string, in Keep) (library Library, made int, err error) {
	if _, err := CheckAddress(in.URL); err != nil {
		return Library{}, 0, err
	}
	if in.ReadAt.IsZero() || len(in.Entries) == 0 || len(in.Entries) > MaxKeep {
		return Library{}, 0, ErrInvalid
	}
	entries := make([]KeepEntry, 0, len(in.Entries))
	for _, entry := range in.Entries {
		if _, err := CheckAddress(entry.URL); err != nil {
			return Library{}, 0, err
		}
		if entry.Title, _, err = cleanText(entry.Title, ""); err != nil {
			return Library{}, 0, err
		}
		if !slices.ContainsFunc(entries, func(e KeepEntry) bool { return e.URL == entry.URL }) {
			entries = append(entries, entry)
		}
	}
	now := time.Now().UnixMilli()
	read := min(in.ReadAt.UnixMilli(), now)
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		saved, err := savedAmong(ctx, tx, owner, addresses(entries))
		if err != nil {
			return err
		}
		fresh := slices.DeleteFunc(entries, func(e KeepEntry) bool { return saved[e.URL] })
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_links WHERE owner_id=?`, owner).Scan(&count); err != nil {
			return err
		}
		if len(fresh) > 0 && count+len(fresh) > s.limit {
			return &RoomError{Room: max(0, s.limit-count)}
		}
		// The newest is shown first, so the feed's first entry goes in last.
		for _, entry := range slices.Backward(fresh) {
			if err := putLink(ctx, tx, owner, uuid.NewString(), entry.URL, entry.Title, "", MarkMade, now); err != nil {
				return err
			}
		}
		if err := s.listPage(ctx, tx, owner, in.URL, read, now); err != nil {
			return err
		}
		made = len(fresh)
		library, err = loadLibrary(ctx, tx, owner)
		return err
	})
	if err != nil {
		return Library{}, 0, err
	}
	return library, made, nil
}

// listPage makes the page's one record, or moves its date on. A Keep from an
// older read, left open in another window, does not move it back.
func (s *Store) listPage(ctx context.Context, tx *sql.Tx, owner, address string, read, now int64) error {
	result, err := tx.ExecContext(ctx, `UPDATE saved_pages SET read_at_ms=MAX(read_at_ms,?) WHERE owner_id=? AND url=?`, read, owner, address)
	if err != nil {
		return err
	}
	if listed, err := result.RowsAffected(); err != nil || listed > 0 {
		return err
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_pages WHERE owner_id=?`, owner).Scan(&count); err != nil {
		return err
	}
	if count >= s.pageLimit {
		return ErrPageLimit
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO saved_pages(owner_id,id,url,read_at_ms,created_at_ms) VALUES(?,?,?,?,?)`,
		owner, uuid.NewString(), address, read, now)
	return err
}

// PageAddress returns the stored address of a page for Read again, checked again
// as Destination checks a save's.
func (s *Store) PageAddress(ctx context.Context, owner, id string) (address string, err error) {
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT url FROM saved_pages WHERE owner_id=? AND id=?`, owner, id).Scan(&address)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrPageNotFound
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

// ForgetPage takes a page off the list. The saves kept from it stay. A page that
// is not on the owner's list is ErrPageNotFound, and nothing changes.
func (s *Store) ForgetPage(ctx context.Context, owner, id string) error {
	return s.run(ctx, owner, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `DELETE FROM saved_pages WHERE owner_id=? AND id=?`, owner, id)
		if err != nil {
			return err
		}
		if gone, err := result.RowsAffected(); err != nil || gone > 0 {
			return err
		}
		return ErrPageNotFound
	})
}

// SavedAmong says which of these addresses the owner has in Saved. As in Save,
// only the identical address is the same link.
func (s *Store) SavedAmong(ctx context.Context, owner string, addresses []string) (saved map[string]bool, err error) {
	err = s.run(ctx, owner, func(tx *sql.Tx) (err error) {
		saved, err = savedAmong(ctx, tx, owner, addresses)
		return err
	})
	return saved, err
}

func savedAmong(ctx context.Context, tx *sql.Tx, owner string, addresses []string) (map[string]bool, error) {
	saved := map[string]bool{}
	find, err := tx.PrepareContext(ctx, `SELECT EXISTS(SELECT 1 FROM saved_links WHERE owner_id=? AND url=?)`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = find.Close() }()
	for _, address := range addresses {
		var is bool
		if err := find.QueryRowContext(ctx, owner, address).Scan(&is); err != nil {
			return nil, err
		}
		if is {
			saved[address] = true
		}
	}
	return saved, nil
}

func addresses(entries []KeepEntry) []string {
	out := make([]string, len(entries))
	for i, entry := range entries {
		out[i] = entry.URL
	}
	return out
}

func loadPages(ctx context.Context, tx *sql.Tx, owner string) ([]Page, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,url,read_at_ms FROM saved_pages WHERE owner_id=? ORDER BY read_at_ms DESC, rowid DESC`, owner)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	pages := []Page{}
	for rows.Next() {
		var page Page
		var read int64
		if err := rows.Scan(&page.ID, &page.URL, &read); err != nil {
			return nil, err
		}
		page.Host, _ = CheckAddress(page.URL)
		page.ReadAt = time.UnixMilli(read).UTC()
		pages = append(pages, page)
	}
	return pages, rows.Err()
}
