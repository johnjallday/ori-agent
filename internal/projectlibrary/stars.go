package projectlibrary

import (
	"cmp"
	"errors"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A star is the owner's own mark on a song, kept by the song's ID in this Base
// (Entry.StarredAt). The shortlist is the starred songs that are current: a
// song listed only by folders the owner unlinked keeps its star as history,
// leaves the shortlist and its count. Linking that folder again is a new grant
// that lists new records, so the star does not follow. A star never opens a file or a workspace, and grants nothing.

// ErrNotCurrent refuses to star a song no linked folder or workspace holds now.
var ErrNotCurrent = errors.New("project library song has no linked source")

// starAttempts bounds the retries when another write lands first. The star is
// set to a value, so a repeat never reverses it.
const starAttempts = 4

// OverviewShortlist is the shortlist's size and the newest stars.
type OverviewShortlist struct {
	Total    int               `json:"total"`
	Projects []OverviewProject `json:"projects"`
}

const overviewShortlistRows = 5

// current reports whether the song may be picked now: a linked folder lists
// it, or its own workspace is connected (a verified link, never a saved ID).
func (e Entry) current(row SearchRow, roots map[string]Root, inactive map[string]bool) bool {
	return row.Connection == "connected" || e.onLiveRoot(roots, inactive)
}

type starredProject struct {
	project OverviewProject
	at      time.Time
}

func overviewShortlist(starred []starredProject) OverviewShortlist {
	slices.SortFunc(starred, func(a, b starredProject) int {
		return cmp.Or(b.at.Compare(a.at), compareOverviewNames(a.project, b.project))
	})
	list := OverviewShortlist{Total: len(starred), Projects: []OverviewProject{}}
	for _, s := range starred[:min(overviewShortlistRows, len(starred))] {
		list.Projects = append(list.Projects, s.project)
	}
	return list
}

// libraryPlaces are a snapshot's folders as every projection reads them.
func libraryPlaces(doc Document, state *workspace.AssistantProgramState) (roots map[string]Root, linked, inactive map[string]bool) {
	roots, linked, inactive = map[string]Root{}, map[string]bool{}, map[string]bool{}
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	for _, id := range state.LinkedProjectIDs {
		linked[id] = true
	}
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	return roots, linked, inactive
}

// currentEntry is a kept song of this snapshot and whether it is current.
func (s *Store) currentEntry(scope Scope, doc Document, state *workspace.AssistantProgramState, entryID string) (*Entry, SearchRow, bool) {
	entry := catalogEntry(doc, entryID)
	if entry == nil || doc.readingIndex().leftOut(*entry) {
		return nil, SearchRow{}, false
	}
	roots, linked, inactive := libraryPlaces(doc, state)
	row := s.projectSearchRow(scope, *entry, roots, linked, inactive, false)
	return entry, row, entry.current(row, roots, inactive)
}

// SetStar stars or unstars one song. It says what the star should be, so a
// repeated save changes nothing. The write keeps the library's revision: no
// open page, review or running listing depends on a star, and none is made
// stale by one. Any kept song may be unstarred; only a current one starred.
func (s *Store) SetStar(scope Scope, entryID string, starred bool) error {
	if s == nil || entryID == "" || !validText(entryID, 160) {
		return ErrConflict
	}
	var err error
	for range starAttempts {
		if err = s.setStar(scope, entryID, starred); !errors.Is(err, ErrConflict) {
			return err
		}
	}
	return err
}

func (s *Store) setStar(scope Scope, entryID string, starred bool) error {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return err
	}
	entry, _, current := s.currentEntry(scope, doc, state, entryID)
	if entry == nil || (starred && !current) {
		return ErrNotCurrent
	}
	action := "unstar"
	if starred {
		action = "star"
	}
	_, _, err = s.mutate(scope, doc.Revision, operation{key: newID(), action: action, digest: action,
		unrecorded: true, keepsRevision: true}, func(now *Document) (string, error) {
		entry := catalogEntry(*now, entryID)
		if entry == nil {
			return "", ErrConflict
		}
		switch {
		case !starred:
			entry.StarredAt = nil
		case entry.StarredAt == nil:
			at := s.now().UTC()
			entry.StarredAt = &at
		}
		return entryID, nil
	})
	return err
}

// shortlistTotal counts the current starred songs of the whole Base, whatever
// the page is filtered by.
func (s *Store) shortlistTotal(scope Scope, doc Document, state *workspace.AssistantProgramState) int {
	total := 0
	roots, linked, inactive := libraryPlaces(doc, state)
	for _, entry := range doc.KeptEntries() {
		if entry.StarredAt == nil {
			continue
		}
		if entry.onLiveRoot(roots, inactive) ||
			s.projectSearchRow(scope, entry, roots, linked, inactive, false).Connection == "connected" {
			total++
		}
	}
	return total
}

// ShortlistSong is an owner projection of saved metadata. No file scan,
// project context, or manager tool call is needed to prepare the choice.
type ShortlistSong struct {
	ID, Name, WorkspaceID string
	Revision              int64
	StarredAt             time.Time
}

func (s *Store) ShortlistSongs(scope Scope) ([]ShortlistSong, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return nil, err
	}
	roots, linked, inactive := libraryPlaces(doc, state)
	var songs []ShortlistSong
	for _, e := range doc.KeptEntries() {
		if e.StarredAt == nil {
			continue
		}
		row := s.projectSearchRow(scope, e, roots, linked, inactive, false)
		if e.current(row, roots, inactive) {
			song := ShortlistSong{ID: e.ID, Name: row.Name, Revision: e.Revision, StarredAt: *e.StarredAt}
			if row.Connection == "connected" && e.Link != nil {
				song.WorkspaceID = e.Link.WorkspaceID
			}
			songs = append(songs, song)
		}
	}
	slices.SortFunc(songs, func(a, b ShortlistSong) int {
		return cmp.Or(b.StarredAt.Compare(a.StarredAt), cmp.Compare(a.ID, b.ID))
	})
	return songs, nil
}
