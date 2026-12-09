package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/homesheet/kept"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The one place in the library that knows which sheet column lands in which
// saved fact (docs/architecture/home-sheet.md). Which columns are kept at all is
// package kept's one list. The request, the run and the call reach the library
// through the neutral names below and know a column only by its declared ID,
// type and limits; a test keeps it so. The saved shape (ObservedFacts) and its
// readers are unchanged: a Home records that its details were read and that its
// names were read, not one flag a column, so a fill works on whole consent
// groups.

// The columns the Home library has a saved field for.
const (
	columnTempo   = kept.Tempo
	columnVaries  = kept.Varies
	columnLength  = kept.Length
	columnTracks  = kept.Tracks
	columnNames   = kept.Names
	columnMarkers = kept.Markers
)

// columnSaved says the library has a saved field of this column's type.
func columnSaved(column homesheet.Column) bool { return kept.Saved(column) }

// NumberColumn says a sheet column, by its declared ID, is a number the library
// keeps for each song: one a list can sort by and filter to a range of
// (home-songs-list B7, B8). The caller still checks that the Home declares it.
func NumberColumn(id string) bool {
	return id == columnTempo || id == columnLength || id == columnTracks
}

// rowColumnValue is a row's saved number for a number column, and false when it
// has none: the value is unknown, or the Home's details switch is off and the
// row carries no facts. The list's sort and ranges read a column only here.
func rowColumnValue(row SearchRow, id string) (float64, bool) {
	if row.Facts == nil {
		return 0, false
	}
	var value float64
	switch id {
	case columnTempo:
		value = row.Facts.TempoBPM
	case columnLength:
		value = row.Facts.LengthSeconds
	case columnTracks:
		value = float64(row.Facts.TrackCount)
	}
	return value, value > 0
}

// maxFillFileBytes is the largest project file a filler is asked to read.
const maxFillFileBytes = maxSongFileBytes

// fillGrant is what the Home's details consent lets a fill read: the details
// group under any active consent, the names group only when it covers names.
type fillGrant = songFactsGrant

// fillGrantOf is the grant a Home's state gives, and false when its consent is
// not active.
func fillGrantOf(state *workspace.AssistantProgramState) (fillGrant, bool) {
	return songFactsGrantOf(state)
}

// offeredGrant is the grant the offer to a Home that was never asked would give.
var offeredGrant = fillGrant{names: true}

// neverAsked says the Home holds no consent, given or switched off.
func neverAsked(state *workspace.AssistantProgramState) bool {
	return state.GetSongDetailsConsent().State() == workspace.SongDetailsNone
}

// consentGivenAt is when the Home's current consent was given (switching the
// details on again gives a new one), or the zero time when it has none.
func consentGivenAt(state *workspace.AssistantProgramState) time.Time {
	if consent := state.GetSongDetailsConsent(); consent != nil {
		return consent.GrantedAt
	}
	return time.Time{}
}

// writable says the Home takes a new answer from its owner.
func (s *Store) writable(scope Scope) bool {
	home, err := s.workspaces.Get(scope.HomeID)
	return err == nil && home != nil && s.providerWritable(scope, home)
}

// detailsOn says the Home's consent is active.
func detailsOn(state *workspace.AssistantProgramState) bool {
	_, on := fillGrantOf(state)
	return on
}

func (g songFactsGrant) allows(group string) bool {
	return group == homesheet.GroupDetails || (group == homesheet.GroupNames && g.names)
}

// widenGroups adds the groups a saved value is always written with: names are
// saved beside the details of the same file, so reading names reads both.
func widenGroups(groups []string) []string {
	if slices.Contains(groups, homesheet.GroupNames) && !slices.Contains(groups, homesheet.GroupDetails) {
		return append([]string{homesheet.GroupDetails}, groups...)
	}
	return groups
}

// groupsWanted says an observation's current dated file has no saved value yet
// for one of the groups. A file recorded as too large or unreadable is not
// wanted again until it changes.
func groupsWanted(observed Observation, groups []string) bool {
	if !usableObservation(observed) || observed.FileModifiedAt.IsZero() {
		return false
	}
	return factsWanted(observed.Facts, slices.Contains(groups, homesheet.GroupNames))
}

