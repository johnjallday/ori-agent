package projectlibrary

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Search is a bounded metadata-only query. The caller authenticates the
// current user before supplying the Home scope; no path is accepted or emitted.
type Search struct {
	View               string `json:"view,omitempty"`
	CollectionID       string `json:"collection_id,omitempty"`
	CollectionRevision int64  `json:"collection_revision,omitempty"`
	Text               string `json:"text,omitempty"`
	Stage              string `json:"stage,omitempty"`
	Status             string `json:"status,omitempty"`
	Format             string `json:"format,omitempty"`
	Connection         string `json:"connection,omitempty"`
	Availability       string `json:"availability,omitempty"`
	RootID             string `json:"root_id,omitempty"`
	Priority           *int   `json:"priority,omitempty"`
	// Sort is one of the list's own orders or a number column by its declared
	// sheet ID (NumberColumn); the caller checks that the Home declares it.
	Sort      string `json:"sort,omitempty"`
	Direction string `json:"direction,omitempty"`
	// Ranges keep the rows whose saved number for a column lies within its
	// lowest and highest (either may be absent); a row with no value never
	// matches. They are part of the query, so a page cursor carries them.
	Ranges   []ColumnRange `json:"ranges,omitempty"`
	PageSize int           `json:"page_size,omitempty"`
	Cursor   string        `json:"cursor,omitempty"`
	// Group puts the list under headings (GroupYear); Heading names the one
	// whose songs a page carries. Both are part of the query, so a page cursor
	// carries them. TimeZone is the viewer's IANA zone a year is read in.
	// Only the owner's own read groups (QueryFolderSections).
	Group    string `json:"group,omitempty"`
	Heading  string `json:"heading,omitempty"`
	TimeZone string `json:"time_zone,omitempty"`
	// Song asks a grouped first page for the heading that holds this entry,
	// running on to the page that shows it. Like Cursor it places a page and
	// is not part of the query.
	Song string `json:"song,omitempty"`
	// TagsField is the id of the Home's declared tags field, set by the owner's
	// own read from the Home's words (home-songs-style): each row then carries
	// its tags and the page the tags in use. QueryLabels uses it for the rows'
	// tags alone; a plain Query ignores it. It is the Home's, not the caller's
	// choice, so it is not part of the query and is never decoded from a
	// request.
	TagsField string `json:"-"`
	// TagKinds are the tags field's declared kinds, set with TagsField by the
	// owner's read: the page then carries the Base's list (tags-by-kind).
	TagKinds *projecttemplates.ProjectCardTagKinds `json:"-"`
	// rowTags is set by QueryLabels alone.
	rowTags bool
	// Stars adds each row's star and the shortlist's size to the owner's own
	// read (QueryFolderSections), and allows its shortlist view. The host sets
	// it for a Base that has a shortlist; no other read tells or filters stars.
	Stars bool `json:"-"`
	// TagReview enables name-based hints and the two tag views for the
	// Music Base owner's Songs list only. The host verifies the Base.
	TagReview bool `json:"-"`
	// placed is a shortlist cursor's own row once its star is gone: it still
	// says where the next page starts.
	placed *SearchRow
}

// ColumnRange is one number column's lowest and highest value, inclusive.
type ColumnRange struct {
	Column string   `json:"column"`
	Min    *float64 `json:"min,omitempty"`
	Max    *float64 `json:"max,omitempty"`
}

// maxColumnRanges bounds the ranges in one query: one per number column.
const maxColumnRanges = 3

// SongApp is what a page is told about the app a song opens in: a name and a
// format to draw with, never an identity, a team, a check or a path.
type SongApp struct {
	Name   string `json:"name"`
	Format string `json:"format"`
}

// ProjectLocation is display metadata for the owner's list and review. Only
// the owner's linked-folder list has the absolute path. No action accepts
// this location as a source of authority.
type ProjectLocation struct {
	RootID       string `json:"root_id"`
	RelativePath string `json:"relative_path"`
}

// A folder with several versions represents one song. Name a file or project
// bundle only when it is the sole choice, including side-by-side bundles.
func ownerProjectLocation(source *Observation) *ProjectLocation {
	if source == nil {
		return nil
	}
	place := source.RelativeFolder
	if len(source.Alternates) == 1 {
		place = filepath.Join(place, source.Alternates[0])
	}
	return &ProjectLocation{RootID: source.RootID, RelativePath: filepath.FromSlash(place)}
}

