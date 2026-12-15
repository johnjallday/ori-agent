package projectlibrary

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Files song row's state (home-songs-first A10 to A12). Only an available
// song lists its folder; every state keeps the song's saved numbers.
const (
	SongAvailable    = "available"
	SongUnavailable  = "unavailable"   // its folder cannot be read now
	SongNotConnected = "not_connected" // the linked folder it came from was disconnected
	SongNotBrowsable = "not_browsable" // the Home knows the folder; nothing links it for browsing
)

// The sorts a Files song list accepts: Name and Last saved, and the sheet
// columns a declared tree can show, by the id that is also their key in the
// song's facts. The caller checks a column is shown before asking for it.
const (
	FilesSongsSortName      = "name"
	FilesSongsSortLastSaved = "last_saved"
	filesSongsSortTempo     = "tempo_bpm"
	filesSongsSortLength    = "length_seconds"
	filesSongsSortTracks    = "track_count"
	filesSongsPageSize      = 100
)

// FilesSongsSortKnown says sort is one a Files song list can order by.
func FilesSongsSortKnown(sort string) bool {
	switch sort {
	case FilesSongsSortName, FilesSongsSortLastSaved, filesSongsSortTempo, filesSongsSortLength, filesSongsSortTracks:
		return true
	}
	return false
}

// FilesSongsQuery asks for one page of one level of a Home's songs: the top
// (Group empty: the groups and the songs that have none) or one group's songs.
type FilesSongsQuery struct {
	Group     string
	Sort      string
	Direction string
	Cursor    string
}

// FilesSongsPage is one page of a Home's songs for its Files tab. Its items are
// rows, never entries or grants: a song's place is a directory reference the
// owner's ordinary Files read already accepts, and that read decides what the
// folder lists.
type FilesSongsPage struct {
	Items      []FilesSongItem `json:"items"`
	Total      int             `json:"total"`
	NextCursor string          `json:"next_cursor,omitempty"`
	Revision   int64           `json:"revision"`
}

// FilesSongItem is a group or a song, exactly one of the two.
type FilesSongItem struct {
	Group *FilesSongGroup `json:"group,omitempty"`
	Song  *FilesSong      `json:"song,omitempty"`
}

// FilesSongGroup is the group the Home already uses on the map and the shelf
// (FolderSection). FolderLabel is the linked folder's name, for two groups that
// share a name (SharedName). A group shows no numbers; LastSavedAt orders it.
type FilesSongGroup struct {
	ID          string     `json:"id"`
	Label       string     `json:"label"`
	FolderLabel string     `json:"folder_label"`
	SharedName  bool       `json:"shared_name,omitempty"`
	Songs       int        `json:"songs"`
	LastSavedAt *time.Time `json:"last_saved_at,omitempty"`
	// Folder is the group's folder in a linked folder, where a song can be
	// dropped (home-songs-move C16); DestinationSelection is the listing's own
	// selection for it, added by the Files read on the local Mac.
	Folder               *FilesSongPlace `json:"folder,omitempty"`
	DestinationSelection string          `json:"destination_selection,omitempty"`
}

// FilesSong is one kept song. Connection is the shelf's own word: connected (it
// has its workspace, WorkspaceID), catalog_only (not set up) or needs_review.
// Claimed says another saved song claims the same workspace: as before, neither
// shows values. Place is set only for an available song.
type FilesSong struct {
	EntryID     string          `json:"entry_id"`
	Name        string          `json:"name"`
	Connection  string          `json:"connection"`
	WorkspaceID string          `json:"workspace_id,omitempty"`
	Claimed     bool            `json:"claimed,omitempty"`
	State       string          `json:"state"`
	Place       *FilesSongPlace `json:"place,omitempty"`
	Values      RowValues       `json:"values"`
	// Move is where Files moves the song's folder from: its place in the
	// linked folder it was found in, set only for an available song on a Home
	// that can record the move (home-songs-move C12, C16). MoveSelection is the
	// listing's own selection for it, added by the Files read on the local Mac.
	Move          *FilesSongPlace `json:"move,omitempty"`
	MoveSelection string          `json:"move_selection,omitempty"`
	// Project marks a song that is one project folder of several side by side:
	// it is one row with no place to list, since nothing inside a project
	// folder is listed, and its folder is not moved for it.
	Project bool `json:"project,omitempty"`
	// OpenApp is the app a song on the map opens in, by the host table's name
	// and format, chosen by its own bound project file (SearchRow.OpenApp).
	OpenApp *SongApp `json:"open_app,omitempty"`
}