// datedFileAttaches says a file belongs on this observation: the format the
// listing gave it, one of its listed files, and the save time that dates it.
func datedFileAttaches(observed Observation, file FactsSource) bool {
	return factsCanAttach(observed, file)
}

// fillAuthorityNoGate says the root is still the connected one the rows were
// resolved under and the Home's consent still covers the grant. The caller holds
// the root gate.
func (r *Roots) fillAuthorityNoGate(scope Scope, root Root, grant fillGrant) bool {
	return r.songFactsAuthorityNoGate(scope, root, grant)
}

// rowRead is what one row's file gave: checked cells, or why it gave nothing.
// Asked are the columns the filler was asked for.
type rowRead struct {
	fillRow
	Asked   []string
	Cells   map[string]homesheet.Cell
	Names   bool
	NotRead string
}

// empty says the file was read and nothing in it is kept for any column.
func (read rowRead) empty() bool {
	saved := read.savedRead()
	return saved.NotRead == "" && saved.Facts.empty() && saved.Names.empty()
}

// over keeps what was saved from the same file for a details column this read
// did not ask for: a filler that fills some of them never blanks the others.
func (read rowRead) over(stored *ObservedFacts, facts SongFacts) SongFacts {
	if stored == nil || read.NotRead != "" {
		return facts
	}
	if !slices.Contains(read.Asked, columnTempo) {
		facts.TempoBPM, facts.TempoVaries = stored.TempoBPM, stored.TempoVaries
	}
	if !slices.Contains(read.Asked, columnLength) {
		facts.LengthSeconds = stored.LengthSeconds
	}
	if !slices.Contains(read.Asked, columnTracks) {
		facts.TrackCount = stored.TrackCount
	}
	return facts
}

// savedRead turns checked cells into what the library stores, with the stored
// facts' own rules: a tempo is kept to 0.1, a length and a time to 0.001, zero
// is unknown, "varies" needs a tempo.
func (read rowRead) savedRead() songFactsRead {
	saved := songFactsRead{songFactsTarget: songFactsTarget{Relative: read.Relative, FolderIdentity: read.FolderIdentity,
		Format: read.Format, File: read.File}, NotRead: read.NotRead, Other: read.Other}
	if read.NotRead != "" {
		return saved
	}
	facts := SongFacts{}
	if tempo := math.Round(read.Cells[columnTempo].Number*10) / 10; tempo >= minSongTempo && tempo <= maxSongTempo {
		facts.TempoBPM = tempo
		facts.TempoVaries = read.Cells[columnVaries].Flag
	}
	if length := math.Round(read.Cells[columnLength].Number*1000) / 1000; length > 0 && length <= maxSongLength {
		facts.LengthSeconds = length
	}
	if tracks := read.Cells[columnTracks].Number; tracks > 0 && tracks <= maxSongTrackCount {
		facts.TrackCount = int(tracks)
	}
	if facts.valid() {
		saved.Facts = facts
	}
	if !read.Names || read.Other {
		return saved // Names are kept only for the file that dates the song.
	}
	names := &SongNames{TracksLeftOut: read.Cells[columnNames].LeftOut, MarkersLeftOut: read.Cells[columnMarkers].LeftOut}
	if texts := read.Cells[columnNames].Texts; len(texts) > 0 {
		names.Tracks = slices.Clone(texts)
	}
	for _, item := range read.Cells[columnMarkers].Timed {
		at := math.Round(item.At*1000) / 1000
		marker := SongMarker{Name: item.Text, At: at}
		if end := math.Round(item.End*1000) / 1000; end > at && end <= maxSongLength {
			marker.End = end
		}
		names.Markers = append(names.Markers, marker)
	}
	if !names.valid() {
		names = &SongNames{} // Read under names, with none that can be kept.
	}
	saved.Names = names
	return saved
}

// fillRowName is the name a progress report gives a row: its folder's name, or
// its file's without extension for one kept directly in the fed folder.
func fillRowName(row fillRow) string {
	file := row.File
	if file.File == "" && len(row.Alternates) > 0 {
		file.File = row.Alternates[0] // Not resolved yet.
	}
	return songFactsName(songFactsTarget{Relative: row.Relative, File: file})
}

