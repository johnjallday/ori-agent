package projectlibrary

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A Home's Songs dialog can put its list under headings (home-songs-group).
// The server builds the headings from the whole filtered list, each with its
// count, and one answer carries the songs of one heading; the grouping and the
// heading are part of the query, so a page cursor carries them. Only the
// owner's own read groups (QueryFolderSections): an agent's search has no
// grouping to ask for.

const (
	// GroupYear puts each song under the year it was last saved, read in the
	// viewer's time zone (Search.TimeZone), so it sits under the year its row's
	// "Last saved" shows.
	GroupYear = "year"
	// GroupFolder puts each song under the folder Files nests it under
	// (folderHeadingSource, sourceSection): one heading per place, named as
	// Files names it.
	GroupFolder = "folder"
	// HeadingNone is the last heading: the songs with no value to group by.
	HeadingNone = "none"
	// maxThroughPages bounds a first page that runs on to show Search.Song.
	maxThroughPages = 20
)

// SearchGroup is one heading of a grouped list: its ID (what a query names as
// Heading), the words it shows and how many songs of the whole filtered list
// it holds. HeadingNone has no label: the page says what it holds.
type SearchGroup struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty"`
	Count int    `json:"count"`
	// A folder heading whose name another heading shares (SharedName) also
	// names its linked folder (FolderLabel), as Files tells them apart. A
	// folder heading's ID is opaque (FolderSection.ID); no path is sent.
	FolderLabel string `json:"folder_label,omitempty"`
	SharedName  bool   `json:"shared_name,omitempty"`
}

// headingID is what a query may name as a heading: a year, HeadingNone or a
// folder's opaque ID.
var headingID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,160}$`)

// timeZoneName is the shape of an IANA zone name, as a browser reports it
// ("Europe/Berlin", "America/Argentina/Buenos_Aires", "Etc/GMT+5", "UTC").
var timeZoneName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]{0,31}(/[A-Za-z0-9][A-Za-z0-9_+-]{0,31}){0,2}$`)

// normalizeGroup checks the grouping half of a query. A heading or a song to
// show needs a grouping; the time zone matters to the year only and is
// dropped otherwise, so it never splits two cursors of one query.
func normalizeGroup(q *Search) error {
	switch q.Group {
	case "", "none":
		q.Group = ""
	case GroupYear, GroupFolder:
	default:
		return ErrConflict
	}
	if q.Group == "" && (q.Heading != "" || q.Song != "") {
		return ErrConflict
	}
	if q.Heading != "" && !headingID.MatchString(q.Heading) {
		return ErrConflict
	}
	if q.Song != "" && !validText(q.Song, 160) {
		return ErrConflict
	}
	if q.Group != GroupYear {
		q.TimeZone = ""
	}
	if q.TimeZone != "" && !timeZoneName.MatchString(q.TimeZone) {
		return ErrConflict
	}
	return nil
}

// groupLocation is the zone a year is read in. A well-formed name this
// machine's zone data does not hold reads in UTC rather than failing the list.
func groupLocation(name string) *time.Location {
	if name == "" {
		return time.UTC
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC
	}
	return location
}

// yearHeading is the heading a save time sits under: its year in the zone, or
// HeadingNone without one.
func yearHeading(saved *time.Time, location *time.Location) string {
	if saved == nil {
		return HeadingNone
	}
	return strconv.Itoa(saved.In(location).Year())
}

// folderHeadingSource is the observation whose folder a song sits under when
// grouped by folder: the source Files groups its row by (filesSongRowsFrom).
// That is the one usable source (within inRoot when the list is filtered to
// one linked folder); a song with none left usable, whose linked folder is
// away or disconnected, keeps the folder it was last seen in. A song seen in
// two linked folders has none, as in Files.
func folderHeadingSource(entry Entry, roots map[string]Root, inactive map[string]bool, inRoot string) *Observation {
	if source := uniqueFolderSource(entry, roots, inactive, inRoot); source != nil {
		return source
	}
	if hasUsableSource(entry, roots, inactive) {
		return nil
	}
	return latestObservation(entry)
}

