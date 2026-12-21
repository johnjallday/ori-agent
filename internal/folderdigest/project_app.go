package folderdigest

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Runtime capability requirements, not install recommendations. All identifiers
// are inert data on a reviewed tool row. Discovery, installation, desktop open,
// and reading or sharing a snapshot each have separate authority checks.
type resumePolicy struct {
	HomePluginID, ProgramID, ManagerRole, HomeSince     string
	ReaderPluginID, ServiceID, ProjectRole, ReaderSince string
	BlueprintSince                                      int
	BundleID, TeamID                                    string
	assistant                                           assistantPolicy
}

// Only literal identifiers, never signing requirement expressions.
var bundleIdentity = regexp.MustCompile(`^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$`)
var publisherTeam = regexp.MustCompile(`^[A-Z0-9]{10}$`)

func (p resumePolicy) valid() bool {
	return p.HomePluginID != "" && p.ProgramID != "" && p.ManagerRole != "" && p.HomeSince != "" &&
		p.ReaderPluginID != "" && p.ServiceID != "" && p.ReaderSince != "" && p.ProjectRole != "" && p.BlueprintSince > 0 &&
		bundleIdentity.MatchString(p.BundleID) && publisherTeam.MatchString(p.TeamID)
}

// ProjectApp joins a reviewed tool to its exact project format and blueprint.
// It is host-only; HTTP projections must not serialize the policy or bundle list.
type ProjectApp struct {
	resumePolicy
	Name, Format, Extension, BlueprintID string
	Bundles                              []string
}

func (a ProjectApp) AcceptsFile(name string) bool {
	return a.Extension != "" && strings.EqualFold(filepath.Ext(name), a.Extension)
}

func (a ProjectApp) RecentSource() string  { return a.Name + "’s last-written Recent Projects list" }
func (a ProjectApp) RecentPanelID() string { return a.Format + "-recent-projects" }

func ProjectAppForHome(providerID, programID string) (ProjectApp, bool) {
	return selectProjectApp(capabilityRows, func(a ProjectApp) bool {
		return a.HomePluginID == providerID && a.ProgramID == programID
	})
}

func ProjectAppForReader(pluginID string) (ProjectApp, bool) {
	return selectProjectApp(capabilityRows, func(a ProjectApp) bool { return a.ReaderPluginID == pluginID })
}

// IsTargetedProjectFile only selects which attachments to stamp at review time;
// the stamp alone is not permission to open a file, read recents, or share it.
func IsTargetedProjectFile(name string) bool {
	_, ok := selectProjectApp(capabilityRows, func(a ProjectApp) bool { return a.AcceptsFile(name) })
	return ok
}

// Recognition alone is not enough. Only an explicitly reviewed binding for
// an offered file extension and matching regular-file marker may be selected.
// Never guess between two apps for a Home, two services, or two file types.
func selectProjectApp(rows []CapabilityRow, match func(ProjectApp) bool) (ProjectApp, bool) {
	var found ProjectApp
	for _, row := range rows {
		if row.Offer == nil || row.Blueprint.BlueprintID == "" {
			continue
		}
		for _, tool := range row.Tools {
			p := tool.resume
			if !p.valid() || len(tool.AppBundles) == 0 || tool.ToolName == "" || tool.Match != ToolByExtension || !slices.Contains(row.Offer.ProjectExtensions, tool.Value) {
				continue
			}
			for _, m := range row.Markers {
				if m.Kind != MarkerGlob || m.ProjectBundle || m.ProjectFormat == "" || m.Name != "*"+tool.Value {
					continue
				}
				a := ProjectApp{resumePolicy: p, Name: tool.ToolName, Format: m.ProjectFormat, Extension: tool.Value, BlueprintID: row.Blueprint.BlueprintID}
				if !match(a) {
					continue
				}
				if found.Name != "" {
					return ProjectApp{}, false
				}
				a.Bundles = slices.Clone(tool.AppBundles)
				found = a
			}
		}
	}
	return found, found.Name != ""
}
