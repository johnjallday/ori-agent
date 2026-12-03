// Package kept names the sheet columns a Home's library keeps a value for
// (docs/architecture/home-sheet.md). It is the one list of them. The library's
// fill (projectlibrary/sheet_columns.go) saves only these, a plugin dashboard's
// Home reads send only these, and a declared file tree may name only the ones
// the Project shelf shows as columns, so a column one of them accepts is a
// column the others know. The generic sheet code (package homesheet) names no
// column; it imports nothing from here.
package kept

import "github.com/johnjallday/ori-agent/internal/homesheet"

// The columns the library has a saved field for.
const (
	Tempo   = "tempo_bpm"
	Varies  = "tempo_varies"
	Length  = "length_seconds"
	Tracks  = "track_count"
	Names   = "track_names"
	Markers = "markers"
)

// The Project shelf's fact kinds: the shelf's own columns, and the kinds a
// Home's project card words (projecttemplates.ProjectCardFact*) and the
// browser's factCell take.
const (
	KindTempo  = "tempo"
	KindLength = "length"
	KindTracks = "track_count"
)

type column struct {
	kind  string // The shelf's column for it, or "" when the shelf has none.
	typ   string
	group string
}

// A flag (tempo_varies) is written inside Tempo, never in a column of its own,
// and the names group is never shown in a row: neither has a shelf kind.
var columns = map[string]column{
	Tempo:   {kind: KindTempo, typ: homesheet.TypeNumber, group: homesheet.GroupDetails},
	Varies:  {typ: homesheet.TypeFlag, group: homesheet.GroupDetails},
	Length:  {kind: KindLength, typ: homesheet.TypeNumber, group: homesheet.GroupDetails},
	Tracks:  {kind: KindTracks, typ: homesheet.TypeInteger, group: homesheet.GroupDetails},
	Names:   {typ: homesheet.TypeTextList, group: homesheet.GroupNames},
	Markers: {typ: homesheet.TypeTimedTextList, group: homesheet.GroupNames},
}

// Saved says the library keeps a value for this column: a known ID with the
// type the library saves it as.
func Saved(c homesheet.Column) bool {
	known, ok := columns[c.ID]
	return ok && known.typ == c.Type
}

// ShelfKind is the shelf column that shows this column's value: a saved column
// of the details group that the shelf has a column of its own for. "" for
// every other column.
func ShelfKind(c homesheet.Column) string {
	known, ok := columns[c.ID]
	if !ok || known.typ != c.Type || known.group != c.ConsentGroup {
		return ""
	}
	return known.kind
}
