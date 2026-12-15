package folderdigest

import (
	"path/filepath"
	"slices"
	"strings"
)

// AppCheck is how macOS must confirm an app before Ori opens a song in it.
// The check is host table data, never a request's or a plugin's.
type AppCheck string

const (
	// AppCheckFull verifies the whole app folder against its signature, data
	// files included. It is the default: an entry that names no check gets it.
	AppCheckFull AppCheck = ""
	// AppCheckProgram verifies the signed program, its identifier, its
	// publisher's team and its Info.plist, but not the other files in the app
	// folder: its data files and any code nested in it (frameworks, helpers,
	// extensions) are not verified (docs/architecture/project-library.md).
	AppCheckProgram AppCheck = "program"
)

// AppCopies says what Ori does when several copies of an app are installed.
type AppCopies string

const (
	// CopiesOne is the default: the app folder is found by its exact names, and
	// two different copies are refused without choosing either.
	CopiesOne AppCopies = ""
	// CopiesNewest lets the table's names hold one "*", checks every copy
	// whose folder fits them, and opens the song in the newest confirmed one.
	CopiesNewest AppCopies = "newest"
)

// openPolicy lets Ori open one Base's songs of one file type in one app, and
// nothing else: it is never a reader, a Recent Projects source, a studio
// resume or a snapshot policy (those keep requiring a whole resumePolicy).
// Host-reviewed data, never populated from a plugin manifest.
type openPolicy struct {
	// The Base whose songs this app opens.
	HomePluginID, ProgramID string
	// The identity macOS must confirm, and how.
	BundleID, TeamID string
	Check            AppCheck
	Copies           AppCopies
}

func (p openPolicy) valid() bool {
	return p.HomePluginID != "" && p.ProgramID != "" &&
		bundleIdentity.MatchString(p.BundleID) && publisherTeam.MatchString(p.TeamID) &&
		(p.Check == AppCheckFull || p.Check == AppCheckProgram) &&
		(p.Copies == CopiesOne || p.Copies == CopiesNewest)
}

// OpenApp is one app Ori may open a Base's songs in: the name and format a page
// draws with, the file type it opens, the names its app folder may have, and
// the identity and check macOS must confirm before every launch. It is
// host-only: an HTTP projection may carry Name and Format, never the
// identity, the team, the check, the copies rule or the folder names.
type OpenApp struct {
	Name, Format, Extension string
	Bundles                 []string
	BundleID, TeamID        string
	Check                   AppCheck
	Copies                  AppCopies
}

// AcceptsFile reports whether a project file of this name is of the app's
// file type (any case). A project folder's own entry (".") never is.
func (a OpenApp) AcceptsFile(name string) bool {
	return a.Extension != "" && strings.EqualFold(filepath.Ext(name), a.Extension)
}

// OpenAppForFile is the one app this Base opens a song's project file in,
// chosen by the file's type alone. False when no entry opens that type on the
// Base, and when two do: Ori never guesses between them. The file name is the
// song's own bound project file as the server holds it, never a request's.
func OpenAppForFile(providerID, programID, file string) (OpenApp, bool) {
	if providerID == "" || programID == "" {
		return OpenApp{}, false
	}
	var found OpenApp
	for _, entry := range openApps(capabilityRows) {
		if entry.HomePluginID != providerID || entry.ProgramID != programID || !entry.app.AcceptsFile(file) {
			continue
		}
		if found.Name != "" {
			return OpenApp{}, false
		}
		found = entry.app
	}
	return found, found.Name != ""
}

// BaseOpensSongs reports whether the table lets Ori open any of this Base's
// songs in an app. Which app opens one song is OpenAppForFile's answer.
func BaseOpensSongs(providerID, programID string) bool {
	for _, entry := range openApps(capabilityRows) {
		if providerID != "" && entry.HomePluginID == providerID && entry.ProgramID == programID {
			return true
		}
	}
	return false
}

type openEntry struct {
	openPolicy
	app OpenApp
}

// openApps reads every app Ori may open songs in from the host rows. An app
// whose tool has a whole resumePolicy is opened as it always has been: the
// full check and one copy, for the Base that policy names, and only for a
// file type its row offers. An app with an openPolicy instead is opened under
// that policy. A tool with both is a table mistake and opens nothing.
func openApps(rows []CapabilityRow) []openEntry {
	var entries []openEntry
	for _, row := range rows {
		for _, tool := range row.Tools {
			if tool.Match != ToolByExtension || tool.ToolName == "" || tool.Value == "" || len(tool.AppBundles) == 0 {
				continue
			}
			var policy openPolicy
			switch hasOpen := tool.open != (openPolicy{}); {
			case tool.resume.valid() && !hasOpen:
				if row.Offer == nil || row.Blueprint.BlueprintID == "" || !slices.Contains(row.Offer.ProjectExtensions, tool.Value) {
					continue
				}
				policy = openPolicy{HomePluginID: tool.resume.HomePluginID, ProgramID: tool.resume.ProgramID,
					BundleID: tool.resume.BundleID, TeamID: tool.resume.TeamID}
			case hasOpen && tool.resume == (resumePolicy{}) && tool.open.valid():
				policy = tool.open
			default:
				continue
			}
			for _, m := range row.Markers {
				if m.Kind != MarkerGlob || m.ProjectBundle || m.ProjectFormat == "" || m.Name != "*"+tool.Value {
					continue
				}
				entries = append(entries, openEntry{openPolicy: policy, app: OpenApp{
					Name: tool.ToolName, Format: m.ProjectFormat, Extension: tool.Value,
					Bundles: slices.Clone(tool.AppBundles), BundleID: policy.BundleID, TeamID: policy.TeamID,
					Check: policy.Check, Copies: policy.Copies,
				}})
			}
		}
	}
	return entries
}