// FilesSongPlace is where Files lists a song's folder: a workspace's directory
// reference and a path relative to it, as the Files read names its rows.
type FilesSongPlace struct {
	WorkspaceID string `json:"workspace_id"`
	DirID       string `json:"dir_id"`
	Path        string `json:"path"`
}

type filesSongsCursor struct {
	Revision int64  `json:"revision"`
	Query    string `json:"query"`
	Offset   int    `json:"offset"`
	LastKey  string `json:"last_key"`
}

// FilesSongs reads one page of the Home's kept songs, the set the shelf counts.
// It reads the Home's saved state and the station anchors Files' marks already
// check; it never scans, opens a project file or checks a song's own folder.
func (s *Store) FilesSongs(scope Scope, home *workspace.Workspace, query FilesSongsQuery) (FilesSongsPage, error) {
	page := FilesSongsPage{Items: []FilesSongItem{}}
	if !FilesSongsSortKnown(query.Sort) || (query.Direction != "asc" && query.Direction != "desc") ||
		!validText(query.Group, 160) || len(query.Cursor) > 2048 {
		return page, ErrConflict
	}
	state, err := s.home(scope, home)
	if err != nil {
		return page, err
	}
	if len(state.ProjectLibrary) == 0 {
		return page, nil
	}
	members, err := workspace.GroupDescendants(s.workspaces, scope.OwnerUserID, scope.HomeID)
	if err != nil {
		return page, err
	}
	doc, err := decodeDocument(state.ProjectLibrary, scope)
	if err != nil || !inactiveRootsValid(state, doc) {
		return page, ErrCorrupt
	}
	items := filesSongLevel(s.filesSongRows(scope, state, members, doc, s.providerWritable(scope, home)), query.Group)
	sortFilesSongItems(items, query.Sort, query.Direction)
	return filesSongsPageOf(items, query, doc.Revision)
}

// filesSongsPageOf is one page of a sorted level. A cursor from another
// revision, query or position is refused rather than skipping or repeating a
// song; the page then reads the level again from the top.
func filesSongsPageOf(items []filesSongItem, query FilesSongsQuery, revision int64) (FilesSongsPage, error) {
	page := FilesSongsPage{Items: []FilesSongItem{}, Total: len(items), Revision: revision}
	digest := filesSongsDigest(query)
	start := 0
	if query.Cursor != "" {
		cursor, err := decodeFilesSongsCursor(query.Cursor, revision, digest)
		if err != nil || cursor.Offset < 1 || cursor.Offset > len(items) || items[cursor.Offset-1].key() != cursor.LastKey {
			return FilesSongsPage{Items: []FilesSongItem{}}, ErrConflict
		}
		start = cursor.Offset
	}
	end := min(start+filesSongsPageSize, len(items))
	for _, item := range items[start:end] {
		page.Items = append(page.Items, item.FilesSongItem)
	}
	if end < len(items) {
		encoded, err := json.Marshal(filesSongsCursor{Revision: revision, Query: digest, Offset: end, LastKey: items[end-1].key()})
		if err != nil {
			return FilesSongsPage{Items: []FilesSongItem{}}, ErrCorrupt
		}
		page.NextCursor = base64.RawURLEncoding.EncodeToString(encoded)
	}
	return page, nil
}

// filesSongRow is a song with the group it sits under (nil: none) and that
// group's folder in a linked folder, when Files can list it.
type filesSongRow struct {
	song        FilesSong
	group       *FolderSection
	groupFolder *FilesSongPlace
}

// feedPlace is the station a connected root is the anchor of.
type feedPlace struct {
	workspaceID, dirID string
	missing            bool
}

// filesSongInputs are what the song rows need from outside the document: the
// station each connected root is the anchor of, each set-up song's own linked
// folder, and the shelf's own projection of an entry (name, connection,
// availability).
type filesSongInputs struct {
	feeds    map[string]feedPlace
	songDirs map[string]string
	shelf    func(Entry, map[string]Root, map[string]bool) SearchRow
	// movable says the Home can record a move, so a song's row may offer one.
	movable bool
}

