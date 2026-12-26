package projectlibrary

import (
	"errors"
	"slices"
	"time"
)

// NoteSong relates one of the Base's own notes to one of its songs, by the IDs
// of both. It is the owner's association only: it stars nothing, grants no
// access, and is never matched again by name. SongName is what the song was
// called when it was related, so the note still says what it was about once
// the song is gone.
type NoteSong struct {
	NoteID    string    `json:"note_id"`
	EntryID   string    `json:"entry_id"`
	SongName  string    `json:"song_name"`
	RelatedAt time.Time `json:"related_at"`
}

// RelatedSong is a relation as the owner reads it. EntryID is set only while
// the song is current; without it the name is history and leads nowhere.
type RelatedSong struct {
	Name    string `json:"name"`
	EntryID string `json:"entry_id,omitempty"`
}

const (
	maxNoteSongs = 2000
	// A relation is saved just before its note. One whose note is missing is
	// left alone this long, then dropped by the next relation saved.
	noteSongGrace = time.Hour
)

func noteSongsValid(list []NoteSong) bool {
	if len(list) > maxNoteSongs {
		return false
	}
	seen := make(map[string]bool, len(list))
	for _, r := range list {
		if r.NoteID == "" || seen[r.NoteID] || !validText(r.NoteID, 160) || r.EntryID == "" || !validText(r.EntryID, 160) ||
			!validText(r.SongName, 240) || r.RelatedAt.IsZero() {
			return false
		}
		seen[r.NoteID] = true
	}
	return true
}

// SetNoteSong relates a note to one current song, or to none when entryID is
// empty. notes are the IDs of the Base's notes now, to drop relations whose
// note was deleted. Like a star it changes no revision.
func (s *Store) SetNoteSong(scope Scope, noteID, entryID string, notes []string) error {
	if s == nil || noteID == "" || !validText(noteID, 160) || !validText(entryID, 160) {
		return ErrConflict
	}
	var err error
	for range starAttempts {
		if err = s.setNoteSong(scope, noteID, entryID, notes); !errors.Is(err, ErrConflict) {
			return err
		}
	}
	return err
}

func (s *Store) setNoteSong(scope Scope, noteID, entryID string, notes []string) error {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return err
	}
	name := ""
	if entryID != "" {
		entry, row, current := s.currentEntry(scope, doc, state, entryID)
		if entry == nil || !current {
			return ErrNotCurrent
		}
		name = row.Name
	}
	_, _, err = s.mutate(scope, doc.Revision, operation{key: newID(), action: "relate_note", digest: "relate_note",
		unrecorded: true, keepsRevision: true}, func(now *Document) (string, error) {
		at := s.now().UTC()
		now.NoteSongs = slices.DeleteFunc(slices.Clone(now.NoteSongs), func(r NoteSong) bool {
			return r.NoteID == noteID || (at.Sub(r.RelatedAt) > noteSongGrace && !slices.Contains(notes, r.NoteID))
		})
		if entryID != "" {
			if len(now.NoteSongs) >= maxNoteSongs {
				return "", ErrLimit
			}
			now.NoteSongs = append(now.NoteSongs, NoteSong{NoteID: noteID, EntryID: entryID, SongName: name, RelatedAt: at})
		}
		return noteID, nil
	})
	return err
}

// RelatedSongs reads the songs of the given notes. A Base with no song list
// yet has none.
func (s *Store) RelatedSongs(scope Scope, notes []string) (map[string]RelatedSong, error) {
	related := map[string]RelatedSong{}
	doc, state, err := s.readSnapshot(scope)
	if errors.Is(err, ErrNotInitialized) {
		return related, nil
	}
	if err != nil {
		return nil, err
	}
	for _, r := range doc.NoteSongs {
		if !slices.Contains(notes, r.NoteID) {
			continue
		}
		song := RelatedSong{Name: r.SongName}
		if _, row, current := s.currentEntry(scope, doc, state, r.EntryID); current {
			song = RelatedSong{Name: row.Name, EntryID: r.EntryID}
		}
		related[r.NoteID] = song
	}
	return related, nil
}
