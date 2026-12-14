package projectlibrary

import (
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// FilesMarks are optional annotations, never directory entries or grants. A
// client can display one only on a row returned by the ordinary Files read.
// On a Home whose Files tab lists its songs first (FilesSongs), Files uses them
// only to leave a song's folder and workspace out of the other sections; the
// songs' numbers come with the song rows, a page at a time.
type FilesMarks struct {
	Projects map[string]string `json:"projects"` // opaque listing stamp -> saved entry ID
	Songs    map[string]string `json:"songs"`    // song workspace -> authoritative project link
	Feeds    map[string]string `json:"feeds"`    // fed station -> its anchor link
	CanSetUp bool              `json:"can_set_up"`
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
	view := FilesMarks{Projects: map[string]string{}, Songs: map[string]string{}, Feeds: map[string]string{}}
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
	for _, feed := range feeds {
		for _, root := range doc.Roots {
			if root.Path != feed.anchor || root.RevokedAt != nil || slices.Contains(state.ProjectLibraryInactiveRoots, root.ID) {
				continue
			}
			addFilesProjects(view.Projects, feed.WorkspaceID, members[feed.WorkspaceID].AnchorDirectoryReferenceID(), root, entries)
		}
	}
	return view, nil
}

func addFilesProjects(marks map[string]string, owner, link string, root Root, entries []Entry) {
	// A side-by-side song is marked on its own project folder's row, by that
	// folder's identity; the folder it sits in is no song's (requirement 29).
	stampOf := func(obs Observation) string {
		rel, identity := obs.songPath(), obs.FileIdentity
		if obs.Project != nil {
			identity = obs.Project.Identity
		}
		if obs.RootID != root.ID {
			return ""
		}
		if clean, err := workspace.ContainedRelativePath(rel); err != nil || clean != rel {
			return ""
		}
		return directoryid.ListingStamp(owner, link, rel, root.FileIdentity, identity)
	}
	for _, entry := range entries {
		for _, obs := range entry.Observations {
			stamp := stampOf(obs)
			if stamp == "" || (obs.Availability != "available" && obs.Availability != "ambiguous") {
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
	// A kept song whose last scan missed its folder is still that song's
	// folder if the same folder is listed: marked, never a setup target, and
	// never in place of a mark above. A songs-first Home leaves it out of
	// "Other folders" because the song keeps its row (home-songs-first A3).
	for _, entry := range entries {
		for _, obs := range entry.Observations {
			if stamp := stampOf(obs); stamp != "" && obs.Availability == "unavailable" {
				if _, ok := marks[stamp]; !ok {
					marks[stamp] = ""
				}
			}
		}
	}
}
