package projectlibrary

import (
	"path"
	"path/filepath"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// FilesMarks are optional annotations, never directory entries or grants. A
// client can display one only on a row returned by the ordinary Files read.
type FilesMarks struct {
	Projects map[string]string `json:"projects"` // opaque listing stamp -> saved entry ID
	Songs    map[string]string `json:"songs"`    // song workspace -> authoritative project link
	Feeds    map[string]string `json:"feeds"`    // fed station -> its anchor link
	CanSetUp bool              `json:"can_set_up"`
	// Values are the song rows' saved numbers, for a Home whose Files tab is a
	// declared file tree (ReadFilesMarksWithValues). Nil otherwise.
	Values *FilesValues `json:"values,omitempty"`
}

// FilesValues are annotations too: each is keyed exactly as a mark above keys
// its row, so a value can land only on a row the ordinary Files read returned
// and the marks already name. Projects is keyed by the saved entry ID of a
// "not set up" row (a non-empty value of FilesMarks.Projects), Songs by the
// song workspace of an "on the map" row (a key of FilesMarks.Songs).
type FilesValues struct {
	Projects map[string]RowValues `json:"projects"`
	Songs    map[string]RowValues `json:"songs"`
	// Folders is, per fed station, the newest save among the marked songs
	// inside each folder of its approved folder at any depth, keyed by the
	// folder's path relative to that folder, as the station's own Files
	// listing names it. A tree sorted by last save orders folders by it
	// (home-song-tree R17); the folder row itself still shows no date. Like the
	// marks, it only annotates rows the ordinary Files read returned.
	Folders map[string]map[string]time.Time `json:"folders"`
}

// RowValues are one song row's numbers: the same last save and facts its
// search row carries (savedValues), so the facts are absent while the Home's
// song-details switch is off. An empty RowValues is a song with nothing known.
// EntryID and Format let the row open its song in the Home's app; the open
// action repeats every check.
type RowValues struct {
	EntryID     string     `json:"entry_id"`
	Format      string     `json:"format,omitempty"`
	LastSavedAt *time.Time `json:"last_saved_at,omitempty"`
	Facts       *SongFacts `json:"facts,omitempty"`
}

func (s *Store) ReadFilesMarks(scope Scope, home *workspace.Workspace) (FilesMarks, error) {
	return s.readFilesMarks(scope, home, false)
}

// ReadFilesMarksWithValues is ReadFilesMarks with each marked song row's
// saved numbers, read from the same decoded library in the same pass. The
// caller decides that the Home's Files tab is a declared tree.
func (s *Store) ReadFilesMarksWithValues(scope Scope, home *workspace.Workspace) (FilesMarks, error) {
	return s.readFilesMarks(scope, home, true)
}

func (s *Store) readFilesMarks(scope Scope, home *workspace.Workspace, withValues bool) (FilesMarks, error) {
	view := FilesMarks{Projects: map[string]string{}, Songs: map[string]string{}, Feeds: map[string]string{}}
	if withValues {
		view.Values = &FilesValues{Projects: map[string]RowValues{}, Songs: map[string]RowValues{}, Folders: map[string]map[string]time.Time{}}
	}
	state, err := s.home(scope, home)
	if err != nil {
		return view, err
	}
	members, err := workspace.GroupDescendants(s.workspaces, scope.OwnerUserID, scope.HomeID)
	if err != nil {
		return view, err
	}
	// Same fed stations as the map. Exact links may exist before the shelf.
	feeds := mapFolderRows(scope, members, state).Folders
	for _, feed := range feeds {
		view.Feeds[feed.WorkspaceID] = members[feed.WorkspaceID].AnchorDirectoryReferenceID()
	}
	if len(feeds) == 0 {
		return view, nil
	}
	for _, id := range state.LinkedProjectIDs {
		member := members[id]
		if member == nil {
			continue
		}
		_, ref, _, _, err := s.exactLinkedChild(scope, state, id)
		if err != nil {
			continue
		}
		view.Songs[id] = ref.ID
	}
	if len(state.ProjectLibrary) == 0 {
		return view, nil
	}
	doc, err := decodeDocument(state.ProjectLibrary, scope)
	if err != nil || !inactiveRootsValid(state, doc) {
		return view, ErrCorrupt
	}
	view.CanSetUp = s.providerWritable(scope, home)
	entries := doc.KeptEntries()
	rootFeeds := map[string]string{} // approved folder -> the fed station it is
	for _, feed := range feeds {
		for _, root := range doc.Roots {
			if root.Path != feed.anchor || root.RevokedAt != nil || slices.Contains(state.ProjectLibraryInactiveRoots, root.ID) {
				continue
			}
			rootFeeds[root.ID] = feed.WorkspaceID
			addFilesProjects(view.Projects, feed.WorkspaceID, members[feed.WorkspaceID].AnchorDirectoryReferenceID(), root, entries)
		}
	}
	if withValues {
		addFilesValues(view, scope.HomeID, doc, entries, state, rootFeeds)
	}
	return view, nil
}

// addFilesValues fills in the values of the rows the marks name, and no
// others. A song workspace that two saved entries claim gets none. Each
// valued song's newest save also dates the folders above it in its station.
func addFilesValues(view FilesMarks, homeID string, doc Document, entries []Entry, state *workspace.AssistantProgramState, rootFeeds map[string]string) {
	roots := make(map[string]Root, len(doc.Roots))
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	factsOn := state.GetSongDetailsConsent().Active()
	marked := make(map[string]bool, len(view.Projects))
	for _, entryID := range view.Projects {
		if entryID != "" {
			marked[entryID] = true
		}
	}
	claimed := map[string]int{}
	for _, entry := range entries {
		values := func() RowValues {
			observed := newestSaved(entry, roots, inactive, "")
			if observed == nil {
				return RowValues{EntryID: entry.ID}
			}
			saved := observed.FileModifiedAt.UTC()
			if feed := rootFeeds[observed.RootID]; feed != "" {
				dateFolders(view.Values.Folders, feed, observed.RelativeFolder, saved)
			}
			return RowValues{EntryID: entry.ID, Format: observed.Format, LastSavedAt: &saved, Facts: shownFacts(*observed, factsOn)}
		}
		if marked[entry.ID] {
			view.Values.Projects[entry.ID] = values()
		}
		if link := entry.Link; link != nil && view.Songs[link.WorkspaceID] != "" &&
			link.LinkID == workspace.AssistantProjectLinkID(homeID, link.WorkspaceID) {
			if claimed[link.WorkspaceID]++; claimed[link.WorkspaceID] == 1 {
				view.Values.Songs[link.WorkspaceID] = values()
			} else {
				delete(view.Values.Songs, link.WorkspaceID)
			}
		}
	}
}

// dateFolders records saved as the newest save of every folder above the song
// folder rel in the station feed, not the song folder itself.
func dateFolders(folders map[string]map[string]time.Time, feed, rel string, saved time.Time) {
	rel = filepath.ToSlash(rel)
	if clean, err := workspace.ContainedRelativePath(rel); err != nil || clean != rel {
		return
	}
	for parent := path.Dir(rel); parent != "." && parent != "/" && parent != ""; parent = path.Dir(parent) {
		if folders[feed] == nil {
			folders[feed] = map[string]time.Time{}
		}
		if newest, ok := folders[feed][parent]; !ok || saved.After(newest) {
			folders[feed][parent] = saved
		}
	}
}

func addFilesProjects(marks map[string]string, owner, link string, root Root, entries []Entry) {
	for _, entry := range entries {
		for _, obs := range entry.Observations {
			rel := filepath.ToSlash(obs.RelativeFolder)
			if obs.RootID != root.ID || (obs.Availability != "available" && obs.Availability != "ambiguous") {
				continue
			}
			if clean, err := workspace.ContainedRelativePath(rel); err != nil || clean != rel {
				continue
			}
			stamp := directoryid.ListingStamp(owner, link, rel, root.FileIdentity, obs.FileIdentity)
			if stamp == "" {
				continue
			}
			// Conflicting records or an existing link are not a setup target.
			if old, ok := marks[stamp]; entry.Link != nil || (ok && old != entry.ID) {
				marks[stamp] = ""
			} else {
				marks[stamp] = entry.ID
			}
		}
	}
}
