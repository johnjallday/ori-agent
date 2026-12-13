package projectlibrary

import (
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// SongNames are the names a person typed into a project: its track names and
// its markers and regions. They are read only under a consent that covers
// names, are kept apart from SongFacts (the numbers) so that nothing which
// shows numbers can show them by accident, and are data: stored and shown as
// text, never interpreted. A song read under numbers only has no SongNames.
type SongNames struct {
	Tracks []string `json:"tracks,omitempty"`
	// TracksLeftOut and MarkersLeftOut count the usable entries a cap cut off,
	// for "and K more".
	TracksLeftOut  int          `json:"tracks_left_out,omitempty"`
	Markers        []SongMarker `json:"markers,omitempty"`
	MarkersLeftOut int          `json:"markers_left_out,omitempty"`
}

// empty says no name was read, or none could be kept.
func (n *SongNames) empty() bool {
	return n == nil || (len(n.Tracks)+len(n.Markers) == 0 && n.TracksLeftOut+n.MarkersLeftOut == 0)
}

// SongMarker is one marker or region, in project order. A region has an End
// after its At (both in seconds); a marker has none.
type SongMarker struct {
	Name string  `json:"name,omitempty"`
	At   float64 `json:"at"`
	End  float64 `json:"end,omitempty"`
}

// NotReadNoGrammar is shown for a song whose project format no reviewed app
// plugin reads at all: it is known from the format, so it is never stored. (The
// value keeps the name stored data and the page already use.) A format a
// reviewed plugin owns but that plugin has no reader for is not this: it is
// told as an update (ReaderUpdatePlugin), because installing a newer plugin
// would read it.
const NotReadNoGrammar = "no_grammar"

// SongLearned is what a song's own page shows under "Learned from the project
// file": the names read from the file that dates it, or why it was not read
// (NotReadTooLarge, NotReadUnreadable or NotReadNoGrammar). It is shown to the
// person on the song card and the shelf's detail. Only an explicit batch tag
// ask also uses learnedFrom for the lead; rows, roster and tools stay numeric.
type SongLearned struct {
	SongNames
	NotRead string `json:"not_read,omitempty"`
}

// learnedFrom is the learned section of one song, from the usable source that
// dates it (the newest save, the same rule that picks the facts a row shows). It
// is nil unless the Home's consent is active: names appear only under a consent
// that covers them, and a reason appears whenever the Home reads at all. A song
// the pass has not reached yet shows nothing.
func learnedFrom(entry Entry, roots map[string]Root, inactive map[string]bool, consent *workspace.SongDetailsConsent) *SongLearned {
	if !consent.Active() {
		return nil
	}
	var dating *Observation
	for i := range entry.Observations {
		observed := &entry.Observations[i]
		root := roots[observed.RootID]
		usable := root.RevokedAt == nil && !inactive[root.ID] &&
			(observed.Availability == "available" || observed.Availability == "ambiguous")
		if !usable || observed.FileModifiedAt.IsZero() {
			continue
		}
		if dating == nil || observed.FileModifiedAt.After(dating.FileModifiedAt) {
			dating = observed
		}
	}
	if dating == nil {
		return nil
	}
	switch facts := dating.Facts; {
	case facts == nil:
		if !formatHasReviewedPlugin(dating.Format) {
			return &SongLearned{NotRead: NotReadNoGrammar}
		}
		return nil
	case facts.NotRead != "":
		return &SongLearned{NotRead: facts.NotRead}
	case facts.Names != nil && consent.CoversNames():
		return &SongLearned{SongNames: *facts.Names.clone()}
	}
	return nil
}

// LearnedSong is one song of one folder as that folder's own agent may be given
// it for a turn: its name, the numbers, and, under a consent that covers names,
// the names read from its project file, or why it was not read (NotRead). It is
// projected only into scoped song references; rows, the roster and the
// Manager's tools never carry it.
type LearnedSong struct {
	Name    string
	Facts   *SongFacts
	Names   *SongNames
	NotRead string
}

// ReferenceSong adapts an already consent-checked projection for the shared
// bounded, fenced reference. It never looks up more information about a song.
func (s LearnedSong) ReferenceSong() folderlook.Song {
	turn := folderlook.Song{Name: s.Name, NotRead: s.NotRead}
	if f := s.Facts; f != nil {
		turn.TempoBPM, turn.TempoVaries = f.TempoBPM, f.TempoVaries
		turn.LengthSeconds, turn.TrackCount = f.LengthSeconds, f.TrackCount
	}
	if n := s.Names; n != nil {
		turn.Tracks, turn.TracksLeftOut = slices.Clone(n.Tracks), n.TracksLeftOut
		turn.MarkersLeftOut = n.MarkersLeftOut
		for _, m := range n.Markers {
			turn.Markers = append(turn.Markers, folderlook.SongMarker{Name: m.Name, At: m.At, End: m.End})
		}
	}
	return turn
}

// Empty says the song's file was read under a names consent and held nothing
// that is kept.
func (s LearnedSong) Empty() bool {
	return s.NotRead == "" && s.Names != nil && s.Names.empty() && (s.Facts == nil || s.Facts.empty())
}

// maxLearnedSongs bounds how many songs one folder's reading returns.
const maxLearnedSongs = 500

// LearnedSongsInRoot lists the songs the library holds under one root, with what
// was learned from each: nothing at all unless the Home's consent is active, the
// numbers under any consent, and names only when it covers them. Songs are
// ordered by name. Only the usable source of each song in that root counts, by
// the same rule that dates a song anywhere else.
func (s *Store) LearnedSongsInRoot(scope Scope, rootID string) ([]LearnedSong, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return nil, err
	}
	consent := state.GetSongDetailsConsent()
	if !consent.Active() || rootID == "" {
		return nil, nil
	}
	views := newProjectionMaps(doc, state)
	var songs []LearnedSong
	for _, entry := range doc.KeptEntries() {
		inRoot := entry
		inRoot.Observations = nil
		for _, observed := range entry.Observations {
			if observed.RootID == rootID {
				inRoot.Observations = append(inRoot.Observations, observed)
			}
		}
		if len(inRoot.Observations) == 0 {
			continue
		}
		row := s.projectSearchRowInRoot(scope, inRoot, views.roots, views.linked, views.inactive, rootID, true)
		if row.Availability != "available" && row.Availability != "ambiguous" {
			continue
		}
		song := LearnedSong{Name: row.Name, Facts: row.Facts}
		if learned := learnedFrom(inRoot, views.roots, views.inactive, consent); learned != nil {
			song.NotRead = learned.NotRead
			if learned.NotRead == "" {
				names := learned.SongNames
				song.Names = &names
			}
		}
		songs = append(songs, song)
	}
	sort.SliceStable(songs, func(i, j int) bool {
		a, b := strings.ToLower(songs[i].Name), strings.ToLower(songs[j].Name)
		return a < b
	})
	if len(songs) > maxLearnedSongs {
		songs = songs[:maxLearnedSongs]
	}
	return songs, nil
}

