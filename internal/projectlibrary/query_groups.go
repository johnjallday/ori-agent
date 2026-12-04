package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"slices"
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
	// GroupTags puts each song under each of its tags in the Home's tags field
	// (home-songs-style): one heading per tag, tags that are the same (TagKey)
	// under one, so a song with three tags sits under three headings. Only a
	// read with the Home's tags field (Search.TagsField) may ask for it.
	GroupTags = "tags"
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
	case GroupTags:
		// A Home whose words declare no tags field has nothing to group by.
		if q.TagsField == "" {
			return ErrConflict
		}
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

// tagHeadingID is a tag's heading ID: opaque, since a tag has spaces and
// capitals a heading ID may not, and the same for every spelling of it.
func tagHeadingID(value string) string {
	sum := sha256.Sum256([]byte(TagKey(value)))
	return "tag-" + hex.EncodeToString(sum[:12])
}

// rowHeadings are the headings one row sits under: one for a year or a
// folder, one per tag for the tags (HeadingNone without a value).
func rowHeadings(row SearchRow, query Search, location *time.Location, folders map[string]*FolderSection) []SearchGroup {
	switch query.Group {
	case GroupYear:
		if key := yearHeading(row.LastSavedAt, location); key != HeadingNone {
			return []SearchGroup{{ID: key, Label: key}}
		}
	case GroupFolder:
		if section := folders[row.ID]; section != nil {
			return []SearchGroup{{ID: section.ID, Label: section.Label, FolderLabel: section.RootLabel}}
		}
	case GroupTags:
		if len(row.Tags) > 0 {
			headings := make([]SearchGroup, 0, len(row.Tags))
			for _, tag := range row.Tags {
				headings = append(headings, SearchGroup{ID: tagHeadingID(tag), Label: tag})
			}
			return headings
		}
	}
	return []SearchGroup{{ID: HeadingNone}}
}

// listGroups names each row's headings and counts the headings over the whole
// sorted list. Years run newest first; folders in name order (as Files orders
// them), one name in two places by its linked folder; tags A to Z, each named
// in the spelling most of its songs hold; HeadingNone is last. A song sits
// under each of its tags, so tag counts may add up to more than the list.
// folders holds each row's folder heading, by entry ID, for GroupFolder.
func listGroups(rows []SearchRow, query Search, folders map[string]*FolderSection) ([]SearchGroup, [][]string) {
	location := groupLocation(query.TimeZone)
	keys := make([][]string, len(rows))
	byID := map[string]*SearchGroup{}
	spellings := map[string]tagTally{}
	var order []string
	for i, row := range rows {
		for _, group := range rowHeadings(row, query, location, folders) {
			keys[i] = append(keys[i], group.ID)
			if query.Group == GroupTags && group.ID != HeadingNone {
				if spellings[group.ID] == nil {
					spellings[group.ID] = tagTally{}
				}
				spellings[group.ID].add(group.Label)
			}
			if byID[group.ID] == nil {
				group := group
				byID[group.ID] = &group
				order = append(order, group.ID)
			}
			byID[group.ID].Count++
		}
	}
	// A hand-edited library may hold two spellings of one tag: its heading
	// shows the one most of its songs hold.
	for id, tally := range spellings {
		for key := range tally {
			byID[id].Label, _ = tally.spelling(key)
		}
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
		// The first heading, in heading order, that holds the song.
		for i, row := range rows {
			if row.ID != query.Song {
				continue
			}
			for _, group := range groups {
				if slices.Contains(keys[i], group.ID) {
					heading = group.ID
					break
				}
			}
			break
		}
	}
	if heading == "" && len(groups) > 0 {
		heading = groups[0].ID
	}
	in := make([]SearchRow, 0, len(rows))
	through := -1
	for i, row := range rows {
		if !slices.Contains(keys[i], heading) {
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
