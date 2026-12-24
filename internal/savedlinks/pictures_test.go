package savedlinks

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
)

// noisy pictures do not compress, so a kept copy fills many database pages.
func noisy(t *testing.T, seed uint64) []byte {
	t.Helper()
	m := image.NewGray(image.Rect(0, 0, 300, 200))
	r := rand.New(rand.NewPCG(seed, 0))
	for i := range m.Pix {
		m.Pix[i] = uint8(r.Uint32())
	}
	var b bytes.Buffer
	if err := png.Encode(&b, m); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pictureRows(t *testing.T, s *Store) (n int) {
	t.Helper()
	if err := s.db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM saved_link_pictures`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestKeepAPictureReplaceItAndTakeItOff(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ori.db")
	s := openStore(t, path)
	item := mustSave(t, s, "local", Save{URL: reel, Title: "R"})
	if item.Picture != "" {
		t.Fatal("a new save has a picture")
	}
	one, two := noisy(t, 1), noisy(t, 2)
	kept, err := s.KeepPicture(t.Context(), "local", item.ID, one, "")
	if err != nil || kept.Picture == "" || kept.Revision != item.Revision {
		t.Fatalf("keep = %+v %v", kept, err)
	}
	if !s.HasPicture(t.Context(), "local", item.ID, one) || s.HasPicture(t.Context(), "local", item.ID, two) {
		t.Fatal("HasPicture does not tell this picture from another")
	}
	// Twice is harmless, whatever the page last saw.
	if again, err := s.KeepPicture(t.Context(), "local", item.ID, one, ""); err != nil || again.Picture != kept.Picture {
		t.Fatalf("again = %+v %v", again, err)
	}
	// A picture the person has not seen is not replaced.
	if now, err := s.KeepPicture(t.Context(), "local", item.ID, two, ""); !errors.Is(err, ErrChanged) || now.Picture != kept.Picture {
		t.Fatalf("stale = %+v %v", now, err)
	}
	replaced, err := s.KeepPicture(t.Context(), "local", item.ID, two, kept.Picture)
	if err != nil || replaced.Picture == kept.Picture || pictureRows(t, s) != 1 {
		t.Fatalf("replace = %+v %v", replaced, err)
	}
	if got := list(t, openStore(t, path), "local"); got[0].Picture != replaced.Picture {
		t.Fatalf("after a reopen: %+v", got)
	}
	for range 2 {
		if off, err := s.TakeOffPicture(t.Context(), "local", item.ID); err != nil || off.Picture != "" || off.Revision != item.Revision {
			t.Fatalf("take off = %+v %v", off, err)
		}
	}
	if _, err := s.Picture(t.Context(), "local", item.ID); !errors.Is(err, ErrNotFound) || pictureRows(t, s) != 0 {
		t.Fatal("the picture is still there", err)
	}
}

func TestAPictureIsItsOwnersAndOnlyAPicture(t *testing.T) {
	s := newStore(t)
	item := mustSave(t, s, "local", Save{URL: reel})
	if _, err := s.KeepPicture(t.Context(), "local", item.ID, noisy(t, 1), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Picture(t.Context(), "other", item.ID); !errors.Is(err, ErrNotFound) {
		t.Error("another owner is given it", err)
	}
	if _, err := s.TakeOffPicture(t.Context(), "other", item.ID); !errors.Is(err, ErrNotFound) {
		t.Error("another owner takes it off", err)
	}
	if _, err := s.KeepPicture(t.Context(), "other", item.ID, noisy(t, 2), ""); !errors.Is(err, ErrNotFound) {
		t.Error("another owner keeps one", err)
	}
	if _, err := s.KeepPicture(t.Context(), "local", "gone", noisy(t, 2), ""); !errors.Is(err, ErrNotFound) {
		t.Error("kept for a save that is gone", err)
	}
	for _, data := range []string{"", "<svg/>", "not a picture"} {
		if _, err := s.KeepPicture(t.Context(), "local", item.ID, []byte(data), item.Picture); !errors.Is(err, ErrInvalid) {
			t.Errorf("%q: %v", data, err)
		}
	}
	if pictureRows(t, s) != 1 {
		t.Error("a refusal wrote something")
	}
	// A copy that is not what was stored is not shown, and can be kept anew.
	now := list(t, s, "local")[0]
	if _, err := s.db.ExecContext(t.Context(), `UPDATE saved_link_pictures SET data=x'00'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Picture(t.Context(), "local", item.ID); !errors.Is(err, ErrNotFound) {
		t.Error("a damaged copy is served", err)
	}
	if s.HasPicture(t.Context(), "local", item.ID, noisy(t, 1)) {
		t.Error("a damaged copy counts as the picture")
	}
	if again, err := s.KeepPicture(t.Context(), "local", item.ID, noisy(t, 1), now.Picture); err != nil || again.Picture != now.Picture {
		t.Error("the same picture is not kept over a damaged copy", err)
	}
	if _, err := s.Picture(t.Context(), "local", item.ID); err != nil {
		t.Error("still damaged", err)
	}
}

// onDisk reports whether any file beside the database holds part of a copy.
func onDisk(t *testing.T, dir string, kept []byte) string {
	t.Helper()
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(dir, file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		for at := 2000; at+64 < len(kept); at += 2000 {
			if bytes.Contains(data, kept[at:at+64]) {
				return file.Name()
			}
		}
	}
	return ""
}

func TestARemovedPictureLeavesNothingOnDisk(t *testing.T) {
	for name, remove := range map[string]func(*Store, Item) error{
		"the save is removed": func(s *Store, item Item) error { return s.Remove(t.Context(), "local", item.ID) },
		"it is taken off": func(s *Store, item Item) error {
			_, err := s.TakeOffPicture(t.Context(), "local", item.ID)
			return err
		},
		"it is replaced": func(s *Store, item Item) error {
			_, err := s.KeepPicture(t.Context(), "local", item.ID, noisy(t, 9), item.Picture)
			return err
		},
		"app records are reset": func(s *Store, _ Item) error {
			path := s.db.Path()
			if err := s.db.Close(); err != nil {
				return err
			}
			counts, err := database.ResetAppRecords(t.Context(), path)
			if err == nil && counts["saved_link_pictures"] != 2 {
				t.Errorf("reset counted %d pictures", counts["saved_link_pictures"])
			}
			return err
		},
	} {
		dir := t.TempDir()
		s := openStore(t, filepath.Join(dir, "ori.db"))
		item := mustSave(t, s, "local", Save{URL: reel})
		stays := mustSave(t, s, "local", Save{URL: "https://example.com/"})
		var err error
		if item, err = s.KeepPicture(t.Context(), "local", item.ID, noisy(t, 1), ""); err != nil {
			t.Fatal(err)
		}
		if _, err = s.KeepPicture(t.Context(), "local", stays.ID, noisy(t, 2), ""); err != nil {
			t.Fatal(err)
		}
		kept, err := s.Picture(t.Context(), "local", item.ID)
		if err != nil || len(kept) < 8000 {
			t.Fatal(len(kept), err)
		}
		if onDisk(t, dir, kept) == "" {
			t.Fatal("the check finds no copy that is there")
		}
		if err := remove(s, item); err != nil {
			t.Fatal(name, err)
		}
		if file := onDisk(t, dir, kept); file != "" {
			t.Errorf("%s: a copy is still in %s", name, file)
		}
		if strings.HasPrefix(name, "app") {
			continue
		}
		if other, err := s.Picture(t.Context(), "local", stays.ID); err != nil || len(other) == 0 {
			t.Errorf("%s: another save lost its picture: %v", name, err)
		}
	}
}

func TestARemovalThatFailsLeavesTheSaveAndItsPicture(t *testing.T) {
	s := newStore(t)
	item := mustSave(t, s, "local", Save{URL: reel})
	if _, err := s.KeepPicture(t.Context(), "local", item.ID, noisy(t, 1), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(t.Context(), `CREATE TRIGGER stop BEFORE DELETE ON saved_links BEGIN SELECT RAISE(ABORT,'stop'); END`); err != nil {
		t.Fatal(err)
	}
	if err := s.Remove(t.Context(), "local", item.ID); err == nil {
		t.Fatal("the removal did not fail")
	}
	if _, err := s.Picture(t.Context(), "local", item.ID); err != nil || len(list(t, s, "local")) != 1 {
		t.Fatal("a failed removal took the picture", err)
	}
}