// LearnedSongForWorkspace is what the Home saved about the one song linked to
// workspaceID, as the Home's app assistant may be given it inside that song:
// its name, the numbers, and under a consent that covers them the names read
// from its project file, or why it was not read. It gives nothing unless the
// Home's consent is active, so the next task or turn after the switch goes off
// has none (assistant-reads-projects FR43). Only that one song: never another
// song's facts. ok is false when no song of this Home is linked to the workspace.
func (s *Store) LearnedSongForWorkspace(scope Scope, workspaceID string) (LearnedSong, bool, error) {
	doc, state, err := s.readSnapshot(scope)
	if err != nil {
		return LearnedSong{}, false, err
	}
	consent := state.GetSongDetailsConsent()
	if !consent.Active() || strings.TrimSpace(workspaceID) == "" {
		return LearnedSong{}, false, nil
	}
	views := newProjectionMaps(doc, state)
	for _, entry := range doc.Entries {
		if entry.Link == nil || entry.Link.WorkspaceID != workspaceID {
			continue
		}
		// The song's usable source that dates it, the rule every other reader uses.
		rootID := ""
		var newest time.Time
		for _, observed := range entry.Observations {
			root := views.roots[observed.RootID]
			usable := root.RevokedAt == nil && !views.inactive[root.ID] &&
				(observed.Availability == "available" || observed.Availability == "ambiguous")
			if usable && !observed.FileModifiedAt.IsZero() && (rootID == "" || observed.FileModifiedAt.After(newest)) {
				rootID, newest = observed.RootID, observed.FileModifiedAt
			}
		}
		if rootID == "" {
			return LearnedSong{}, false, nil
		}
		inRoot := entry
		inRoot.Observations = nil
		for _, observed := range entry.Observations {
			if observed.RootID == rootID {
				inRoot.Observations = append(inRoot.Observations, observed)
			}
		}
		row := s.projectSearchRowInRoot(scope, inRoot, views.roots, views.linked, views.inactive, rootID, true)
		song := LearnedSong{Name: row.Name, Facts: row.Facts}
		if learned := learnedFrom(inRoot, views.roots, views.inactive, consent); learned != nil {
			song.NotRead = learned.NotRead
			if learned.NotRead == "" {
				names := learned.SongNames
				song.Names = &names
			}
		}
		return song, true, nil
	}
	return LearnedSong{}, false, nil
}

