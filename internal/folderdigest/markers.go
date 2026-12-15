package folderdigest

import (
	"path/filepath"
	"strings"
)

// MarkerKind says how a marker row is matched against a directory entry.
type MarkerKind string

const (
	// MarkerFile matches a regular file with exactly this name.
	MarkerFile MarkerKind = "file"
	// MarkerDir matches a directory with exactly this name.
	MarkerDir MarkerKind = "dir"
	// MarkerGlob matches any entry, file or bundle directory, whose name fits
	// the pattern (filepath.Match syntax).
	MarkerGlob MarkerKind = "glob"
	// MarkerEntry matches a file or a directory with exactly this name. An
	// ordinary Git checkout keeps .git as a directory and a worktree keeps it
	// as a file; both mark a repository, and neither is opened to find out.
	MarkerEntry MarkerKind = "entry"
)

// Shape is what a marker says the folder is for. FR28 maps a shape to the
// blueprint a workspace created from the folder starts with.
type Shape string

const (
	ShapeCode       Shape = "code"
	ShapeAudio      Shape = "audio"
	ShapeManuscript Shape = "manuscript"
	ShapeCorpus     Shape = "corpus"
	ShapeNotes      Shape = "notes"
	// ShapeInbox is no marker's shape: it is what an attached root is when it is
	// neither a project Ori recognizes nor a collection (IsInbox), the landing
	// zone a File Janitor keeps tidy.
	ShapeInbox Shape = "inbox"
)

// Marker is one row of the host-owned project marker table (FR14). A
// candidate "has a marker" when an entry matching the row exists directly
// inside it.
type Marker struct {
	Name  string
	Kind  MarkerKind
	Shape Shape
	// Label is the plain-words name used in reason lines and evidence
	// summaries ("marker: git repository").
	Label string
	// ProjectFormat is inert, host-owned catalog identity for a recognized
	// project marker. It grants no plugin, project connection or execution.
	ProjectFormat string
	// LinkedDesktopDocument opts this format into the workspace Files open
	// action. Recognition alone is not permission to dispatch a document.
	LinkedDesktopDocument bool `json:"-"`
	// SummaryTitle and SummaryGuidance are inert copy for supported saved-file
	// summaries. They grant no reads, tools or runtime capability.
	SummaryTitle    string
	SummaryGuidance string
	// ProjectBundle allows a recognized project format to be a directory
	// marker. Other project-format globs match regular files only.
	ProjectBundle bool
	// Repository says the entry marks a version-control checkout. The scan
	// records it on the candidate even when a more specific marker names the
	// project. It is a name on disk: it does not prove the checkout is valid.
	Repository bool
	// Backup is the folder this format's app keeps its own older copies of a
	// project in, if it has one (IsBackupFolder).
	Backup BackupFolder `json:"-"`
}

// BackupFolder is where an app keeps its own older copies of a project: the
// folder's name, compared without regard to case, and where it may sit.
type BackupFolder struct {
	Name string
	// Anywhere says the folder may sit anywhere. Otherwise it is the app's
	// backup folder only directly inside a folder that holds the app's project
	// files.
	Anywhere bool
}

// IsBackupFolder is the one rule every scan asks of a folder it found inside
// the folder it started in: whether that folder is an app's own backup folder,
// which no scan lists as a song or goes into to look for songs. It is one
// when the table gives a format it directly holds project files of a backup
// folder of this name, and it sits where that app keeps one: anywhere, or
// directly inside a folder that holds that format's project files. held and
// parentHeld are the formats the folder and the folder it sits in directly
// hold project files of. A folder of that name anywhere else is any other
// folder. The folder a scan starts in is never asked: the folder it sits in
// is not the scan's to list.
func IsBackupFolder(name string, held, parentHeld map[string]bool) bool {
	for _, marker := range Markers {
		backup := marker.Backup
		if backup.Name == "" || marker.ProjectFormat == "" || !strings.EqualFold(name, backup.Name) || !held[marker.ProjectFormat] {
			continue
		}
		if backup.Anywhere || parentHeld[marker.ProjectFormat] {
			return true
		}
	}
	return false
}