type SearchRow struct {
	ProjectLocation *ProjectLocation `json:"project_location,omitempty"`
	FolderSection   *FolderSection   `json:"folder_section,omitempty"`
	// Group is the name of the folder a confirmed reading marks as the row's
	// group: the owner's own folder name, as data. Empty without one.
	Group          string    `json:"group,omitempty"`
	FolderLabel    string    `json:"folder_label,omitempty"` // Owner map display only, never a resolver input.
	WorkspaceID    string    `json:"workspace_id,omitempty"`
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	Stage          string    `json:"stage"`
	Status         string    `json:"status"`
	NextAction     string    `json:"next_action,omitempty"`
	Priority       *int      `json:"priority,omitempty"`
	Format         string    `json:"format,omitempty"`
	Connection     string    `json:"connection"`
	Availability   string    `json:"last_observed_availability"`
	Alternatives   int       `json:"alternatives"`
	FieldsRevision int64     `json:"fields_revision"`
	ActivityAt     time.Time `json:"sourced_activity_at,omitempty"`
	ActivitySource string    `json:"activity_source,omitempty"`
	LastScannedAt  time.Time `json:"last_scanned_at,omitempty"`
	// LastSavedAt is the newest project-file save time among the sources
	// that are usable now (available or ambiguous, on an active root). A save
	// time is not evidence that anyone worked on the song. Nil: no date.
	LastSavedAt *time.Time `json:"last_saved_at,omitempty"`
	// Facts are the tempo, length and track count read from the same source
	// that gives LastSavedAt. Nil when unknown, or when the Home's switch is off.
	// The track names, markers and regions a names consent reads are kept apart
	// (ObservedFacts.Names) and never travel on this struct, so a row, the roster
	// and the Manager's tools stay numbers only.
	Facts       *SongFacts `json:"facts,omitempty"`
	NeedsChoice bool       `json:"needs_choice,omitempty"`
	// App is the host table's name for the app the format's project files
	// belong to (a desktop app's name), or "" when it names none. Display
	// only: never an eligibility or tool decision.
	App string `json:"app,omitempty"`
	// CanOpen says the owner can open the row in one click: it is connected, or
	// it is catalog-only with an available source in a format the installed
	// project blueprint opens. The open action repeats every check.
	CanOpen bool `json:"can_open,omitempty"`
	// CanCheckTools offers an eligibility check, not an installation or a grant.
	CanCheckTools bool `json:"can_check_tools,omitempty"`
	// OpenApp is the app a song on the map opens in, by the host table's name
	// and format: chosen by its own bound project file's type. Nil for a song
	// not on the map, a project folder, and a file type the Base opens in no
	// app (such a song's main action is its workspace). Only an owner's read
	// sets it (MarkSongApps).
	OpenApp *SongApp `json:"open_app,omitempty"`
	// boundFile is the song's own bound project file as its link holds it, for
	// MarkSongApps. Host-only: never serialized.
	boundFile string
	// Moved is the shelf's "found at a new place" note for a song a scan
	// relinked (library-upkeep FR12). Relative folders under approved roots
	// only, shown until the next complete scan of that root; the Manager's
	// projections drop it.
	Moved *RowMove `json:"moved,omitempty"`
	// Tags are the song's tags in the Home's tags field, in the owner's own
	// words (untrusted text). Only the owner's read sets them, and QueryLabels
	// for a plugin page the owner granted the Home's tags; an agent's Query
	// never does.
	Tags []string `json:"tags,omitempty"`
	// SuggestedTags remain separate from saved tags, including in grouping.
	SuggestedTags []string `json:"suggested_tags,omitempty"`
	// TagsPassed says a tagging round passed the song (Entry.TagsPassedAt), so
	// the Songs list does not ask for its tags after an Open. Only the owner's
	// read with the Home's tags field sets it; it is never a tag.
	TagsPassed bool `json:"tags_passed,omitempty"`
	// Starred and CanStar are the owner's own read with Search.Stars alone. A
	// starred song that is not current (CanStar false) is not on the shortlist;
	// its star may only be taken off.
	Starred bool `json:"starred,omitempty"`
	CanStar bool `json:"can_star,omitempty"`
}

type RowMove struct {
	RootID         string `json:"root_id"`
	RelativeFolder string `json:"relative_folder"`
	FromRootID     string `json:"from_root_id"`
	FromFolder     string `json:"from_relative_folder"`
}

// newestCompleteScans maps each root to its newest complete scan.
func newestCompleteScans(doc Document) map[string]string {
	newest := map[string]string{}
	finished := map[string]time.Time{}
	for _, scan := range doc.Scans {
		if scan.Status != "complete" || scan.FinishedAt == nil {
			continue
		}
		if at, seen := finished[scan.RootID]; !seen || scan.FinishedAt.After(at) {
			newest[scan.RootID], finished[scan.RootID] = scan.ID, *scan.FinishedAt
		}
	}
	return newest
}

// moveNote is the row's move note: an observation that the root's newest
// complete scan relinked, on a connected root, still usable. rootID scopes it
// like the rest of a root-filtered row.
func moveNote(entry Entry, newest map[string]string, roots map[string]Root, inactive map[string]bool, rootID string) *RowMove {
	for _, observed := range entry.Observations {
		move := observed.MovedFrom
		if move == nil || (rootID != "" && observed.RootID != rootID) || move.ScanID != observed.ScanID ||
			newest[observed.RootID] != observed.ScanID || roots[observed.RootID].RevokedAt != nil ||
			inactive[observed.RootID] || (observed.Availability != "available" && observed.Availability != "ambiguous") {
			continue
		}
		return &RowMove{RootID: observed.RootID, RelativeFolder: observed.RelativeFolder,
			FromRootID: move.RootID, FromFolder: move.RelativeFolder}
	}
	return nil
}

type SearchPage struct {
	Collection       *CollectionCard `json:"collection,omitempty"`
	Rows             []SearchRow     `json:"rows"`
	Total            int             `json:"total"`
	Revision         int64           `json:"revision"`
	NextCursor       string          `json:"next_cursor,omitempty"`
	ProviderReadOnly bool            `json:"provider_read_only"`
	// A grouped answer (home-songs-group): its grouping, every heading of the
	// whole filtered list with its count, and the heading whose songs Rows
	// are (empty when the named heading holds none now). Total is still the
	// whole list, so the counts add up to it.
	Group   string        `json:"group,omitempty"`
	Groups  []SearchGroup `json:"groups,omitempty"`
	Heading string        `json:"heading,omitempty"`
	// Tags are the Home's tags in use over every song it keeps, not only this
	// page or filter, each with how many songs hold it, most used first
	// (home-songs-style). Only the owner's read with the Home's tags field
	// carries them.
	Tags []TagUse `json:"tags,omitempty"`
	// Untagged is how many songs the Home keeps have no tags, passed or not.
	// Counted with Tags, over every song, never only this page.
	Untagged int `json:"untagged,omitempty"`
	// TagReview counts the entire library, like Untagged and Shortlist.
	TagReview *TagReviewCounts `json:"tag_review,omitempty"`
	// TagList is the Base's list of words by kind, on the owner's read of a
	// Base whose tags field declares kinds (tags-by-kind); absent otherwise.
	TagList *TagListView `json:"tag_list,omitempty"`
	// Shortlist is how many current songs are starred in the whole Base, on the
	// owner's read with Search.Stars; absent otherwise.
	Shortlist *int `json:"shortlist,omitempty"`
}