// clone copies the names so a copy shares no slice with the original.
func (n *SongNames) clone() *SongNames {
	if n == nil {
		return nil
	}
	copied := *n
	copied.Tracks = slices.Clone(n.Tracks)
	copied.Markers = slices.Clone(n.Markers)
	return &copied
}

// valid is what the loader accepts of stored names: within every cap, every name
// one the reader could have kept, and times that make sense. A nil value is valid
// (the song was read under numbers only). The size budget is not checked here:
// it is a policy of the write that stores them, so that a document never turns
// unreadable because of how many names it holds.
func (n *SongNames) valid() bool {
	if n == nil {
		return true
	}
	if len(n.Tracks) > maxSongTracks || len(n.Markers) > maxSongMarkers ||
		n.TracksLeftOut < 0 || n.TracksLeftOut > maxSongLeftOut || n.MarkersLeftOut < 0 || n.MarkersLeftOut > maxSongLeftOut {
		return false
	}
	for _, name := range n.Tracks {
		if !validSongName(name) {
			return false
		}
	}
	for _, m := range n.Markers {
		if m.Name != "" && !validSongName(m.Name) {
			return false
		}
		if math.IsNaN(m.At) || math.IsInf(m.At, 0) || m.At < 0 || m.At > maxSongLength {
			return false
		}
		if m.End != 0 && (math.IsNaN(m.End) || math.IsInf(m.End, 0) || m.End <= m.At || m.End > maxSongLength) {
			return false
		}
	}
	return true
}

// Bounds on what is kept per song. The reader never holds more than these, so
// its memory does not grow with the file.
const (
	maxSongTracks    = 128
	maxSongMarkers   = 128
	maxSongNameRunes = 80
	// maxSongNameBytes bounds the JSON-escaped size of all track names, and of
	// all marker names, of one song.
	maxSongNameBytes = 12 << 10
	// maxSongLeftOut is where a left-out counter stops counting.
	maxSongLeftOut = 1 << 20
)

// songName cleans one name a project file holds, as every kept text is cleaned
// (homesheet.CleanText), to at most 80 runes. It returns false for a name that
// is empty afterwards or shaped like a path, which is dropped.
func songName(raw []byte) (string, bool) { return homesheet.CleanText(raw, maxSongNameRunes) }

// validSongName says a stored name is one songName could have produced, so a
// name that was kept is a name the document accepts.
func validSongName(name string) bool { return homesheet.ValidText(name, maxSongNameRunes) }