func (s *Store) filesSongRows(scope Scope, state *workspace.AssistantProgramState, members map[string]*workspace.Workspace, doc Document, movable bool) []filesSongRow {
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	linked := make(map[string]bool, len(state.LinkedProjectIDs))
	for _, id := range state.LinkedProjectIDs {
		linked[id] = true
	}
	// The same stations and anchor match as the Files marks: a connected root
	// whose path is a station's anchor is browsed through that station's link.
	feeds := map[string]feedPlace{}
	for _, feed := range mapFolderRows(scope, members, state).Folders {
		for _, root := range doc.Roots {
			if root.Path == feed.anchor && root.RevokedAt == nil && !inactive[root.ID] {
				feeds[root.ID] = feedPlace{workspaceID: feed.WorkspaceID, dirID: members[feed.WorkspaceID].AnchorDirectoryReferenceID(), missing: feed.Missing}
			}
		}
	}
	// A set-up song is browsed through its own linked folder.
	songDirs := map[string]string{}
	for _, id := range state.LinkedProjectIDs {
		if members[id] == nil {
			continue
		}
		if _, ref, _, _, err := s.exactLinkedChild(scope, state, id); err == nil {
			songDirs[id] = ref.ID
		}
	}
	factsOn := state.GetSongDetailsConsent().Active()
	return filesSongRowsFrom(doc, state, filesSongInputs{feeds: feeds, songDirs: songDirs, movable: movable,
		shelf: func(entry Entry, roots map[string]Root, inactive map[string]bool) SearchRow {
			row := []SearchRow{s.projectSearchRow(scope, entry, roots, linked, inactive, factsOn)}
			MarkSongApps(scope, row) // Files songs are the owner's own read
			return row[0]
		}})
}

func filesSongRowsFrom(doc Document, state *workspace.AssistantProgramState, in filesSongInputs) []filesSongRow {
	roots := make(map[string]Root, len(doc.Roots))
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	factsOn := state.GetSongDetailsConsent().Active()
	index := doc.readingIndex()
	rows := []filesSongRow{}
	claims := map[string]int{}
	for _, entry := range doc.KeptEntries() {
		shelf := in.shelf(entry, roots, inactive)
		song := FilesSong{EntryID: entry.ID, Name: shelf.Name, Connection: shelf.Connection, Values: RowValues{EntryID: entry.ID}}
		if shelf.Connection == "connected" && entry.Link != nil {
			song.WorkspaceID = entry.Link.WorkspaceID
			song.OpenApp = shelf.OpenApp
			claims[song.WorkspaceID]++
		}
		source := uniqueFolderSource(entry, roots, inactive, "")
		browse, missing := browsableSource(entry, roots, inactive, in.feeds)
		var place *FilesSongPlace
		if dir := in.songDirs[song.WorkspaceID]; song.WorkspaceID != "" && dir != "" {
			place = &FilesSongPlace{WorkspaceID: song.WorkspaceID, DirID: dir}
		} else if browse != nil {
			feed := in.feeds[browse.RootID]
			place = &FilesSongPlace{WorkspaceID: feed.workspaceID, DirID: feed.dirID, Path: filepath.ToSlash(browse.RelativeFolder)}
		}
		for _, observed := range entry.Observations {
			song.Project = song.Project || observed.Project != nil
		}
		switch {
		case shelf.Availability == "revoked_source":
			song.State = SongNotConnected
		case shelf.Availability == "unavailable" || missing:
			song.State = SongUnavailable
		case song.Project:
			// Its place would be inside its project folder, or the folder it
			// shares with the songs beside it: it has none.
			song.State = SongAvailable
		case place == nil:
			song.State = SongNotBrowsable
		default:
			song.State = SongAvailable
			song.Place = place
			if in.movable && browse != nil {
				feed := in.feeds[browse.RootID]
				song.Move = &FilesSongPlace{WorkspaceID: feed.workspaceID, DirID: feed.dirID, Path: filepath.ToSlash(browse.RelativeFolder)}
			}
		}
		observed := newestSaved(entry, roots, inactive, "")
		groupSource := source
		if song.State != SongAvailable && observed == nil {
			// A song that is away keeps the numbers and group it was saved with.
			observed = newestSavedAnywhere(entry)
			if groupSource == nil && !hasUsableSource(entry, roots, inactive) {
				groupSource = latestObservation(entry)
			}
		}
		if observed != nil {
			saved := observed.FileModifiedAt.UTC()
			song.Values = RowValues{EntryID: entry.ID, Format: observed.Format, LastSavedAt: &saved, Facts: shownFacts(*observed, factsOn)}
		}
		row := filesSongRow{song: song, group: sourceSection(groupSource, roots, index)}
		if row.group != nil && row.group.folder != "" {
			if feed, fed := in.feeds[row.group.rootID]; fed && feed.dirID != "" && !feed.missing {
				if clean, err := workspace.ContainedRelativePath(row.group.folder); err == nil && clean == row.group.folder {
					row.groupFolder = &FilesSongPlace{WorkspaceID: feed.workspaceID, DirID: feed.dirID, Path: row.group.folder}
				}
			}
		}
		rows = append(rows, row)
	}
	for i := range rows {
		if id := rows[i].song.WorkspaceID; id != "" && claims[id] > 1 {
			rows[i].song.Claimed = true
			rows[i].song.Values = RowValues{EntryID: rows[i].song.EntryID}
			rows[i].song.Move = nil
		}
	}
	return rows
}