// Detail deliberately excludes absolute grant paths, child workspace state,
// private contents and unbounded source history. Relative names are inert
// evidence for an owner to review, never a resolver input or permission.
// Detail has its own byte budget: a valid entry can have 64 sources with 64
// project-file alternatives each. Listing all of them would dwarf a search
// page and expose an unbounded amount of historical source metadata.
const (
	maxDetailSources    = 5
	maxDetailAlternates = 16
	maxDetailBytes      = 120 << 10 // Leave room for the HTTP success envelope.
)

type Detail struct {
	// WorkspaceID is navigation metadata only, projected after the exact owner,
	// reciprocal link and mirrors agree. It never authorizes a content read.
	WorkspaceID      string         `json:"workspace_id,omitempty"`
	Row              SearchRow      `json:"row"`
	EntryRevision    int64          `json:"entry_revision"`
	Fields           Fields         `json:"fields"`
	Sources          []DetailSource `json:"sources,omitempty"`
	TotalSources     int            `json:"total_sources"`
	Revision         int64          `json:"revision"`
	ProviderReadOnly bool           `json:"provider_read_only"`
	// Learned is what the shelf shows under "Learned from the project file". It
	// is set only for the person's own view (DetailWithWords); Detail, which the
	// Manager's tools use, never carries names.
	Learned *SongLearned `json:"learned,omitempty"`
}

type DetailSource struct {
	RootID          string    `json:"root_id"`
	RelativeFolder  string    `json:"relative_folder"`
	Format          string    `json:"format"`
	Alternates      []string  `json:"alternates,omitempty"`
	TotalAlternates int       `json:"total_alternates"`
	Availability    string    `json:"last_observed_availability"`
	ScannedAt       time.Time `json:"scanned_at"`
	FileModifiedAt  time.Time `json:"observed_file_modified_at,omitempty"`
	// Facts are shown for a usable source only.
	Facts *SongFacts `json:"facts,omitempty"`
}

// shownFacts is what a projection may show of an observation's facts: nothing
// when the Home's switch is off or the record holds no facts.
func shownFacts(observed Observation, factsOn bool) *SongFacts {
	if !factsOn || observed.Facts == nil || observed.Facts.empty() {
		return nil
	}
	facts := observed.Facts.SongFacts
	return &facts
}

// Detail is one entry for its readers. It carries no plugin-declared field
// values: only a reader that knows the Home's words may show them
// (DetailWithWords), so a retired id is never sent (PRD #792 FR30).
func (s *Store) Detail(scope Scope, entryID string) (Detail, error) {
	return s.detail(scope, entryID, Words{}, false)
}

// DetailWithWords is Detail with the plugin fields the words declare, for the
// person's own view of the shelf: it also carries what was learned from the
// project file (track names, markers and regions, under a consent that covers
// them). Nothing that is given to an agent calls it.
func (s *Store) DetailWithWords(scope Scope, entryID string, words Words) (Detail, error) {
	return s.detail(scope, entryID, words, true)
}

func (s *Store) detail(scope Scope, entryID string, words Words, withLearned bool) (Detail, error) {
	if entryID == "" || !validText(entryID, 160) {
		return Detail{}, ErrConflict
	}
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return Detail{}, err
	}
	index := doc.readingIndex()
	for _, entry := range doc.Entries {
		if entry.ID != entryID || index.leftOut(entry) {
			continue
		}
		linked := map[string]bool{}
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
		row := s.projectSearchRow(scope, entry, roots, linked, inactive, factsOn)
		source := uniqueFolderSource(entry, roots, inactive, "")
		row.setGroup(source, index)
		if withLearned {
			row.ProjectLocation = ownerProjectLocation(source)
		}
		row.applySessionActivity(latestSessionActivity(doc.Sessions)[entry.ID])
		row.Moved = moveNote(entry, newestCompleteScans(doc), roots, inactive, "")
		result := Detail{Row: row,
			EntryRevision: entry.Revision, Fields: ShownFields(entry.Fields, words), Revision: doc.Revision,
			ProviderReadOnly: !state.PluginAvailable}
		if row.Connection == "connected" && entry.Link != nil {
			result.WorkspaceID = entry.Link.WorkspaceID
		}
		if withLearned {
			result.Learned = learnedFrom(entry, roots, inactive, state.GetSongDetailsConsent())
		}
		result.TotalSources = len(entry.Observations)
		for _, observed := range entry.Observations {
			availability := observed.Availability
			if roots[observed.RootID].RevokedAt != nil || inactive[observed.RootID] {
				availability = "revoked_source"
			}
			alternates := observed.Alternates
			if len(alternates) > maxDetailAlternates {
				alternates = alternates[:maxDetailAlternates]
			}
			// A side-by-side song's place is its project folder in its folder.
			source := DetailSource{RootID: observed.RootID,
				RelativeFolder: filepath.FromSlash(observed.songPath()), Format: observed.Format,
				Alternates: append([]string(nil), alternates...), TotalAlternates: len(observed.Alternates),
				Availability: availability, ScannedAt: observed.ScannedAt,
				FileModifiedAt: observed.FileModifiedAt}
			if availability == "available" || availability == "ambiguous" {
				source.Facts = shownFacts(observed, factsOn)
			}
			result.Sources = append(result.Sources, source)
		}
		// Surface currently usable sources before revoked history. The rest
		// is still represented by TotalSources, not silently declared absent.
		sort.Slice(result.Sources, func(i, j int) bool {
			a, b := result.Sources[i], result.Sources[j]
			if a.Availability == "revoked_source" && b.Availability != "revoked_source" {
				return false
			}
			if a.Availability != "revoked_source" && b.Availability == "revoked_source" {
				return true
			}
			if !a.ScannedAt.Equal(b.ScannedAt) {
				return a.ScannedAt.After(b.ScannedAt)
			}
			return a.RootID < b.RootID
		})
		if len(result.Sources) > maxDetailSources {
			result.Sources = result.Sources[:maxDetailSources]
		}
		// JSON escapes can expand even a validated 240-byte filename to six
		// times its stored size. Bound the actual wire representation, not a
		// guessed sum of unescaped lengths. Keep honest original counts.
		for {
			encoded, marshalErr := json.Marshal(result)
			if marshalErr != nil {
				return Detail{}, ErrCorrupt
			}
			if len(encoded) <= maxDetailBytes {
				break
			}
			pruned := false
			for i := len(result.Sources) - 1; i >= 0; i-- {
				if n := len(result.Sources[i].Alternates); n > 0 {
					result.Sources[i].Alternates = result.Sources[i].Alternates[:n-1]
					pruned = true
					break
				}
			}
			if !pruned && len(result.Sources) > 0 {
				result.Sources = result.Sources[:len(result.Sources)-1]
				pruned = true
			}
			if !pruned {
				return Detail{}, ErrLimit
			}
		}
		return result, nil
	}
	return Detail{}, ErrConflict
}