// maxLibraryNamesBytes bounds the stored names of every song in one library
// together, so a library full of long projects cannot crowd out its own listing
// (the document as a whole is capped at 8 MiB). 2 MiB holds about 80 songs with
// every name at its longest, or some two thousand ordinary ones. It is a
// variable so a test can lower it.
var maxLibraryNamesBytes = 2 << 20

// What a stored track or marker costs beyond its name: its JSON punctuation, and
// for a marker its two times and keys.
const (
	trackNameOverhead  = 4
	markerNameOverhead = 48
)

// songNamesSize is what a song's names cost against the library's names budget.
func songNamesSize(n *SongNames) int {
	if n == nil {
		return 0
	}
	size := 0
	for _, name := range n.Tracks {
		size += songNameCost(name) + trackNameOverhead
	}
	for _, m := range n.Markers {
		size += songNameCost(m.Name) + markerNameOverhead
	}
	return size
}

// libraryNamesSize is what every song's stored names cost together.
func libraryNamesSize(doc *Document) int {
	size := 0
	for i := range doc.Entries {
		for j := range doc.Entries[i].Observations {
			if facts := doc.Entries[i].Observations[j].Facts; facts != nil {
				size += songNamesSize(facts.Names)
			}
		}
	}
	return size
}

// cutSongNames returns a copy of names that costs at most room, dropping entries
// from the end of whichever list is larger and counting each as left out, so the
// reader shows "and K more". It never changes its argument: a write that runs
// again after a conflict cuts afresh.
func cutSongNames(names *SongNames, room int) *SongNames {
	if names == nil {
		return nil
	}
	cut := names.clone()
	trackBytes, markerBytes := 0, 0
	for _, name := range cut.Tracks {
		trackBytes += songNameCost(name) + trackNameOverhead
	}
	for _, m := range cut.Markers {
		markerBytes += songNameCost(m.Name) + markerNameOverhead
	}
	for trackBytes+markerBytes > room {
		switch {
		case len(cut.Markers) > 0 && (markerBytes >= trackBytes || len(cut.Tracks) == 0):
			last := cut.Markers[len(cut.Markers)-1]
			markerBytes -= songNameCost(last.Name) + markerNameOverhead
			cut.Markers = cut.Markers[:len(cut.Markers)-1]
			cut.MarkersLeftOut = addLeftOut(cut.MarkersLeftOut)
		case len(cut.Tracks) > 0:
			last := cut.Tracks[len(cut.Tracks)-1]
			trackBytes -= songNameCost(last) + trackNameOverhead
			cut.Tracks = cut.Tracks[:len(cut.Tracks)-1]
			cut.TracksLeftOut = addLeftOut(cut.TracksLeftOut)
		default:
			return cut
		}
	}
	if len(cut.Tracks) == 0 {
		cut.Tracks = nil
	}
	if len(cut.Markers) == 0 {
		cut.Markers = nil
	}
	return cut
}

// songNameCost is what a name costs against the stored-size budget: its bytes
// as they will be written in JSON.
func songNameCost(name string) int { return homesheet.TextCost(name) }

func addLeftOut(n int) int { return min(n+1, maxSongLeftOut) }

// namesAsCounts is the reads with each song's names reduced to how many there
// were: the song is still marked as read under names, and the card can say how
// many names there are without listing them. The numbers are untouched.
func namesAsCounts(reads []songFactsRead) []songFactsRead {
	out := make([]songFactsRead, len(reads))
	for i, read := range reads {
		out[i] = read
		if read.Names != nil {
			out[i].Names = &SongNames{
				TracksLeftOut:  min(len(read.Names.Tracks)+read.Names.TracksLeftOut, maxSongLeftOut),
				MarkersLeftOut: min(len(read.Names.Markers)+read.Names.MarkersLeftOut, maxSongLeftOut),
			}
		}
	}
	return out
}