// saveRows writes what a fill read, in one fenced Home write keyed by the fill,
// so a retry is a replay. A Home whose consent went off, or no longer covers
// what was read, takes none of it. A library too full for names keeps the
// numbers. moved are the rows whose listing no longer names the file they were
// read from; nothing of theirs is kept. A song's other file that no longer
// belongs is dropped without a word when the row has a dated file to speak for
// it.
func (r *Roots) saveRows(scope Scope, key string, reads []rowRead, grant fillGrant) (moved []string, err error) {
	moved, err = r.saveRowsWith(scope, key, reads, grant, false)
	if errors.Is(err, ErrLimit) && slices.ContainsFunc(reads, func(read rowRead) bool { return read.Names }) {
		logger.Warn("Project library is too full to keep names; keeping the numbers", logger.Fields{"home_id": scope.HomeID})
		return r.saveRowsWith(scope, key+":counts", reads, grant, true)
	}
	return moved, err
}

func (r *Roots) saveRowsWith(scope Scope, key string, reads []rowRead, grant fillGrant, counts bool) ([]string, error) {
	converted := make([]songFactsRead, 0, len(reads))
	for _, read := range reads {
		converted = append(converted, read.savedRead())
	}
	if counts {
		converted = namesAsCounts(converted)
	}
	payload, err := json.Marshal(converted)
	if err != nil {
		return nil, ErrCorrupt
	}
	sum := sha256.Sum256(payload)
	op := operation{key: key, action: "fill_rows", digest: hex.EncodeToString(sum[:])}
	var moved []string
	for attempt := 0; attempt < 3; attempt++ {
		doc, err := r.library.Read(scope)
		if err != nil {
			return nil, err
		}
		_, replay, err := r.library.mutateWithHomePolicy(scope, doc.Revision, op,
			func(state *workspace.AssistantProgramState, _ *workspace.Workspace) bool {
				live, ok := fillGrantOf(state)
				return ok && live.covers(grant)
			}, func(current *Document) (string, error) {
				wrote := false
				moved = nil
				// This closure runs again on a conflict: it cuts copies, never reads.
				room := max(0, maxLibraryNamesBytes-libraryNamesSize(current))
				for i, read := range converted {
					observed := rowObservation(current, reads[i].fillRow)
					if read.Other {
						switch {
						case observed != nil && otherFactsCanAttach(*observed, read.File):
							wrote = keepOtherFacts(observed, read) || wrote
						case !reads[i].Dated:
							moved = append(moved, reads[i].EntryID)
						}
						continue
					}
					if observed == nil || !datedFileAttaches(*observed, read.File) {
						moved = append(moved, reads[i].EntryID)
						continue
					}
					if !attachWanted(observed.Facts, read) {
						// The numbers of the same file stay; names were asked for and
						// the file gave none, so it is not asked for again.
						if read.NotRead != "" && reads[i].Names && observed.Facts.NotRead == "" && observed.Facts.Names == nil {
							observed.Facts.Names = &SongNames{}
							wrote = true
						}
						continue // Saved since, by another read of the same file.
					}
					if read.Names != nil {
						read.Names = cutSongNames(read.Names, room)
					}
					observed.Facts = &ObservedFacts{SongFacts: reads[i].over(observed.Facts, read.Facts),
						Names: read.Names.clone(), NotRead: read.NotRead, ReadFrom: read.File}
					wrote = true
					room = max(0, room-songNamesSize(read.Names))
				}
				if !wrote {
					return "", errNoFactsChange
				}
				return key, nil
			})
		switch {
		case errors.Is(err, errNoFactsChange):
			return moved, nil
		case errors.Is(err, ErrConflict) && !replay:
			continue // another write landed first; reapply on the fresh document
		case err != nil:
			return nil, err
		}
		return moved, nil
	}
	return nil, ErrConflict
}

// rowObservation is the observation a row was resolved from, whatever scan last
// listed it, or nil.
func rowObservation(doc *Document, row fillRow) *Observation {
	for i := range doc.Entries {
		for j := range doc.Entries[i].Observations {
			o := &doc.Entries[i].Observations[j]
			if o.RootID == row.RootID && o.RelativeFolder == row.Relative && o.FileIdentity == row.FolderIdentity {
				return o
			}
		}
	}
	return nil
}