type pageCursor struct {
	Revision int64  `json:"revision"`
	Query    string `json:"query"`
	LastID   string `json:"last_id"`
	LastKey  string `json:"last_key"`
}

func (q *Search) normalize(doc Document) error {
	if q == nil || !validText(q.Text, 120) || (q.Priority != nil && (*q.Priority < 0 || *q.Priority > 5)) {
		return ErrConflict
	}
	q.Text = strings.TrimSpace(q.Text)
	if q.PageSize == 0 {
		q.PageSize = 25
	}
	if q.PageSize < 1 || q.PageSize > 50 {
		return ErrLimit
	}
	if q.Sort == "" {
		q.Sort = "name"
	}
	if q.Direction == "" {
		q.Direction = "asc"
	}
	if q.Direction != "asc" && q.Direction != "desc" {
		return ErrConflict
	}
	switch q.Sort {
	case "name", "status", "priority", "next_action", "sourced_activity", "scanned_at", "last_saved":
	default:
		if !NumberColumn(q.Sort) {
			return ErrConflict
		}
	}
	if err := normalizeRanges(q); err != nil {
		return err
	}
	if err := normalizeGroup(q); err != nil {
		return err
	}
	if q.Stage != "" && q.Stage != "unknown" && !projecttemplates.KnownProjectStage(q.Stage) {
		return ErrConflict
	}
	switch q.Status {
	case "", "unknown", "planning", "active", "on_hold", "complete", "archived":
	default:
		return ErrConflict
	}
	if q.Format != "" && !folderdigest.KnownProjectFormat(q.Format) {
		return ErrConflict
	}
	switch q.Connection {
	case "", "connected", "catalog_only", "needs_review":
	default:
		return ErrConflict
	}
	switch q.Availability {
	case "", "available", "ambiguous", "unavailable", "revoked_source", "not_scanned":
	default:
		return ErrConflict
	}
	switch q.View {
	case "", "all":
		q.View = ""
	case "recently_saved":
		q.Sort, q.Direction = "last_saved", "desc"
	case "needs_attention", "archived", "shortlist", "current", "suggested", "untagged":
	default:
		return ErrConflict
	}
	if q.CollectionRevision < 0 || (q.CollectionID == "" && q.CollectionRevision != 0) || !validText(q.CollectionID, 160) {
		return ErrConflict
	}
	if q.CollectionID != "" {
		found := false
		for _, collection := range doc.Collections {
			if collection.ID != q.CollectionID {
				continue
			}
			if q.CollectionRevision != 0 && q.CollectionRevision != collection.Revision {
				return ErrConflict
			}
			q.CollectionRevision, found = collection.Revision, true
			break
		}
		if !found {
			return ErrUnavailable
		}
	}
	if q.RootID != "" {
		for _, root := range doc.Roots {
			if root.ID == q.RootID {
				return nil
			}
		}
		return ErrConflict
	}
	return nil
}

// normalizeRanges refuses a range on a column that is not a number column, a
// second range on one column, one with neither end, a value that is not a
// finite non-negative number, and a lowest above the highest. The ranges are
// put in column order, so the same filters always make the same cursor.
func normalizeRanges(q *Search) error {
	if len(q.Ranges) > maxColumnRanges {
		return ErrLimit
	}
	seen := map[string]bool{}
	for _, r := range q.Ranges {
		if !NumberColumn(r.Column) || seen[r.Column] || (r.Min == nil && r.Max == nil) {
			return ErrConflict
		}
		seen[r.Column] = true
		for _, end := range []*float64{r.Min, r.Max} {
			if end != nil && (math.IsNaN(*end) || math.IsInf(*end, 0) || *end < 0) {
				return ErrConflict
			}
		}
		if r.Min != nil && r.Max != nil && *r.Min > *r.Max {
			return ErrConflict
		}
	}
	sort.Slice(q.Ranges, func(i, j int) bool { return q.Ranges[i].Column < q.Ranges[j].Column })
	return nil
}

