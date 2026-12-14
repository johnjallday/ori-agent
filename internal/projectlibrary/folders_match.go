package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The folders on disk can follow the Songs list's groups (home-songs-folders).
// For one linked folder Ori draws a picture of it after the move: each loose
// song (a project folder directly inside the linked folder) goes into a folder
// for the year Group by Year shows it under, the older versions the owner
// confirmed in a review go into one folder, and every folder that already
// holds songs stays as it is. The picture is drawn from the Home's saved list
// with no model and no manager; it reads no folder and leaves no path on the
// page. Nothing moves until the owner presses, and the press names the picture
// it saw: if the saved list now draws another picture, nothing moves.

const (
	// FoldersOlderName is the one folder the confirmed older versions go into.
	FoldersOlderName = "Older versions"
	// FoldersKindYear and FoldersKindOlder are the two kinds of folder a move
	// fills.
	FoldersKindYear  = "year"
	FoldersKindOlder = "older"
	// maxFoldersMatchMoves is the most folders one move takes (2.0 b): one move
	// and its one record hold them all, so one Undo puts them all back. A
	// picture with more says which stay for a later move.
	maxFoldersMatchMoves = 500
)

// Why a loose song stays where it is.
const (
	FoldersStayAway      = "away"         // its folder was not found at the last check
	FoldersStayNoDate    = "no_save_date" // no save date, so no year
	FoldersStayPair      = "pair"         // it looks like a version of another loose folder not yet reviewed
	FoldersStayNameTaken = "name_taken"   // its year folder already holds a folder of its name
	FoldersStaySongName  = "song_named"   // a project folder already has the year folder's name
	FoldersStayLimit     = "limit"        // one move takes at most maxFoldersMatchMoves folders
	// FoldersStaySideBySide: it is one project folder of several in a folder
	// they share, so moving its folder would move the others too.
	FoldersStaySideBySide = "side_by_side"
)

// ErrFoldersPictureChanged refuses a press whose picture the saved list no
// longer draws: nothing moved, and the page shows the new picture.
var ErrFoldersPictureChanged = errors.New("the Base's list changed since the picture was drawn")

// FoldersSong is one song in the picture: the Home's own name for it.
type FoldersSong struct {
	Name  string `json:"name"`
	SetUp bool   `json:"set_up,omitempty"`
}

// FoldersDestination is one folder the move fills, with its tick.
type FoldersDestination struct {
	// ID is what a press names to untick it; opaque.
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	// New says the move makes it; otherwise it is already there.
	New bool `json:"new,omitempty"`
	// Holds is how many listed songs it already holds.
	Holds int           `json:"holds,omitempty"`
	Songs []FoldersSong `json:"songs"`
}

// FoldersFolder is a folder that holds songs and stays as it is.
type FoldersFolder struct {
	Name  string `json:"name"`
	Songs int    `json:"songs"`
}

// FoldersStay is one loose song that stays where it is, and why. Into is the
// folder it would have gone into, when it has one.
type FoldersStay struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
	Into   string `json:"into,omitempty"`
	Older  bool   `json:"older,omitempty"`
	SetUp  bool   `json:"set_up,omitempty"`
}

// FoldersPicture is one linked folder now and after the move.
type FoldersPicture struct {
	RootID string `json:"root_id"`
	Label  string `json:"label"`
	// ID names the picture: what a press says it saw.
	ID string `json:"id"`
	// ScannedAt is when the scan the picture is drawn from finished.
	ScannedAt *time.Time `json:"scanned_at,omitempty"`
	// Now: the folders that hold songs, and how many project folders sit
	// directly inside the linked folder.
	Folders []FoldersFolder `json:"folders"`
	Loose   int             `json:"loose"`
	// After: the folders the move fills, the songs that stay loose, and how
	// many folders the Home leaves out stay as they are.
	Destinations []FoldersDestination `json:"destinations"`
	Stays        []FoldersStay        `json:"stays"`
	LeftOut      int                  `json:"left_out,omitempty"`
	// Moves is how many folders move with every tick.
	Moves int `json:"moves"`
	// Pairs says loose folders that look like versions of one song stay until
	// they are reviewed.
	Pairs bool `json:"pairs,omitempty"`
}

// FoldersMove is one folder a press moves: where it is, the identity the
// Home's scan recorded for it, and the folder it goes into. Server-only.
type FoldersMove struct {
	EntryID  string
	From     string // slash form, directly inside the linked folder
	Identity string
	Into     string // the destination folder's name
	Kind     string
	Name     string
	SetUp    bool
	// Note is what the Home asks to have done with its choices for this
	// folder when it moves, given back to it with the move (FollowLinkedMove).
	Note json.RawMessage
}

