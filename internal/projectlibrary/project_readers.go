package projectlibrary

import (
	"sort"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// What the installed app plugins can do for a project format. Only a reviewed
// plugin counts: there is no operating-system sandbox on the plugin process, so
// the reviewed list is the gate. A plugin that declares only the reader an earlier
// Ori called (`project_facts`) still loads, and reads nothing.

// readableFormats are the formats an installed, reviewed app plugin fills a sheet
// for, for any Home, each with the plugin's name. Whether one Home's own sheet can
// be filled is its fill request's answer.
func readableFormats(installed []plugin.InstalledPlugin) map[string]string {
	formats := map[string]string{}
	for _, candidate := range installed {
		if _, reviewed := reviewedintegration.ForPlugin(candidate.Name); !reviewed || plugin.SheetFillBatchFiles(candidate) < 1 {
			continue
		}
		for _, format := range candidate.WorkspaceSurfaces.SheetFill.Formats {
			if name, taken := formats[format]; !taken || candidate.Name < name {
				formats[format] = candidate.Name
			}
		}
	}
	return formats
}

// ReaderDisplayName is the name, as the reviewed list gives it, of the app
// plugin that would read songs for the installed plugins: the first reviewed
// plugin by name that declares a reader or a filler. Empty when none does. The approval's
// words use it, so a person is told which plugin reads their project files
// (assistant-reads-projects FR44, FR45).
func ReaderDisplayName(installed []plugin.InstalledPlugin) string {
	best := ""
	for _, name := range readableFormats(installed) {
		if best == "" || name < best {
			best = name
		}
	}
	if best == "" {
		return ""
	}
	if entry, ok := reviewedintegration.ForPlugin(best); ok && entry.DisplayName != "" {
		return entry.DisplayName
	}
	return ""
}

// What ReaderStatus says about one project format.
const (
	// ReaderReady: a reviewed plugin's reader covers it.
	ReaderReady = "ready"
	// ReaderUpdatePlugin: the format's reviewed app plugin is installed and
	// enabled but has no reader for it; updating the plugin would add one (FR49).
	ReaderUpdatePlugin = "update_plugin"
	// ReaderNone: no installed plugin can read it.
	ReaderNone = "none"
)

// ReaderFor is ReaderStatus together with, for ReaderUpdatePlugin, the name of
// the plugin to update as the reviewed list gives it, so a sentence can say
// "Update <plugin> to read songs".
func ReaderFor(installed []plugin.InstalledPlugin, format string) (status, name string) {
	status = ReaderStatus(installed, format)
	if status != ReaderUpdatePlugin {
		return status, ""
	}
	key, ok := folderdigest.IntegrationKeyForProjectFormat(format)
	if !ok {
		return status, ""
	}
	entry, ok := reviewedintegration.Get(key)
	if !ok {
		return status, ""
	}
	return status, entry.DisplayName
}

// ReaderUpdateName is the name, as the reviewed list gives it, of an installed,
// enabled reviewed app plugin that declares no reader, so the page can say
// "Update <plugin> to read songs" where a Home's song details would be. It is
// empty when some installed plugin does read songs (nothing to update) and when
// no reviewed app plugin is installed. When several lack a reader, the first by
// plugin name.
func ReaderUpdateName(installed []plugin.InstalledPlugin) string {
	if len(readableFormats(installed)) > 0 {
		return ""
	}
	sorted := append([]plugin.InstalledPlugin(nil), installed...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
	for _, candidate := range sorted {
		if !candidate.Enabled {
			continue
		}
		if entry, reviewed := reviewedintegration.ForPlugin(candidate.Name); reviewed && entry.DisplayName != "" {
			return entry.DisplayName
		}
	}
	return ""
}

// ReaderStatus says whether the songs of format can be read through an
// installed app plugin.
func ReaderStatus(installed []plugin.InstalledPlugin, format string) string {
	if _, ok := readableFormats(installed)[format]; ok {
		return ReaderReady
	}
	key, ok := folderdigest.IntegrationKeyForProjectFormat(format)
	if !ok {
		return ReaderNone
	}
	entry, ok := reviewedintegration.Get(key)
	if !ok {
		return ReaderNone
	}
	for _, candidate := range installed {
		if candidate.Name == entry.PluginID && candidate.Enabled {
			return ReaderUpdatePlugin
		}
	}
	return ReaderNone
}