func queryDigest(q Search) string {
	q.Cursor, q.Song = "", ""
	encoded, _ := json.Marshal(q) // Pure typed value with no custom marshalers.
	value := sha256.Sum256(encoded)
	return hex.EncodeToString(value[:])
}

func decodeCursor(encoded string, revision int64, digest string) (pageCursor, error) {
	if len(encoded) > 2048 {
		return pageCursor{}, ErrConflict
	}
	payload, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(payload) > 1024 {
		return pageCursor{}, ErrConflict
	}
	var cursor pageCursor
	if err := json.Unmarshal(payload, &cursor); err != nil || cursor.LastID == "" ||
		cursor.Query != digest || cursor.Revision != revision {
		return pageCursor{}, ErrConflict
	}
	return cursor, nil
}

// Query reads and projects at most one page. A revision-bound cursor refuses
// a stale page rather than silently skipping entries after another edit/scan.
// Availability is explicitly a *last observation*, not a fresh OS/media or
// live-DAW readiness assertion; the host must project current root state too.
func (s *Store) Query(scope Scope, query Search) (SearchPage, error) {
	return s.query(scope, query, false)
}

// QueryFolderSections is for the authenticated Home owner's setup sheet and map.
// Agent queries use Query, which never projects source ancestry.
func (s *Store) QueryFolderSections(scope Scope, query Search) (SearchPage, error) {
	return s.query(scope, query, true)
}

// QueryLabels is for a plugin page the Home's owner granted the Home's tags
// and groups. It is Query, in the same order and pages, with each row's tags in
// the Home's tags field added. The group a row names is already Query's. No
// folder label, section, workspace id or tags-in-use count travels with it, and
// it never groups. The caller copies out the tags and the group and nothing
// else.
func (s *Store) QueryLabels(scope Scope, query Search) (SearchPage, error) {
	query.rowTags = true
	return s.query(scope, query, false)
}

func (s *Store) query(scope Scope, query Search, withSections bool) (SearchPage, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return SearchPage{}, err
	}
	if err := query.normalize(doc); err != nil {
		return SearchPage{}, err
	}
	// An agent's search never groups: grouping is the owner's list only.
	if query.Group != "" && !withSections {
		return SearchPage{}, ErrConflict
	}
	// Nor does it learn of a star: the shortlist is the owner's own read.
	query.Stars = query.Stars && withSections
	if (query.View == "shortlist" || query.View == "current") && !query.Stars {
		return SearchPage{}, ErrConflict
	}
	query.TagReview = withSections && query.TagReview && query.TagsField != ""
	if (query.View == "suggested" || query.View == "untagged") && !query.TagReview {
		return SearchPage{}, ErrConflict
	}
	digestOf := func(q Search) string {
		if withSections {
			return "sections:" + queryDigest(q)
		}
		return queryDigest(q)
	}
	digest := digestOf(query)
	var cursor pageCursor
	if query.Cursor != "" {
		cursor, err = decodeCursor(query.Cursor, doc.Revision, digest)
		if err != nil {
			return SearchPage{}, err
		}
	}
	var collection *CollectionCard
	var members map[string]bool
	if query.CollectionID != "" {
		members = map[string]bool{}
		for _, saved := range doc.Collections {
			if saved.ID != query.CollectionID {
				continue
			}
			card := doc.collectionCard(saved)
			collection = &card
			for _, id := range saved.EntryIDs {
				members[id] = true
			}
			break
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
	sessionActivity := latestSessionActivity(doc.Sessions)
	factsOn := state.GetSongDetailsConsent().Active()
	newest := newestCompleteScans(doc)
	rows := make([]SearchRow, 0, len(doc.Entries))
	index := doc.readingIndex()
	// Each song's folder heading, by entry ID, when grouped by folder.
	var folders map[string]*FolderSection
	if query.Group == GroupFolder {
		folders = map[string]*FolderSection{}
	}
	page := SearchPage{Rows: []SearchRow{}, Collection: collection, Revision: doc.Revision, ProviderReadOnly: !state.PluginAvailable}
	var labels *listingLabels
	if withSections {
		page.Tags = doc.TagUses(query.TagsField)
		page.TagList = drawListFor(query.TagsField, query.TagKinds, doc.TagList, page.Tags)
		if query.TagReview {
			page.TagReview = &TagReviewCounts{}
			labels = newListingLabels(doc, state, listCandidates(page.Tags, page.TagList))
		} else {
			page.Untagged = doc.songsToTag(query.TagsField)
		}
	}
	for _, entry := range doc.Entries {
		if index.leftOut(entry) || (labels == nil && members != nil && !members[entry.ID]) {
			continue
		}
		// A root filter scopes the displayed source, format, availability and
		// scan time together. Otherwise a record observed under two roots could
		// match one root while showing another root's unrelated format.
		row := s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, query.RootID, factsOn)
		if labels != nil {
			page.TagReview.All++
			if len(storedTagValues(entry, query.TagsField)) == 0 {
				page.Untagged++
				if entry.TagsPassedAt == nil && labels.has(entry) {
					// Use the same title as Overview, even under a root filter.
					name := row.Name
					if query.RootID != "" {
						name = s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, "", factsOn).Name
					}
					row.SuggestedTags = labels.match(name, labels.folder(entry))
					if len(row.SuggestedTags) != 0 {
						page.TagReview.Suggested++
					}
				}
			}
		}
		if members != nil && !members[entry.ID] {
			continue
		}
		source := uniqueFolderSource(entry, roots, inactive, query.RootID)
		row.setGroup(source, index)
		if withSections {
			row.ownerPlace(entry, source, roots, index, query.TagsField)
		} else if query.rowTags && query.TagsField != "" {
			// QueryLabels: each row's tags and nothing else of the owner's read,
			// so no folder label, section or workspace id.
			row.Tags = storedTagValues(entry, query.TagsField)
		}
		row.applySessionActivity(sessionActivity[entry.ID])
		row.Moved = moveNote(entry, newest, roots, inactive, query.RootID)
		if query.Stars {
			row.Starred, row.CanStar = entry.StarredAt != nil, entry.current(row, roots, inactive)
			if query.View == "shortlist" && entry.ID == cursor.LastID {
				query.placed = &row
			}
		}
		if query.matches(row, entry) {
			rows = append(rows, row)
			if folders != nil {
				if section := sourceSection(folderHeadingSource(entry, roots, inactive, query.RootID), roots, index); section != nil {
					folders[entry.ID] = section
				}
			}
		}
	}
	sort.Slice(rows, func(i, j int) bool { return searchLess(rows[i], rows[j], query.Sort, query.Direction) })
	page.Total = len(rows)
	if query.Stars {
		total := s.shortlistTotal(scope, doc, state)
		page.Shortlist = &total
	}
	if query.Group != "" {
		if err := groupedPage(&page, rows, query, cursor, digestOf, folders); err != nil {
			return SearchPage{}, err
		}
		return page, nil
	}
	page.Rows, page.NextCursor, err = pageOf(rows, query, cursor, digest, doc.Revision, -1)
	if err != nil {
		return SearchPage{}, err
	}
	return page, nil
}