// FoldersPlace is where Files reaches a linked folder: the station workspace
// whose anchor it is, that anchor link, and whether it is there now.
type FoldersPlace struct {
	WorkspaceID string
	DirID       string
	Missing     bool
	// Identity is the linked folder's identity as the Home approved it.
	Identity string
}

// FoldersPlan is what one press moves, drawn again from the saved list.
type FoldersPlan struct {
	Picture FoldersPicture
	Place   FoldersPlace
	Moves   []FoldersMove
	// RequestID is the same for the same picture and the same ticks, so a
	// second press, a second tab or a retry is answered by the first.
	RequestID string
}

// foldersRoot is one linked folder's picture with what a press needs.
type foldersRoot struct {
	picture FoldersPicture
	place   FoldersPlace
	fed     bool
	moves   map[string][]FoldersMove // by destination ID
}

// topFolder is one name directly inside the linked folder that the saved list
// knows: a project folder itself (song) or a folder above some.
type topFolder struct {
	name     string
	song     bool
	holds    int             // listed songs below it
	children map[string]bool // lower-cased names directly inside it
}

// FoldersPictures draws a picture of each connected linked folder of the Home,
// in the zone the Songs list reads its years in. It reads the saved list and
// the stations' anchors only (an existence check, as Files' marks make).
func (s *Store) FoldersPictures(scope Scope, timeZone string) ([]FoldersPicture, map[string]FoldersPlace, error) {
	roots, err := s.foldersRoots(scope, timeZone)
	if err != nil {
		return nil, nil, err
	}
	pictures := make([]FoldersPicture, 0, len(roots))
	places := map[string]FoldersPlace{}
	for _, root := range roots {
		pictures = append(pictures, root.picture)
		if root.fed {
			places[root.picture.RootID] = root.place
		}
	}
	return pictures, places, nil
}

// FoldersPlanFor draws rootID's picture again and returns what a press that
// saw pictureID, with unticked unticked, moves. A picture the saved list no
// longer draws is ErrFoldersPictureChanged; an unticked ID the picture does
// not hold is ErrConflict.
func (s *Store) FoldersPlanFor(scope Scope, rootID, timeZone, pictureID string, unticked []string) (FoldersPlan, error) {
	if rootID == "" || !validText(rootID, 160) || pictureID == "" || !validText(pictureID, 160) || len(unticked) > 64 {
		return FoldersPlan{}, ErrConflict
	}
	roots, err := s.foldersRoots(scope, timeZone)
	if err != nil {
		return FoldersPlan{}, err
	}
	for _, root := range roots {
		if root.picture.RootID != rootID {
			continue
		}
		plan := FoldersPlan{Picture: root.picture, Place: root.place}
		if !root.fed {
			return plan, ErrUnavailable
		}
		if root.picture.ID != pictureID {
			return plan, ErrFoldersPictureChanged
		}
		off := map[string]bool{}
		for _, id := range unticked {
			if off[id] || !slices.ContainsFunc(root.picture.Destinations, func(d FoldersDestination) bool { return d.ID == id }) {
				return FoldersPlan{}, ErrConflict
			}
			off[id] = true
		}
		sorted := slices.Clone(unticked)
		slices.Sort(sorted)
		for _, dest := range root.picture.Destinations {
			if !off[dest.ID] {
				plan.Moves = append(plan.Moves, root.moves[dest.ID]...)
			}
		}
		if len(plan.Moves) == 0 {
			return FoldersPlan{}, ErrConflict
		}
		sum := sha256.Sum256([]byte("folders-match\x00" + rootID + "\x00" + pictureID + "\x00" + strings.Join(sorted, "\x00")))
		plan.RequestID = "folders-match-" + hex.EncodeToString(sum[:16])
		return plan, nil
	}
	return FoldersPlan{}, ErrFoldersPictureChanged
}