// readableNow is a source a song can be read from now: available or
// ambiguous, on a connected root.
func readableNow(observed Observation, roots map[string]Root, inactive map[string]bool) bool {
	root, ok := roots[observed.RootID]
	return ok && root.RevokedAt == nil && !inactive[observed.RootID] &&
		(observed.Availability == "available" || observed.Availability == "ambiguous")
}

func hasUsableSource(entry Entry, roots map[string]Root, inactive map[string]bool) bool {
	for _, observed := range entry.Observations {
		if readableNow(observed, roots, inactive) {
			return true
		}
	}
	return false
}

// browsableSource is the usable source Files can list through a station: the
// one with the newest save among those on a station's anchor root, the first
// on a tie. missing says that station's folder is not there now.
func browsableSource(entry Entry, roots map[string]Root, inactive map[string]bool, feeds map[string]feedPlace) (*Observation, bool) {
	var chosen *Observation
	for i := range entry.Observations {
		observed := &entry.Observations[i]
		feed, fed := feeds[observed.RootID]
		if !fed || feed.dirID == "" || !readableNow(*observed, roots, inactive) {
			continue
		}
		rel := filepath.ToSlash(observed.RelativeFolder)
		if rel != "" {
			if clean, err := workspace.ContainedRelativePath(rel); err != nil || clean != rel {
				continue
			}
		}
		if chosen == nil || observed.FileModifiedAt.After(chosen.FileModifiedAt) {
			chosen = observed
		}
	}
	if chosen == nil {
		return nil, false
	}
	return chosen, feeds[chosen.RootID].missing
}

// newestSavedAnywhere is the observation with the newest save on any root, in
// any availability: the numbers an away song was last saved with.
func newestSavedAnywhere(entry Entry) *Observation {
	var newest *Observation
	for i := range entry.Observations {
		observed := &entry.Observations[i]
		if !observed.FileModifiedAt.IsZero() && (newest == nil || observed.FileModifiedAt.After(newest.FileModifiedAt)) {
			newest = observed
		}
	}
	return newest
}

// latestObservation is the most recently scanned observation, or nil.
func latestObservation(entry Entry) *Observation {
	var latest *Observation
	for i := range entry.Observations {
		observed := &entry.Observations[i]
		if latest == nil || observed.ScannedAt.After(latest.ScannedAt) {
			latest = observed
		}
	}
	return latest
}

// filesSongItem is an item with what orders it.
type filesSongItem struct {
	FilesSongItem
	name  string
	id    string
	saved *time.Time
	facts *SongFacts
}

func (i filesSongItem) key() string {
	if i.Group != nil {
		return "g:" + i.id
	}
	return "s:" + i.id
}

// filesSongLevel is one level of the list: the groups and the songs without
// one, or one group's songs. Two groups of one name each say so.
func filesSongLevel(rows []filesSongRow, group string) []filesSongItem {
	items := []filesSongItem{}
	groups := map[string]*FilesSongGroup{}
	order := []string{}
	for _, row := range rows {
		song := row.song
		if row.group == nil {
			if group == "" {
				items = append(items, filesSongItem{FilesSongItem: FilesSongItem{Song: &song}, name: song.Name, id: song.EntryID, saved: song.Values.LastSavedAt, facts: song.Values.Facts})
			}
			continue
		}
		if group != "" {
			if row.group.ID == group {
				items = append(items, filesSongItem{FilesSongItem: FilesSongItem{Song: &song}, name: song.Name, id: song.EntryID, saved: song.Values.LastSavedAt, facts: song.Values.Facts})
			}
			continue
		}
		g := groups[row.group.ID]
		if g == nil {
			g = &FilesSongGroup{ID: row.group.ID, Label: row.group.Label, FolderLabel: row.group.RootLabel}
			groups[row.group.ID] = g
			order = append(order, row.group.ID)
		}
		if g.Folder == nil && row.groupFolder != nil {
			folder := *row.groupFolder
			g.Folder = &folder
		}
		g.Songs++
		if saved := song.Values.LastSavedAt; saved != nil && (g.LastSavedAt == nil || saved.After(*g.LastSavedAt)) {
			at := *saved
			g.LastSavedAt = &at
		}
	}
	names := map[string]int{}
	for _, id := range order {
		names[strings.ToLower(groups[id].Label)]++
	}
	for _, id := range order {
		g := groups[id]
		g.SharedName = names[strings.ToLower(g.Label)] > 1
		items = append(items, filesSongItem{FilesSongItem: FilesSongItem{Group: g}, name: g.Label, id: g.ID, saved: g.LastSavedAt})
	}
	return items
}