// pageOf is one page of sorted rows: the PageSize rows after the cursor's row
// (a cursor whose row is gone is refused), and the cursor for the next page
// under digest. through, when not negative, is the index of a row a first page
// runs on to show, by whole pages and for at most maxThroughPages of them.
func pageOf(rows []SearchRow, query Search, cursor pageCursor, digest string, revision int64, through int) ([]SearchRow, string, error) {
	start := 0
	if cursor.LastID != "" {
		start = -1
		for i, row := range rows {
			if row.ID == cursor.LastID && searchKey(row, query.Sort) == cursor.LastKey {
				start = i + 1
				break
			}
		}
		// Taking the star off the last song shown is no change to the list: the
		// next page starts after where that song was.
		if placed := query.placed; start < 0 && placed != nil && searchKey(*placed, query.Sort) == cursor.LastKey {
			start = sort.Search(len(rows), func(i int) bool { return searchLess(*placed, rows[i], query.Sort, query.Direction) })
		}
		if start < 0 {
			return nil, "", ErrConflict
		}
	}
	end := min(start+query.PageSize, len(rows))
	if start == 0 && through >= end && through < maxThroughPages*query.PageSize {
		end = min((through/query.PageSize+1)*query.PageSize, len(rows))
	}
	shown := append(make([]SearchRow, 0, end-start), rows[start:end]...)
	if end == len(rows) {
		return shown, "", nil
	}
	encoded, err := json.Marshal(pageCursor{Revision: revision, Query: digest, LastID: rows[end-1].ID,
		LastKey: searchKey(rows[end-1], query.Sort)})
	if err != nil {
		return nil, "", ErrCorrupt
	}
	return shown, base64.RawURLEncoding.EncodeToString(encoded), nil
}

// ownerPlace adds what only the owner's own list shows: the folder section and
// label of the row's one usable source, its workspace, and with the Home's
// tags field its tags and whether a tagging round passed it.
func (row *SearchRow) ownerPlace(entry Entry, source *Observation, roots map[string]Root, index readingIndex, tagsField string) {
	if source != nil {
		row.ProjectLocation = ownerProjectLocation(source)
		row.FolderSection = sourceSection(source, roots, index)
		row.FolderLabel = folderRootLabel(roots[source.RootID])
		if source.RelativeFolder != "" {
			row.FolderLabel += " / " + strings.ReplaceAll(filepath.ToSlash(source.RelativeFolder), "/", " / ")
		}
	}
	if row.Connection == "connected" {
		row.WorkspaceID = entry.Link.WorkspaceID
	}
	row.Tags = storedTagValues(entry, tagsField)
	row.TagsPassed = tagsField != "" && entry.TagsPassedAt != nil
}

// setGroup names the row's group from the reading of its one usable source.
// A folder name that is not plain text on one line gives none.
func (row *SearchRow) setGroup(source *Observation, index readingIndex) {
	group, _ := readingGroup(source, index)
	if cut := strings.LastIndexByte(group, '/'); cut >= 0 {
		group = group[cut+1:]
	}
	if group != "" {
		row.Group = foldercontext.DisplayName(group)
	}
}

func latestSessionActivity(records []StudioSession) map[string]time.Time {
	latest := make(map[string]time.Time)
	for _, record := range records {
		if record.State == "accepted" && record.UpdatedAt.After(latest[record.EntryID]) {
			latest[record.EntryID] = record.UpdatedAt
		}
	}
	return latest
}

func (row *SearchRow) applySessionActivity(at time.Time) {
	if at.After(row.ActivityAt) {
		row.ActivityAt = at
		row.ActivitySource = "reviewed_studio_session" // User note, never inferred task/DAW progress.
	}
}

func (s *Store) projectSearchRow(scope Scope, entry Entry, roots map[string]Root, linked, inactive map[string]bool, factsOn bool) SearchRow {
	return s.projectSearchRowInRoot(scope, entry, roots, linked, inactive, "", factsOn)
}