// ProjectSummaryForFile reads summary copy from the same recognition table.
// It does not inspect content or let a plugin register another classifier.
func ProjectSummaryForFile(name string) (shape Shape, title, guidance string, ok bool) {
	base := strings.ToLower(filepath.Base(name))
	for _, marker := range Markers {
		if marker.Kind != MarkerGlob || marker.ProjectBundle || marker.SummaryTitle == "" {
			continue
		}
		if matched, err := filepath.Match(strings.ToLower(marker.Name), base); err == nil && matched {
			return marker.Shape, marker.SummaryTitle, marker.SummaryGuidance, true
		}
	}
	return "", "", "", false
}

// ReviewedAppName is the application whose project files a reviewed app plugin
// can read, as the tool table names it ("" when none is), so a screen can say
// whose files a Home reads without naming the application in code. The host
// does not read project files itself: this names the app, the plugin reads it.
func ReviewedAppName() string {
	for _, marker := range Markers {
		if marker.Kind != MarkerGlob || !strings.HasPrefix(marker.Name, "*.") {
			continue
		}
		if _, owned := IntegrationKeyForProjectFormat(marker.ProjectFormat); !owned {
			continue
		}
		extension := strings.ToLower(strings.TrimPrefix(marker.Name, "*"))
		for _, tool := range Tools {
			if tool.Match == ToolByExtension && strings.ToLower(tool.Value) == extension && tool.ToolName != "" {
				return tool.ToolName
			}
		}
	}
	return ""
}

// ProjectFormatFileType is the file type (".ext", lower case) of one recognized
// project format, and whether the table marks it as a project folder
// (ProjectBundle). It is how a song's listed format names the file type a song
// team must declare (plain-song-team). False for a format the table does not
// know or does not give one file type.
func ProjectFormatFileType(format string) (fileType string, bundle bool, ok bool) {
	for _, marker := range Markers {
		if marker.ProjectFormat == "" || marker.ProjectFormat != format || marker.Kind != MarkerGlob ||
			!strings.HasPrefix(marker.Name, "*.") || strings.ContainsAny(marker.Name[1:], "*?[") {
			continue
		}
		return strings.ToLower(marker.Name[1:]), marker.ProjectBundle, true
	}
	return "", false, false
}

// ProjectFormatLabel is the table's plain words for one project of a format
// ("Logic Pro project"), so a sentence about it names no app in code.
func ProjectFormatLabel(format string) string {
	for _, marker := range Markers {
		if marker.ProjectFormat != "" && marker.ProjectFormat == format {
			return marker.Label
		}
	}
	return ""
}

// ToolNameForFileType is the table's name for the app whose project files are
// of this type (".als" → the Ableton tool's name), or "" when the table names
// none, so a sentence about a team's file types names no app in code.
func ToolNameForFileType(fileType string) string {
	fileType = strings.ToLower(strings.TrimSpace(fileType))
	for _, tool := range Tools {
		if tool.Match == ToolByExtension && strings.ToLower(tool.Value) == fileType && tool.ToolName != "" {
			return tool.ToolName
		}
	}
	return ""
}

// IsProjectBundle reports whether name is a project folder the table
// recognizes: a format whose projects are folders (a Logic project is a folder
// named <song>.logicx). Only such a folder may stand where a project file does,
// and Ori never reads inside it or follows a link to it.
func IsProjectBundle(name string) bool {
	marker, ok := MatchMarker(name, true)
	return ok && marker.ProjectBundle && marker.ProjectFormat != ""
}

// The Markers table itself lives in tables.go, the package's data-only file.

// matches reports whether one directory entry satisfies the marker row.
func (m Marker) matches(name string, isDir bool) bool {
	switch m.Kind {
	case MarkerFile:
		return !isDir && name == m.Name
	case MarkerDir:
		return isDir && name == m.Name
	case MarkerEntry:
		return name == m.Name
	case MarkerGlob:
		if m.ProjectFormat != "" && isDir && !m.ProjectBundle {
			return false
		}
		// Project extension globs match case-insensitively,
		// while exact-name manifests above keep their original case.
		ok, err := filepath.Match(strings.ToLower(m.Name), strings.ToLower(name))
		return err == nil && ok
	}
	return false
}

