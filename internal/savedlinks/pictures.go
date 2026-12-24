package savedlinks

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"

	"github.com/johnjallday/ori-agent/internal/picture"
)

// A save's picture is one small copy that the person kept. This package makes
// that copy itself from the bytes it is given, whoever made those, and stores
// neither them nor where they came from.

// KeepPicture gives a save its picture, or another one. Expected is the version
// the person was looking at, "" for none: when the save has a different one now,
// it returns the current item with ErrChanged. Keeping the picture it already
// has succeeds. Like a pin it leaves the revision.
func (s *Store) KeepPicture(ctx context.Context, owner, id string, data []byte, expected string) (Item, error) {
	kept, err := picture.Tile(ctx, data)
	if err != nil {
		if ctx.Err() != nil {
			return Item{}, ctx.Err()
		}
		return Item{}, ErrInvalid
	}
	version := pictureVersion(kept)
	var item Item
	erased := false
	err = s.run(ctx, owner, func(tx *sql.Tx) (err error) {
		if item, err = loadOne(ctx, tx, owner, id); err != nil {
			return err
		}
		if now, err := loadPicture(ctx, tx, owner, id); err == nil && bytes.Equal(now, kept) {
			return nil
		} else if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		if item.Picture != expected {
			return ErrChanged
		}
		if erased, err = erasePicture(ctx, tx, owner, id); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO saved_link_pictures(owner_id,link_id,version,data) VALUES(?,?,?,?)`,
			owner, id, version, kept); err != nil {
			return err
		}
		item, err = loadOne(ctx, tx, owner, id)
		return err
	})
	if errors.Is(err, ErrChanged) {
		return item, err
	}
	if err != nil {
		return Item{}, err
	}
	s.forget(ctx, erased)
	return item, nil
}

// TakeOffPicture deletes a save's picture. It never flips, and is harmless twice.
func (s *Store) TakeOffPicture(ctx context.Context, owner, id string) (Item, error) {
	erased := false
	item, err := s.change(ctx, owner, id, func(tx *sql.Tx) (err error) {
		erased, err = erasePicture(ctx, tx, owner, id)
		return err
	})
	if err == nil {
		s.forget(ctx, erased)
	}
	return item, err
}

// Picture returns a save's kept copy, a JPEG. One that is missing, or is not
// what was stored, reads as not found.
func (s *Store) Picture(ctx context.Context, owner, id string) (data []byte, err error) {
	err = s.run(ctx, owner, func(tx *sql.Tx) (err error) {
		data, err = loadPicture(ctx, tx, owner, id)
		return err
	})
	return data, err
}

// HasPicture reports whether keeping these bytes would change nothing.
func (s *Store) HasPicture(ctx context.Context, owner, id string, data []byte) bool {
	now, err := s.Picture(ctx, owner, id)
	if err != nil {
		return false
	}
	kept, err := picture.Tile(ctx, data)
	return err == nil && bytes.Equal(now, kept)
}

func loadPicture(ctx context.Context, tx *sql.Tx, owner, id string) (data []byte, err error) {
	var version string
	err = tx.QueryRowContext(ctx, `SELECT version,data FROM saved_link_pictures WHERE owner_id=? AND link_id=?`, owner, id).Scan(&version, &data)
	if errors.Is(err, sql.ErrNoRows) || err == nil && pictureVersion(data) != version {
		return nil, ErrNotFound
	}
	return data, err
}

func pictureVersion(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:16])
}

// erasePicture deletes a copy and has SQLite write zeros over it. Otherwise the
// deleted bytes stay in the database file until something else needs the room.
func erasePicture(ctx context.Context, tx *sql.Tx, owner, id string) (bool, error) {
	if _, err := tx.ExecContext(ctx, `PRAGMA secure_delete = ON`); err != nil {
		return false, err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM saved_link_pictures WHERE owner_id=? AND link_id=?`, owner, id)
	// Failing to turn it off only makes later deletes slower.
	_, _ = tx.ExecContext(ctx, `PRAGMA secure_delete = OFF`)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

// forget empties SQLite's log, which still holds a copy that was erased. The
// change itself is done: when this fails, the next checkpoint does it.
func (s *Store) forget(ctx context.Context, erased bool) {
	if erased {
		_, _ = s.db.ExecContext(context.WithoutCancel(ctx), `PRAGMA wal_checkpoint(TRUNCATE)`)
	}
}