// catalogRow projects the Base's own records without opening a linked
// workspace. Only search results need the extra connection lookup below.
func catalogRow(entry Entry, roots map[string]Root, inactive map[string]bool, rootID string, factsOn bool) SearchRow {
	row := SearchRow{ID: entry.ID, Name: entry.Fields.DisplayName,
		Stage: entry.Fields.Stage, Status: entry.Fields.Status, NextAction: entry.Fields.NextAction,
		Priority: entry.Fields.Priority, FieldsRevision: entry.Fields.Revision,
		Connection: "catalog_only", Availability: "not_scanned", ActivityAt: entry.Fields.UpdatedAt}
	if !row.ActivityAt.IsZero() {
		row.ActivitySource = entry.Fields.Source
	}
	if row.Stage == "" {
		row.Stage = "unknown"
	}
	if row.Status == "" {
		row.Status = "unknown"
	}
	chosenRank := 4
	var chosenAt time.Time
	for _, observed := range entry.Observations {
		if rootID != "" && observed.RootID != rootID {
			continue
		}
		root := roots[observed.RootID]
		rank := 1 // An unavailable active source is better than revoked history.
		if root.RevokedAt != nil || inactive[root.ID] {
			rank = 2
		} else if observed.Availability == "available" || observed.Availability == "ambiguous" {
			rank = 0
		}
		if rank < chosenRank || (rank == chosenRank && observed.ScannedAt.After(chosenAt)) {
			chosenRank, chosenAt = rank, observed.ScannedAt
			row.Format, row.Alternatives = observed.Format, len(observed.Alternates)
			if entry.Fields.DisplayName == "" {
				row.Name = observed.songName(root.Path)
			}
		}
		if observed.ScannedAt.After(row.LastScannedAt) {
			row.LastScannedAt = observed.ScannedAt
		}
		if (root.RevokedAt != nil || inactive[root.ID]) && row.Availability == "not_scanned" {
			row.Availability = "revoked_source"
		} else if root.RevokedAt == nil && !inactive[root.ID] {
			switch observed.Availability {
			case "ambiguous":
				row.Availability = "ambiguous"
			case "available":
				if row.Availability != "ambiguous" {
					row.Availability = "available"
				}
			case "unavailable":
				if row.Availability == "not_scanned" || row.Availability == "revoked_source" {
					row.Availability = "unavailable"
				}
			}
		}
		row.NeedsChoice = row.NeedsChoice || (observed.Availability == "ambiguous" && root.RevokedAt == nil && !inactive[root.ID])
	}
	row.LastSavedAt, row.Facts = savedValues(entry, roots, inactive, rootID, factsOn)
	row.App = folderdigest.ProjectFormatAppName(row.Format)
	return row
}

func (s *Store) projectSearchRowInRoot(scope Scope, entry Entry, roots map[string]Root, linked, inactive map[string]bool, rootID string, factsOn bool) SearchRow {
	row := catalogRow(entry, roots, inactive, rootID, factsOn)
	if entry.Link == nil || !linked[entry.Link.WorkspaceID] ||
		entry.Link.LinkID != workspace.AssistantProjectLinkID(scope.HomeID, entry.Link.WorkspaceID) {
		if entry.Link != nil {
			row.Connection = "needs_review"
		}
		return row
	}
	child, err := s.workspaces.Get(entry.Link.WorkspaceID)
	if err != nil || !s.matchesCatalogProject(scope, child, *entry.Link) {
		row.Connection = "needs_review"
		return row
	}
	row.Connection = "connected"
	if entry.Fields.DisplayName == "" {
		row.Name = child.Name // exact verified link, not a name-based match
	}
	row.boundFile = s.songBoundFile(child)
	return row
}

// songBoundFile is a song's own bound project file as its workspace link
// holds it (a name, or "." for a project folder), read from the workspace
// records, never from the file. "" when the link holds none.
func (s *Store) songBoundFile(child *workspace.Workspace) string {
	locator, err := workspace.GetProjectEntryLocator(child.SharedData)
	if err == nil && locator == nil {
		// A primary record may keep the locator in the folder's copy only.
		if mirror, ok := s.workspaces.(workspace.MirrorWorkspaceProvider); ok {
			if folder, mirrored, mirrorErr := mirror.GetMirrorWorkspace(child.ID); mirrored && mirrorErr == nil && folder != nil {
				locator, err = workspace.GetProjectEntryLocator(folder.SharedData)
			}
		}
	}
	if err != nil || locator == nil || locator.Kind != workspace.ProjectEntryDirectoryReference {
		return ""
	}
	return locator.RelativePath
}

// songApp is the app a song on the map opens in, as a page draws it: the host
// table's app for its bound file's type, or nil for a project folder and for
// a file type the Base opens in no app.
func songApp(scope Scope, boundFile string) *SongApp {
	if boundFile == "" || boundFile == workspace.ProjectEntryIsReference {
		return nil
	}
	app, ok := folderdigest.OpenAppForFile(scope.ProviderID, scope.ProgramID, boundFile)
	if !ok {
		return nil
	}
	return &SongApp{Name: app.Name, Format: app.Format}
}

// MarkSongApps sets OpenApp on the owner's own rows: each song on the map gets
// the app its bound file opens in. Only an owner's read calls it, so the
// manager's tools and plugin pages are told nothing new. The open action
// repeats every check.
func MarkSongApps(scope Scope, rows []SearchRow) {
	for i := range rows {
		rows[i].OpenApp = nil
		if rows[i].Connection == "connected" {
			rows[i].OpenApp = songApp(scope, rows[i].boundFile)
		}
	}
}

