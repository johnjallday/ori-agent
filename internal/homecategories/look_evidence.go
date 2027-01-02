package homecategories

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

const folderNameClue = "Folder name includes “"

// Matches indexes the saved findings backed by a file type or project marker.
// A folder name alone is a hint. A linked checkout belongs under its main
// repository, and an unverified Git pointer still needs review.
func (l *Look) Matches() []int {
	var indices []int
	if l == nil {
		return nil
	}
	for i, row := range l.Rows {
		if row.Git == "directory" || (row.Git == "" && slices.ContainsFunc(row.Reasons, func(reason string) bool {
			return !strings.HasPrefix(reason, folderNameClue)
		})) {
			indices = append(indices, i)
		}
	}
	return indices
}

// Clues explain a possible fit, never recency, activity or ownership. Keep
// ordinary filenames out of the saved record even when the type is useful.
type clues struct {
	words, types string
	shape        folderdigest.Shape
}

var categoryClues = map[string]clues{
	"software":    {"software code repos repositories programming projects", ".go .rs .py .js .ts .java .cpp .swift .rb .cs .tsx .jsx", folderdigest.ShapeCode},
	"music":       {"music songs albums audio recordings mixes beats sessions", ".mp3 .flac .aiff .aif .m4a .wav .mid .midi .ogg", folderdigest.ShapeAudio},
	"video":       {"video videos episodes episode footage edits exports clips voice audio renders", ".mov .mp4 .m4v .mxf .webm .mkv .prproj .drp .fcpxml .aep .srt .wav", ""},
	"photography": {"photos pictures photography portraits shoots images", ".heic .jpg .jpeg .png .raw .dng .cr2 .nef .arw .tiff .xmp .lrcat", ""},
	"travel":      {"travel trips flights itinerary itineraries vacations bookings hotels tickets", ".gpx .kml .kmz .pkpass", ""},
	"writing":     {"writing manuscripts drafts novels essays chapters", ".md .doc .docx .pages .odt .rtf .tex .scriv", folderdigest.ShapeManuscript},
	"finance":     {"finance receipts invoices banking statements budget budgets investments", ".ofx .qfx .qif .qbo .gnucash .xlsx .csv", ""},
	"tax":         {"tax taxes taxation returns w2 1099 irs", ".txf .tax .tax2024 .tax2025 .tax2026", ""},
}

func categoryKind(category string) string {
	name := strings.ToLower(strings.Join(strings.Fields(category), " "))
	switch name {
	case "photos":
		return "photography"
	case "music production":
		return "music"
	case "software development":
		return "software"
	case "video production":
		return "video"
	}
	return name
}

func rules(category string) (clues, bool) {
	rule, ok := categoryClues[categoryKind(category)]
	return rule, ok
}

type evidence struct {
	rule    clues
	general bool
	markers []string
	formats map[string]bool
	types   map[string]int
}

func (e *evidence) observe(row *Finding, name string, dir bool) {
	if name == ".git" {
		if e.rule.shape == folderdigest.ShapeCode || e.general {
			row.Git = "pointer"
			if dir {
				row.Git = "directory"
			}
		}
		return
	}
	marker, found := folderdigest.MatchMarker(name, dir)
	if found && (e.general || (e.rule.shape != "" && marker.Shape == e.rule.shape)) {
		if marker.Shape == folderdigest.ShapeAudio && marker.ProjectFormat != "" {
			if e.formats == nil {
				e.formats = make(map[string]bool)
			}
			e.formats[marker.ProjectFormat] = true
			row.Recording = true
		}
		label := marker.Label + " (" + marker.Name + ")"
		if len(e.markers) < 4 && !slices.Contains(e.markers, label) {
			e.markers = append(e.markers, label)
		}
	}
	if dir && !marker.ProjectBundle {
		return
	}
	ext := strings.ToLower(filepath.Ext(name))
	if len(ext) < 2 || len(ext) > 12 || strings.IndexFunc(ext[1:], func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) >= 0 {
		return
	}
	e.types[ext]++
}

func (e *evidence) explain(row *Finding) {
	if !e.general {
		for _, word := range strings.FieldsFunc(strings.ToLower(filepath.Base(row.Path)), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
			if slices.Contains(strings.Fields(e.rule.words), word) {
				row.Reasons = append(row.Reasons, folderNameClue+word+"”")
				break
			}
		}
	}
	row.Reasons = append(row.Reasons, e.markers...)
	var kinds []string
	types := strings.Fields(e.rule.types)
	for ext, count := range e.types {
		audioProject := e.rule.shape == folderdigest.ShapeAudio && folderdigest.ShapeForExtension(ext) == folderdigest.ShapeAudio
		if e.general || audioProject || slices.Contains(types, ext) || (len(row.Reasons) > 0 && (ext == ".pdf" || ext == ".csv" || ext == ".ics")) {
			kinds = append(kinds, fmt.Sprintf("%d × %s", count, ext))
		}
	}
	slices.Sort(kinds)
	if len(kinds) > 0 {
		row.Reasons = append(row.Reasons, strings.Join(kinds[:min(len(kinds), 5)], ", "))
	}
}