// listGroups names each row's heading and counts the headings over the whole
// sorted list. Years run newest first; folders in name order (as Files orders
// them), one name in two places by its linked folder; HeadingNone is last.
// folders holds each row's folder heading, by entry ID, for GroupFolder.
func listGroups(rows []SearchRow, query Search, folders map[string]*FolderSection) ([]SearchGroup, []string) {
	location := groupLocation(query.TimeZone)
	keys := make([]string, len(rows))
	byID := map[string]*SearchGroup{}
	var order []string
	for i, row := range rows {
		group := SearchGroup{ID: HeadingNone}
		switch query.Group {
		case GroupYear:
			if key := yearHeading(row.LastSavedAt, location); key != HeadingNone {
				group = SearchGroup{ID: key, Label: key}
			}
		case GroupFolder:
			if section := folders[row.ID]; section != nil {
				group = SearchGroup{ID: section.ID, Label: section.Label, FolderLabel: section.RootLabel}
			}
		}
		keys[i] = group.ID
		if byID[group.ID] == nil {
			byID[group.ID] = &group
			order = append(order, group.ID)
		}
		byID[group.ID].Count++
	}
	names := map[string]int{}
	for _, id := range order {
		names[strings.ToLower(byID[id].Label)]++
	}
	sort.Slice(order, func(i, j int) bool {
		a, b := byID[order[i]], byID[order[j]]
		if a.ID == HeadingNone || b.ID == HeadingNone {
			return b.ID == HeadingNone && a.ID != HeadingNone
		}
		if query.Group == GroupYear {
			left, _ := strconv.Atoi(a.ID)
			right, _ := strconv.Atoi(b.ID)
			return left > right
		}
		if c := naturalCompare(a.Label, b.Label); c != 0 {
			return c < 0
		}
		if c := naturalCompare(a.FolderLabel, b.FolderLabel); c != 0 {
			return c < 0
		}
		return a.ID < b.ID
	})
	groups := make([]SearchGroup, 0, len(order))
	for _, id := range order {
		group := *byID[id]
		if group.ID != HeadingNone && query.Group == GroupFolder && names[strings.ToLower(group.Label)] > 1 {
			group.SharedName = true
		} else {
			group.FolderLabel = ""
		}
		groups = append(groups, group)
	}
	return groups, keys
}

// groupedPage fills a grouped answer from the whole sorted list: every
// heading with its count, and one page of one heading's songs in the list's
// order. Without a named heading it is the heading that holds query.Song, or
// else the first. A named heading that holds no song now gets no rows, and
// the answer names none. digestOf turns a query into its cursor digest;
// folders is each row's folder heading for GroupFolder.
func groupedPage(page *SearchPage, rows []SearchRow, query Search, cursor pageCursor, digestOf func(Search) string, folders map[string]*FolderSection) error {
	groups, keys := listGroups(rows, query, folders)
	page.Group, page.Groups = query.Group, groups
	heading := query.Heading
	if heading == "" && query.Song != "" {
		for i, row := range rows {
			if row.ID == query.Song {
				heading = keys[i]
				break
			}
		}
	}
	if heading == "" && len(groups) > 0 {
		heading = groups[0].ID
	}
	in := make([]SearchRow, 0, len(rows))
	through := -1
	for i, row := range rows {
		if keys[i] != heading {
			continue
		}
		if row.ID == query.Song && cursor.LastID == "" {
			through = len(in)
		}
		in = append(in, row)
	}
	if len(in) == 0 {
		return nil
	}
	named := query
	named.Heading = heading
	shown, next, err := pageOf(in, query, cursor, digestOf(named), page.Revision, through)
	if err != nil {
		return err
	}
	page.Heading, page.Rows, page.NextCursor = heading, shown, next
	return nil
}