// foldersRoots draws every connected linked folder's picture.
func (s *Store) foldersRoots(scope Scope, timeZone string) ([]foldersRoot, error) {
	if timeZone != "" && !timeZoneName.MatchString(timeZone) {
		return nil, ErrConflict
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return nil, err
	}
	members, err := workspace.GroupDescendants(s.workspaces, scope.OwnerUserID, scope.HomeID)
	if err != nil {
		return nil, err
	}
	feeds := map[string]FoldersPlace{}
	for _, feed := range mapFolderRows(scope, members, state).Folders {
		for _, root := range doc.Roots {
			if root.Path == feed.anchor {
				feeds[root.ID] = FoldersPlace{WorkspaceID: feed.WorkspaceID, DirID: members[feed.WorkspaceID].AnchorDirectoryReferenceID(),
					Missing: feed.Missing, Identity: root.FileIdentity}
			}
		}
	}
	linked := make(map[string]bool, len(state.LinkedProjectIDs))
	for _, id := range state.LinkedProjectIDs {
		linked[id] = true
	}
	roots := make(map[string]Root, len(doc.Roots))
	for _, root := range doc.Roots {
		roots[root.ID] = root
	}
	inactive := make(map[string]bool, len(state.ProjectLibraryInactiveRoots))
	for _, id := range state.ProjectLibraryInactiveRoots {
		inactive[id] = true
	}
	factsOn := state.GetSongDetailsConsent().Active()
	years := map[string]string{}
	for _, entry := range doc.KeptEntries() {
		row := s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, "", factsOn)
		years[entry.ID] = yearHeading(row.LastSavedAt, groupLocation(timeZone))
	}
	var out []foldersRoot
	for _, root := range usableRoots(doc, state) {
		place, fed := feeds[root.ID]
		drawn := doc.foldersPicture(root, years, timeZone)
		drawn.place, drawn.fed = place, fed && place.DirID != ""
		out = append(out, drawn)
	}
	return out, nil
}