// sortValue is an item's value in one column, or nil. A group has only a last
// save: the newest among its songs.
func (i filesSongItem) sortValue(column string) (float64, bool) {
	if column == FilesSongsSortLastSaved {
		if i.saved == nil {
			return 0, false
		}
		return float64(i.saved.UnixMilli()), true
	}
	if i.facts == nil {
		return 0, false
	}
	var value float64
	switch column {
	case filesSongsSortTempo:
		value = i.facts.TempoBPM
	case filesSongsSortLength:
		value = i.facts.LengthSeconds
	case filesSongsSortTracks:
		value = float64(i.facts.TrackCount)
	}
	return value, value > 0
}

// sortFilesSongItems orders a level as a declared tree orders a folder's rows
// (sortTreeEntries): by the column, with rows that have no value after those
// that do, in name order, in either direction; equal values in name order.
func sortFilesSongItems(items []filesSongItem, column, direction string) {
	desc := direction == "desc"
	byName := func(a, b filesSongItem) bool {
		if c := naturalCompare(a.name, b.name); c != 0 {
			return c < 0
		}
		return a.key() < b.key()
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if column == FilesSongsSortName {
			if c := naturalCompare(a.name, b.name); c != 0 {
				return (c < 0) != desc
			}
			return a.key() < b.key()
		}
		left, leftOK := a.sortValue(column)
		right, rightOK := b.sortValue(column)
		switch {
		case leftOK && rightOK && left != right:
			return (left < right) != desc
		case leftOK && !rightOK:
			return true
		case !leftOK && rightOK:
			return false
		}
		return byName(a, b)
	})
}

// naturalCompare orders names as the Files tree does in the page (numeric,
// case-insensitive): "Song 9" before "Song 10".
func naturalCompare(a, b string) int {
	for a != "" && b != "" {
		ra, sa := utf8.DecodeRuneInString(a)
		rb, sb := utf8.DecodeRuneInString(b)
		if asciiDigit(ra) && asciiDigit(rb) {
			na, restA := digitRun(a)
			nb, restB := digitRun(b)
			trimmedA, trimmedB := strings.TrimLeft(na, "0"), strings.TrimLeft(nb, "0")
			if len(trimmedA) != len(trimmedB) {
				if len(trimmedA) < len(trimmedB) {
					return -1
				}
				return 1
			}
			if c := strings.Compare(trimmedA, trimmedB); c != 0 {
				return c
			}
			a, b = restA, restB
			continue
		}
		la, lb := unicode.ToLower(ra), unicode.ToLower(rb)
		if la != lb {
			if la < lb {
				return -1
			}
			return 1
		}
		a, b = a[sa:], b[sb:]
	}
	switch {
	case a == "" && b == "":
		return 0
	case a == "":
		return -1
	}
	return 1
}

func asciiDigit(r rune) bool { return r >= '0' && r <= '9' }

func digitRun(s string) (string, string) {
	end := 0
	for end < len(s) && asciiDigit(rune(s[end])) {
		end++
	}
	return s[:end], s[end:]
}

func filesSongsDigest(query FilesSongsQuery) string {
	value := sha256.Sum256([]byte(strings.Join([]string{query.Group, query.Sort, query.Direction}, "\x00")))
	return hex.EncodeToString(value[:])
}

func decodeFilesSongsCursor(encoded string, revision int64, digest string) (filesSongsCursor, error) {
	payload, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(payload) > 1024 {
		return filesSongsCursor{}, ErrConflict
	}
	var cursor filesSongsCursor
	if err := json.Unmarshal(payload, &cursor); err != nil || cursor.Query != digest || cursor.Revision != revision {
		return filesSongsCursor{}, ErrConflict
	}
	return cursor, nil
}