// savedValues is a row's last save and the facts read from that same file: the
// newest project-file save among its sources that are usable now (available or
// ambiguous, on an active root), within rootID when one is given. The facts are
// nil while the Home's song-details switch is off (shownFacts). A search row
// and a Files song row get them from here alike.
func savedValues(entry Entry, roots map[string]Root, inactive map[string]bool, rootID string, factsOn bool) (*time.Time, *SongFacts) {
	observed := newestSaved(entry, roots, inactive, rootID)
	if observed == nil {
		return nil, nil
	}
	saved := observed.FileModifiedAt.UTC()
	return &saved, shownFacts(*observed, factsOn)
}

// newestSaved is the observation savedValues reads: the first with the newest
// project-file save among the usable sources, or nil.
func newestSaved(entry Entry, roots map[string]Root, inactive map[string]bool, rootID string) *Observation {
	var newest *Observation
	for index := range entry.Observations {
		observed := &entry.Observations[index]
		if rootID != "" && observed.RootID != rootID {
			continue
		}
		root := roots[observed.RootID]
		if root.RevokedAt == nil && !inactive[root.ID] &&
			(observed.Availability == "available" || observed.Availability == "ambiguous") &&
			!observed.FileModifiedAt.IsZero() && (newest == nil || observed.FileModifiedAt.After(newest.FileModifiedAt)) {
			newest = observed
		}
	}
	return newest
}

// matchesCatalogProject checks the reciprocal side of a Home-listed catalog link.
func (s *Store) matchesCatalogProject(scope Scope, child *workspace.Workspace, exact ExactLink) bool {
	if !ownedVisibleWorkspace(child, exact.WorkspaceID, scope.OwnerUserID) {
		return false
	}
	key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID, PluginID: scope.ProviderID, ProgramID: scope.ProgramID}
	link := child.GetAssistantProjectLink()
	return link != nil && link.ID == exact.LinkID && link.StationWorkspaceID == scope.HomeID &&
		link.Key.Normalize() == key.Normalize() && link.StateRevision == exact.Revision &&
		workspace.AssistantProjectLinkMirrorsAgree(s.workspaces, child)
}

func (q Search) matches(row SearchRow, entry Entry) bool {
	if q.View == "suggested" && len(row.SuggestedTags) == 0 || q.View == "untagged" && len(row.Tags) != 0 {
		return false
	}
	if q.View == "shortlist" && (!row.Starred || !row.CanStar) {
		return false
	}
	// The songs a star or a note may be given now, without the Base's history.
	if q.View == "current" && !row.CanStar {
		return false
	}
	if q.View == "archived" && row.Status != "archived" {
		return false
	}
	if q.View == "needs_attention" && row.Connection != "needs_review" &&
		row.Availability != "unavailable" && row.Availability != "ambiguous" && row.Availability != "revoked_source" {
		return false
	}
	if q.Stage != "" && row.Stage != q.Stage ||
		q.Status != "" && row.Status != q.Status ||
		q.Format != "" && row.Format != q.Format || q.Connection != "" && row.Connection != q.Connection ||
		q.Availability != "" && row.Availability != q.Availability {
		return false
	}
	if q.Priority != nil && (row.Priority == nil || *q.Priority != *row.Priority) {
		return false
	}
	for _, r := range q.Ranges {
		value, ok := rowColumnValue(row, r.Column)
		if !ok || (r.Min != nil && value < *r.Min) || (r.Max != nil && value > *r.Max) {
			return false
		}
	}
	if q.RootID != "" {
		found := false
		for _, observation := range entry.Observations {
			found = found || observation.RootID == q.RootID
		}
		if !found {
			return false
		}
	}
	needle := strings.ToLower(q.Text)
	return needle == "" || strings.Contains(strings.ToLower(row.Name), needle) ||
		strings.Contains(strings.ToLower(row.NextAction), needle) ||
		strings.Contains(strings.ToLower(entry.Fields.Purpose), needle)
}

// Fixed nanosecond width makes lexicographic ordering chronological even when
// one observation falls exactly on a whole second. RFC3339Nano removes trailing
// zeroes, so its text ordering puts ".5Z" before "Z" at the same second.
const searchTimestampLayout = "2006-01-02T15:04:05.000000000Z"

func searchKey(row SearchRow, sortField string) string {
	if NumberColumn(sortField) {
		value, ok := rowColumnValue(row, sortField)
		if !ok {
			return ""
		}
		// Fixed width: text order is number order for the non-negative values
		// the library keeps (a length is at most 360,000 seconds).
		return fmt.Sprintf("%020.4f", value)
	}
	switch sortField {
	case "status":
		return row.Status
	case "priority":
		if row.Priority != nil {
			return strconv.Itoa(*row.Priority)
		}
		return ""
	case "next_action":
		return strings.ToLower(row.NextAction)
	case "sourced_activity":
		return row.ActivityAt.UTC().Format(searchTimestampLayout)
	case "scanned_at":
		return row.LastScannedAt.UTC().Format(searchTimestampLayout)
	case "last_saved":
		// An undated row's empty key sorts before every date, so it comes
		// last in the descending "most recently saved" order.
		if row.LastSavedAt == nil {
			return ""
		}
		return row.LastSavedAt.UTC().Format(searchTimestampLayout)
	default:
		return strings.ToLower(row.Name)
	}
}

// emptyLast says a row with no value for this order comes last in both
// directions: the last save and the number columns a Home's list shows
// (home-songs-list B6).
func emptyLast(sortField string) bool {
	return sortField == "last_saved" || NumberColumn(sortField)
}

func searchLess(a, b SearchRow, sortField, direction string) bool {
	left, right := searchKey(a, sortField), searchKey(b, sortField)
	if left != right {
		if emptyLast(sortField) && (left == "" || right == "") {
			return right == ""
		}
		if direction == "desc" {
			return left > right
		}
		return left < right
	}
	return a.ID < b.ID // deterministic tie-breaker in either direction
}