// foldersPicture draws one linked folder's picture from the saved list. years
// holds the year heading of each kept entry.
func (d Document) foldersPicture(root Root, years map[string]string, timeZone string) foldersRoot {
	index := d.readingIndex()
	at := index.roots[root.ID]
	picture := FoldersPicture{RootID: root.ID, Label: folderRootLabel(root), Folders: []FoldersFolder{},
		Destinations: []FoldersDestination{}, Stays: []FoldersStay{}}
	drawn := foldersRoot{moves: map[string][]FoldersMove{}}
	// Every name directly inside the linked folder the saved list knows: from
	// the songs' folders, and from the newest scan of the whole folder.
	top := map[string]*topFolder{}
	know := func(rel string) *topFolder {
		first, below, nested := strings.Cut(rel, "/")
		key := strings.ToLower(first)
		folder := top[key]
		if folder == nil {
			folder = &topFolder{name: first, children: map[string]bool{}}
			top[key] = folder
		}
		if nested {
			child, _, _ := strings.Cut(below, "/")
			folder.children[strings.ToLower(child)] = true
		}
		return folder
	}
	var newest *Scan
	for i := range d.Scans {
		scan := &d.Scans[i]
		if scan.RootID != root.ID || scan.FinishedAt == nil {
			continue
		}
		if newest == nil || scan.FinishedAt.After(*newest.FinishedAt) {
			newest = scan
		}
	}
	if newest != nil {
		finished := newest.FinishedAt.UTC()
		picture.ScannedAt = &finished
	}
	// A folder the scan listed that the saved list now records at another
	// place (by identity) has moved since, by a move in Files, this one or its
	// Undo: the songs' own places are newer than the scan.
	movedSince := map[string]string{}
	for _, entry := range d.Entries {
		for _, observed := range entry.Observations {
			if observed.RootID == root.ID && observed.FileIdentity != "" {
				movedSince[observed.FileIdentity] = filepath.ToSlash(observed.RelativeFolder)
			}
		}
	}
	if whole := newestRootScan(d, root.ID); whole != nil {
		for _, known := range whole.KnownScopes {
			rel := filepath.ToSlash(known.RelativeFolder)
			if at, recorded := movedSince[known.FileIdentity]; recorded && at != rel {
				continue
			}
			if rel != "" && validBranch(rel) && strings.Count(rel, "/") <= 1 {
				know(rel)
			}
		}
	}
	// The loose candidates: each entry's observation directly inside.
	type loose struct {
		entry    int
		folder   string
		observed Observation
	}
	var candidates []loose
	var sideBySide []loose
	for i, entry := range d.Entries {
		left := index.leftOut(entry)
		for _, observed := range entry.Observations {
			if observed.RootID != root.ID {
				continue
			}
			rel := filepath.ToSlash(observed.RelativeFolder)
			if observed.Project != nil {
				// A song that is one project folder of several shares its folder
				// (the linked folder itself, or one directly inside): the folder
				// holds songs and stays, and the song says why (30).
				if !left && (rel == "" || validBranch(rel)) {
					if rel != "" {
						know(rel).holds++
					}
					if !strings.Contains(rel, "/") {
						sideBySide = append(sideBySide, loose{entry: i, folder: rel, observed: observed})
					}
				}
				continue
			}
			if rel == "" || !validBranch(rel) {
				continue
			}
			folder := know(rel)
			if !strings.Contains(rel, "/") {
				folder.song = true
				candidates = append(candidates, loose{entry: i, folder: rel, observed: observed})
			} else if !left {
				folder.holds++
			}
		}
	}
	// Loose folders that look like versions of one song, not yet reviewed.
	inPair := map[string]bool{}
	for _, pair := range d.versionPairs(root.ID, index, nil) {
		for _, member := range pair.members {
			if !strings.Contains(member.folder, "/") {
				inPair[member.folder] = true
			}
		}
	}
	dests := map[string]*FoldersDestination{}
	var order []string
	destination := func(name, kind string) *FoldersDestination {
		key := strings.ToLower(name)
		if dest := dests[key]; dest != nil {
			return dest
		}
		dest := &FoldersDestination{ID: foldersDestinationID(root.ID, name), Name: name, Kind: kind, Songs: []FoldersSong{}}
		if known := top[key]; known != nil {
			dest.Name = known.name
			dest.Holds = known.holds
		} else {
			dest.New = true
		}
		dests[key] = dest
		order = append(order, key)
		return dest
	}
	taken := map[string]map[string]bool{} // destination → lower-cased names moving in
	stay := func(c loose, reason, into string, older bool) {
		entry := d.Entries[c.entry]
		picture.Stays = append(picture.Stays, FoldersStay{Name: foldersSongName(entry, c.folder), Reason: reason, Into: into,
			Older: older, SetUp: entry.Link != nil})
	}
	for _, c := range candidates {
		entry := d.Entries[c.entry]
		picture.Loose++
		into, kind, older := "", FoldersKindYear, false
		if index.leftOut(entry) {
			ruling, ruled := at.rulings[c.folder]
			if !ruled || ruling.Verdict != VerdictLeftOut || ruling.Reason != ReasonBackup {
				// Left out for another reason: it stays, and is not a song.
				picture.Loose--
				picture.LeftOut++
				continue
			}
			into, kind, older = FoldersOlderName, FoldersKindOlder, true
		} else {
			into = years[entry.ID]
		}
		switch {
		case c.observed.Availability != "available" && c.observed.Availability != "ambiguous":
			stay(c, FoldersStayAway, "", older)
			continue
		case !older && inPair[c.folder]:
			stay(c, FoldersStayPair, "", false)
			picture.Pairs = true
			continue
		case !older && (into == "" || into == HeadingNone):
			stay(c, FoldersStayNoDate, "", false)
			continue
		}
		if known := top[strings.ToLower(into)]; known != nil && known.song {
			stay(c, FoldersStaySongName, into, older)
			continue
		}
		key := strings.ToLower(into)
		name := strings.ToLower(c.folder)
		if known := top[key]; (known != nil && known.children[name]) || taken[key][name] {
			stay(c, FoldersStayNameTaken, into, older)
			continue
		}
		if taken[key] == nil {
			taken[key] = map[string]bool{}
		}
		taken[key][name] = true
		dest := destination(into, kind)
		dest.Songs = append(dest.Songs, FoldersSong{Name: foldersSongName(entry, c.folder), SetUp: entry.Link != nil})
		drawn.moves[dest.ID] = append(drawn.moves[dest.ID], FoldersMove{EntryID: entry.ID, From: c.folder,
			Identity: c.observed.FileIdentity, Into: dest.Name, Kind: kind, Name: foldersSongName(entry, c.folder), SetUp: entry.Link != nil,
			Note: foldersMoveNote(root.ID, dest.Name, kind)})
	}
	for _, c := range sideBySide {
		entry := d.Entries[c.entry]
		name := entry.Fields.DisplayName
		if name == "" {
			name = c.observed.songName(root.Path)
		}
		// Loose only when its project sits in the linked folder itself; one in
		// a folder is counted with that folder's songs.
		if c.folder == "" {
			picture.Loose++
		}
		picture.Stays = append(picture.Stays, FoldersStay{Name: name, Reason: FoldersStaySideBySide, SetUp: entry.Link != nil})
	}
	// Years newest first, then the older versions.
	slices.SortStableFunc(order, func(a, b string) int {
		da, db := dests[a], dests[b]
		if da.Kind != db.Kind {
			if da.Kind == FoldersKindYear {
				return -1
			}
			return 1
		}
		left, _ := strconv.Atoi(da.Name)
		right, _ := strconv.Atoi(db.Name)
		return right - left
	})
	// One move holds at most maxFoldersMatchMoves folders; the rest stay for a
	// later move, and the picture says so.
	room := maxFoldersMatchMoves
	filled := map[string]bool{}
	for _, key := range order {
		dest := dests[key]
		moves := drawn.moves[dest.ID]
		sortFoldersMoves(moves, dest.Songs)
		if len(moves) > room {
			for _, move := range moves[room:] {
				picture.Stays = append(picture.Stays, FoldersStay{Name: move.Name, Reason: FoldersStayLimit, Into: dest.Name,
					Older: move.Kind == FoldersKindOlder, SetUp: move.SetUp})
			}
			moves, dest.Songs = moves[:room], dest.Songs[:room]
			drawn.moves[dest.ID] = moves
		}
		room -= len(moves)
		if len(moves) == 0 {
			continue
		}
		picture.Moves += len(moves)
		picture.Destinations = append(picture.Destinations, *dest)
		filled[key] = true
	}
	for key, folder := range top {
		if folder.song || folder.holds == 0 || filled[key] {
			continue
		}
		picture.Folders = append(picture.Folders, FoldersFolder{Name: folder.name, Songs: folder.holds})
	}
	slices.SortFunc(picture.Folders, func(a, b FoldersFolder) int { return naturalCompare(a.Name, b.Name) })
	slices.SortStableFunc(picture.Stays, func(a, b FoldersStay) int { return naturalCompare(a.Name, b.Name) })
	picture.ID = foldersPictureID(root, timeZone, picture, drawn.moves)
	drawn.picture = picture
	return drawn
}