// ProjectFormatOption describes a catalog-only marker choice, not an
// installed blueprint, project creator, or permission to read a DAW file.
type ProjectFormatOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// ProjectFormatOptions exposes bounded choices from the same marker table
// used by discovery/validation, without hardcoding plugin names in the Home.
func ProjectFormatOptions() []ProjectFormatOption {
	options := make([]ProjectFormatOption, 0, 8)
	seen := make(map[string]bool)
	for _, marker := range Markers {
		if marker.ProjectFormat != "" && !seen[marker.ProjectFormat] && len(options) < 16 {
			options = append(options, ProjectFormatOption{ID: marker.ProjectFormat, Label: marker.Label})
			seen[marker.ProjectFormat] = true
		}
	}
	return options
}

// IntegrationKeyForProjectFormat names the reviewed integration whose project
// files are of this catalog format, from the same host-owned table discovery
// uses: a marker of that format whose extension one capability offer lists as
// supported by its integration. A format no reviewed integration supports (for
// example Logic or Ableton today) returns false, so nothing is ever offered as
// a cure for it.
func IntegrationKeyForProjectFormat(format string) (string, bool) {
	if format == "" {
		return "", false
	}
	for _, row := range capabilityRows {
		if row.Offer == nil || row.Offer.IntegrationKey == "" {
			continue
		}
		for _, marker := range row.Markers {
			if marker.ProjectFormat != format {
				continue
			}
			for _, extension := range row.Offer.ProjectExtensions {
				if strings.EqualFold(marker.Name, "*"+extension) {
					return row.Offer.IntegrationKey, true
				}
			}
		}
	}
	return "", false
}

// MatchMarker returns the highest-precedence marker row that one entry
// satisfies, if any. Callers keep the first hit across a folder's entries in
// table order, which markerRank makes cheap.
// KnownProjectFormat validates a catalog format against the one host-owned
// marker table, rather than hardcoding any plugin domain into callers.
func KnownProjectFormat(format string) bool {
	if format == "" {
		return false
	}
	for _, marker := range Markers {
		if marker.ProjectFormat == format {
			return true
		}
	}
	return false
}

// ProjectFormatAppName is the application a catalog project format belongs to,
// as the tool table names it ("" when the table names none), from the format's
// file marker: the words a sentence uses for files of that format.
func ProjectFormatAppName(format string) string {
	if format == "" {
		return ""
	}
	for _, marker := range Markers {
		if marker.ProjectFormat != format || marker.Kind != MarkerGlob || !strings.HasPrefix(marker.Name, "*.") {
			continue
		}
		if tool, ok := ToolForExtension(filepath.Ext(marker.Name)); ok && tool.ToolName != "" {
			return tool.ToolName
		}
	}
	return ""
}

func MatchMarker(name string, isDir bool) (Marker, bool) {
	for _, m := range Markers {
		if m.matches(name, isDir) {
			return m, true
		}
	}
	return Marker{}, false
}

// markerRank is the row index of a marker, used to keep the most specific
// marker when a folder carries several.
func markerRank(m Marker) int {
	for i, row := range Markers {
		if row.Name == m.Name && row.Kind == m.Kind {
			return i
		}
	}
	return len(Markers)
}

// ToolMatch says which candidate attribute a tool row is compared against.
type ToolMatch string

const (
	// ToolByExtension compares the row's value against a dominant or present
	// file extension (".tex").
	ToolByExtension ToolMatch = "extension"
	// ToolByMarker compares the row's value against a marker name ("go.mod").
	ToolByMarker ToolMatch = "marker"
	// ToolByApp has no file signal: the row is reached only through an
	// installed application's name.
	ToolByApp ToolMatch = "app"
)

