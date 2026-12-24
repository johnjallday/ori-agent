package savedlinks

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/google/uuid"
)

// Likes a person brought in from a file they handed over. The page reads the
// file; only the likes of the accounts they ticked arrive here. Nothing records
// that a file was read: the saves are the only trace.

// MaxLikes is the most likes that one press keeps. It is the most entries the
// page reads from one file, so one file never takes two presses.
const MaxLikes = 5000

// Like is one liked post. LikedAt is nil when the file does not say.
type Like struct {
	URL     string     `json:"url"`
	Title   string     `json:"title"`
	LikedAt *time.Time `json:"liked_at"`
}

// KeepLikes makes every like a save marked liked, or does nothing. A link that
// is in Saved already stays exactly as it is, mark included, so the same Keep
// sent twice changes nothing. It returns how many saves it made.
func (s *Store) KeepLikes(ctx context.Context, owner string, in []Like) (library Library, made int, err error) {
	if len(in) == 0 || len(in) > MaxLikes {
		return Library{}, 0, ErrInvalid
	}
	now := time.Now()
	likes := make([]Like, 0, len(in))
	links := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, like := range in {
		if _, err := CheckAddress(like.URL); err != nil {
			return Library{}, 0, err
		}
		if like.Title, _, err = cleanText(like.Title, ""); err != nil {
			return Library{}, 0, err
		}
		// A day that has not come yet, or is none, is not believed. The like is.
		if like.LikedAt != nil && (like.LikedAt.After(now) || like.LikedAt.UnixMilli() <= 0) {
			like.LikedAt = nil
		}
		if !seen[like.URL] {
			seen[like.URL] = true
			likes, links = append(likes, like), append(links, like.URL)
		}
	}
	err = s.run(ctx, owner, func(tx *sql.Tx) error {
		saved, err := savedAmong(ctx, tx, owner, links)
		if err != nil {
			return err
		}
		fresh := slices.DeleteFunc(likes, func(like Like) bool { return saved[like.URL] })
		if err := s.fits(ctx, tx, owner, len(fresh)); err != nil {
			return err
		}
		// The newest is shown first, so the file's first like goes in last.
		for _, like := range slices.Backward(fresh) {
			id := uuid.NewString()
			if err := putLink(ctx, tx, owner, id, like.URL, like.Title, "", MarkLiked, now.UnixMilli()); err != nil {
				return err
			}
			if like.LikedAt == nil {
				continue
			}
			if _, err := tx.ExecContext(ctx, `UPDATE saved_links SET liked_at_ms=? WHERE owner_id=? AND id=?`,
				like.LikedAt.UnixMilli(), owner, id); err != nil {
				return err
			}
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

// fits refuses, with the room there is, when so many more saves would pass the
// owner's limit.
func (s *Store) fits(ctx context.Context, tx *sql.Tx, owner string, more int) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM saved_links WHERE owner_id=?`, owner).Scan(&count); err != nil {
		return err
	}
	if more > 0 && count+more > s.limit {
		return &RoomError{Room: max(0, s.limit-count)}
	}
	return nil
}