// newestRootScan is the newest finished scan of the whole linked folder, whose
// listing names the folders directly inside it; nil when there is none.
func newestRootScan(d Document, rootID string) *Scan {
	var newest *Scan
	for i := range d.Scans {
		scan := &d.Scans[i]
		if scan.RootID == rootID && scan.Scope == "" && scan.FinishedAt != nil && (newest == nil || scan.FinishedAt.After(*newest.FinishedAt)) {
			newest = scan
		}
	}
	return newest
}

// sortFoldersMoves puts a destination's songs, and the moves beside them, in
// name order.
func sortFoldersMoves(moves []FoldersMove, songs []FoldersSong) {
	type pair struct {
		move FoldersMove
		song FoldersSong
	}
	both := make([]pair, len(moves))
	for i := range moves {
		both[i] = pair{moves[i], songs[i]}
	}
	slices.SortStableFunc(both, func(a, b pair) int {
		if c := naturalCompare(a.song.Name, b.song.Name); c != 0 {
			return c
		}
		return strings.Compare(a.move.From, b.move.From)
	})
	for i := range both {
		moves[i], songs[i] = both[i].move, both[i].song
	}
}

// foldersSongName is the Home's own name for a song, or its folder's.
func foldersSongName(entry Entry, folder string) string {
	if entry.Fields.DisplayName != "" {
		return entry.Fields.DisplayName
	}
	return folder[strings.LastIndexByte(folder, '/')+1:]
}

// foldersDestinationID names a destination by its linked folder and name.
func foldersDestinationID(rootID, name string) string {
	sum := sha256.Sum256([]byte("folders-dest\x00" + rootID + "\x00" + strings.ToLower(name)))
	return "d_" + hex.EncodeToString(sum[:])[:readingIDHexCharacters]
}

// foldersPictureID names a picture by everything a press would act on: the
// linked folder, the zone its years are read in, each folder that moves (by
// song, place and identity) and where to, and each song that stays and why.
func foldersPictureID(root Root, timeZone string, picture FoldersPicture, moves map[string][]FoldersMove) string {
	type move struct {
		Dest, Entry, From, Identity string
		New, SetUp                  bool
	}
	var rows []move
	for _, dest := range picture.Destinations {
		for _, m := range moves[dest.ID] {
			rows = append(rows, move{Dest: dest.Name, Entry: m.EntryID, From: m.From, Identity: m.Identity, New: dest.New, SetUp: m.SetUp})
		}
	}
	stays := make([]string, 0, len(picture.Stays))
	for _, s := range picture.Stays {
		stays = append(stays, s.Name+"\x00"+s.Reason+"\x00"+s.Into)
	}
	encoded, _ := json.Marshal([]any{root.ID, root.FileIdentity, root.Revision, timeZone, rows, stays})
	sum := sha256.Sum256(encoded)
	return "f_" + hex.EncodeToString(sum[:])[:24]
}