// Tool is one row of the shared host-owned tool table (FR36). The saved-app
// producer and the folder producer both read it, so a tool is added once.
type Tool struct {
	Match ToolMatch
	Value string
	// AppNames are the application names the saved-app observation reports
	// for this tool, compared case-insensitively.
	AppNames []string
	// ToolID is the stable identity used to dedupe proposals across producers.
	ToolID string
	// ToolName is the display name used in the hypothesis text.
	ToolName string
	// HypothesisText is the candidate fact proposed to the dossier.
	HypothesisText string
	// AppBundles are the application bundle names that mean this tool is
	// installed, looked for directly inside an Applications folder. A name may
	// hold one "*" (filepath.Match syntax) for bundles that carry a version or
	// edition. A row without any is never reported as installed.
	AppBundles []string
	// TemplateFolders names the folders, inside the application's own settings
	// folder, that hold its templates. It is display data for a consent
	// review: host code never opens them, the application's plugin lists them.
	TemplateFolders []string
	// resume is host-reviewed metadata, never populated from plugin manifests
	// or exposed as part of a saved-app observation.
	resume resumePolicy
	// open lets Ori open a Base's songs of this tool's file type in its app,
	// and nothing else (open_app.go). A tool has resume or open, never both.
	open openPolicy
}

// ProjectCapabilityFor returns an offer only when the project's marker (or
// dominant extension when unmarked) matches an eligible tool in that row.
// Shape alone is insufficient: sharing an audio shape does not make every
// tool eligible for the same integration. Portfolios use shape separately.
func ProjectCapabilityFor(shape Shape, markerName, dominantExtension string) (CapabilityRow, bool) {
	row, ok := CapabilityForShape(shape)
	if !ok || row.Offer == nil {
		return CapabilityRow{}, false
	}
	extension := strings.ToLower(dominantExtension)
	if markerName != "" {
		extension = ""
		for _, marker := range row.Markers {
			if marker.Name == markerName && marker.Kind == MarkerGlob {
				extension = strings.ToLower(filepath.Ext(marker.Name))
				break
			}
		}
	}
	for _, allowed := range row.Offer.ProjectExtensions {
		if extension == allowed {
			return row, true
		}
	}
	return CapabilityRow{}, false
}

// ShapeForExtension reports the host-recognized project shape of a picked
// file. Tool-only rows without a shape are not project evidence.
func ShapeForExtension(extension string) Shape {
	extension = strings.ToLower(extension)
	for _, row := range capabilityRows {
		if row.Shape == "" {
			continue
		}
		for _, marker := range row.Markers {
			if marker.Kind == MarkerGlob && strings.EqualFold(filepath.Ext(marker.Name), extension) {
				return row.Shape
			}
		}
		for _, tool := range row.Tools {
			if tool.Match == ToolByExtension && tool.Value == extension {
				return row.Shape
			}
		}
	}
	return ""
}

// ToolForApp returns the tool row an installed application's name belongs
// to, if the table has one.
func ToolForApp(appName string) (Tool, bool) {
	appName = strings.TrimSpace(appName)
	if appName == "" {
		return Tool{}, false
	}
	for _, t := range Tools {
		for _, name := range t.AppNames {
			if strings.EqualFold(name, appName) {
				return t, true
			}
		}
	}
	return Tool{}, false
}

// The Tools table itself lives in tables.go, the package's data-only file.

// ToolForExtension returns the tool row for a file extension (".tex" or
// "tex"), if the table has one.
func ToolForExtension(ext string) (Tool, bool) {
	ext = strings.ToLower(strings.TrimSpace(ext))
	if ext != "" && !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	for _, t := range Tools {
		if t.Match == ToolByExtension && t.Value == ext {
			return t, true
		}
	}
	return Tool{}, false
}

// ToolForMarker returns the tool row for a marker name ("go.mod"), if the
// table has one. Glob markers ("*.bib") are looked up by their extension.
func ToolForMarker(m Marker) (Tool, bool) {
	if m.Kind == MarkerGlob {
		return ToolForExtension(filepath.Ext(m.Name))
	}
	name := strings.ToLower(m.Name)
	for _, t := range Tools {
		if t.Match == ToolByMarker && t.Value == name {
			return t, true
		}
	}
	return Tool{}, false
}

// ToolByID returns the tool row with the given identity.
func ToolByID(id string) (Tool, bool) {
	id = strings.ToLower(strings.TrimSpace(id))
	for _, t := range Tools {
		if t.ToolID == id {
			return t, true
		}
	}
	return Tool{}, false
}
