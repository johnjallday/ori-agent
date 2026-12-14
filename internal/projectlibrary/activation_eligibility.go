package projectlibrary

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// InstalledPluginSource must be the host's live plugin manager, not a caller-
// supplied manifest or a browser-selected template. Eligibility is inert: it
// never issues a selection, installs a provider, creates a workspace or staffs
// an agent. A reviewed activation must perform its own fresh authority check.
type InstalledPluginSource interface {
	List() ([]plugin.InstalledPlugin, error)
}

type ActivationEligibility struct {
	MapMove        *MapMoveOffer                      `json:"map_move,omitempty"`
	MapGroups      []projectconnection.MapGroupOption `json:"map_groups,omitempty"`
	EntryID        string                             `json:"entry_id"`
	RootID         string                             `json:"root_id,omitempty"` // Owner-only metadata, never a grant.
	RelativeFolder string                             `json:"relative_folder,omitempty"`
	State          string                             `json:"state"`
	Reason         string                             `json:"reason"`
	ProjectFiles   []string                           `json:"project_files,omitempty"`
	// ProjectFile is the one of ProjectFiles a set-up that names no file takes:
	// the newest saved, the first by name when two were saved at one moment
	// (the file the scan dates the project by). Set with review_available;
	// empty where the owner has to choose (file_choice_required).
	ProjectFile       string   `json:"project_file,omitempty"`
	ProjectRoleLabels []string `json:"project_role_labels,omitempty"`
	BlueprintID       string   `json:"blueprint_id,omitempty"`
	WorkspaceID       string   `json:"workspace_id,omitempty"`
	// ObservedFormat is the catalog format of the first available observation,
	// set only with project_provider_unavailable. It is one of discovery's own
	// format identifiers, never a path, and lets the host decide whether a
	// reviewed integration could apply. It grants nothing.
	ObservedFormat string `json:"observed_format,omitempty"`
}

type ActivationInspector struct {
	library   *Store
	roots     *Roots
	installed InstalledPluginSource
	owners    projectconnection.FolderOwnerStore
}

func NewActivationInspector(library *Store, roots *Roots, installed InstalledPluginSource, owners projectconnection.FolderOwnerStore) *ActivationInspector {
	return &ActivationInspector{library: library, roots: roots, installed: installed, owners: owners}
}

// Eligibility never treats catalog status, a name, or a stale observation as
// project authority. It derives the compatible roster and existing-project
// mode only from a currently installed, reciprocally allowed blueprint. A
// positive result is guidance for a separate, freshly reviewed creator flow.
func (a *ActivationInspector) Eligibility(ctx context.Context, scope Scope, entryID string) (ActivationEligibility, error) {
	return a.eligibility(ctx, scope, entryID, false)
}

// OwnerMapEligibility additionally reads placement options for the owner's setup
// sheet. Background eligibility checks never need to enumerate groups.
func (a *ActivationInspector) OwnerMapEligibility(ctx context.Context, scope Scope, entryID string) (ActivationEligibility, error) {
	return a.eligibility(ctx, scope, entryID, true)
}

func (a *ActivationInspector) eligibility(ctx context.Context, scope Scope, entryID string, withGroups bool) (ActivationEligibility, error) {
	if a == nil || a.library == nil || a.roots == nil || a.installed == nil || a.owners == nil ||
		a.library.providerEvidence == nil || !validText(entryID, 160) || entryID == "" {
		return ActivationEligibility{}, ErrUnavailable
	}
	doc, state, err := a.library.readSnapshot(scope)
	if err != nil {
		return ActivationEligibility{}, err
	}
	entry := sessionEntry(doc, entryID)
	if entry == nil {
		return ActivationEligibility{}, ErrConflict
	}
	result := ActivationEligibility{EntryID: entryID, State: "unavailable", Reason: "A fresh, approved source is needed before project setup."}
	if entry.Link != nil {
		linked := make(map[string]bool, len(state.LinkedProjectIDs))
		for _, id := range state.LinkedProjectIDs {
			linked[id] = true
		}
		row := a.library.projectSearchRow(scope, *entry, nil, linked, nil, false)
		if row.Connection != "connected" {
			result.State, result.Reason = "link_needs_review", "The saved project link needs review; no new workspace will be created."
			return result, nil
		}
		if withGroups {
			result.MapMove = a.existingMapMove(scope, doc, state, entry)
		}
		result.State, result.Reason, result.WorkspaceID = "connected", "This exact project is already linked to this Base.", entry.Link.WorkspaceID
		return result, nil
	}
	// Revocation and last-observed unavailability are catalog facts, even
	// when the project integration is absent. Do not suggest an install will
	// restore a grant or a disconnected source.
	activeSource, revokedSource, availableObservation := false, false, false
	for _, observed := range entry.Observations {
		for _, root := range doc.Roots {
			if root.ID != observed.RootID {
				continue
			}
			inactive := root.RevokedAt != nil
			for _, id := range state.ProjectLibraryInactiveRoots {
				inactive = inactive || id == root.ID
			}
			if inactive {
				revokedSource = true
			} else {
				activeSource = true
				availableObservation = availableObservation || observed.Availability == "available" || observed.Availability == "ambiguous"
			}
			break
		}
	}
	if !activeSource && revokedSource {
		result.State, result.Reason = "revoked_source", "Discovery consent ended; reconnect through a new reviewed folder grant before setup."
		return result, nil
	}
	if activeSource && !availableObservation {
		result.State, result.Reason = "unavailable", "The last scan did not find an available project source; review a new scan before setup."
		return result, nil
	}
	home, err := a.library.workspaces.Get(scope.HomeID)
	var homeOwner *workspace.AssistantProgramHomeOwner
	if state != nil {
		homeOwner = state.HomeProvider
		if homeOwner == nil && state.GroupTemplate != nil {
			homeOwner = state.GroupTemplate.ProgramHomeOwner
		}
	}
	if err != nil || !a.library.providerWritable(scope, home) || homeOwner == nil {
		result.State, result.Reason = "home_provider_unavailable", "The Base provider is unavailable; saved catalog metadata remains readable."
		return result, nil
	}
	installed, err := a.installed.List()
	if err != nil || !plugin.IndependentHomeProviderEvidenceAvailable(installed, homeOwner) {
		result.State, result.Reason = "home_provider_unavailable", "The exact installed Base provider is required for project setup."
		return result, nil
	}
	teams := compatibleProjectTeams(installed, homeOwner, scope)
	if len(teams) == 0 {
		result.State, result.Reason = "project_provider_unavailable", "A compatible installed project integration with existing-project support is required; browsing never installs it."
		for _, observed := range entry.Observations {
			if observed.Availability == "available" || observed.Availability == "ambiguous" {
				result.Reason += " Last observed catalog format: " + observed.Format + ". This does not imply that any integration supports it."
				result.ObservedFormat = observed.Format
				break
			}
		}
		return result, nil
	}
	pick := func(team songTeam) {
		result.BlueprintID, result.ProjectRoleLabels = team.blueprint.QualifiedID, nil
		for _, role := range team.project.Roles {
			result.ProjectRoleLabels = append(result.ProjectRoleLabels, role.Label)
		}
	}
	// With one team the answer names it whatever the song's format, as before
	// a Base could have two (plain-song-team R15).
	if len(teams) == 1 {
		pick(teams[0])
	}
	for _, observed := range entry.Observations {
		if observed.Availability != "available" && observed.Availability != "ambiguous" {
			continue
		}
		var approved bool
		for _, root := range doc.Roots {
			if root.ID == observed.RootID && root.RevokedAt == nil {
				approved = true
				break
			}
		}
		if !approved {
			continue
		}
		// Each song gets the team its listed format's file type names. Two teams
		// that both open it leave this one song for review; other songs are not
		// affected (R8 to R10).
		chosen, match := teamForFormat(teams, observed.Format)
		if match == teamAmbiguous {
			result.State, result.Reason = "provider_ambiguous", "More than one installed team opens this song's project file; it needs review."
			result.BlueprintID, result.ProjectRoleLabels = "", nil
			return result, nil
		}
		usable := make([]string, 0, len(observed.Alternates))
		if match == teamOne {
			pick(chosen)
			for _, name := range observed.Alternates {
				if chosen.opens(filepath.Ext(name)) {
					usable = append(usable, name)
				}
			}
		}
		if len(usable) == 0 {
			result.State, result.Reason = "unsupported_format", "No observed project file uses the installed blueprint's supported format."
			continue
		}
		// Several project folders of one app side by side are several songs. A
		// row that still lists them as one is not put on the map: its scan
		// lists each as its own song first (side-by-side-songs 22).
		if fileType, bundle, _ := folderdigest.ProjectFormatFileType(observed.Format); bundle && len(usable) > 1 && observed.Project == nil {
			result.State, result.Reason = "projects_side_by_side", sideBySideReason(observed.Format, len(usable), fileType)
			return result, nil
		}
		root, verifyErr := a.roots.VerifyConnectedRoot(scope, observed.RootID)
		if verifyErr != nil {
			continue
		}
		rows, partial, readErr := a.roots.readDirectoryWithIdentity(ctx, scope, root.ID, observed.RelativeFolder, observed.FileIdentity, 5000)
		if readErr != nil || partial {
			continue
		}
		verified := make([]string, 0, len(usable))
		var newest DirectoryRow
		for _, name := range usable {
			for _, row := range rows {
				// A side-by-side song is its very project folder, by identity.
				if row.Name == name && projectEntryRow(row) &&
					(observed.Project == nil || (row.IsDir && row.Identity == observed.Project.Identity)) {
					if len(verified) == 0 || row.ModifiedAt.After(newest.ModifiedAt) ||
						(row.ModifiedAt.Equal(newest.ModifiedAt) && row.Name < newest.Name) {
						newest = row
					}
					verified = append(verified, name)
					break
				}
			}
		}
		if len(verified) != len(usable) {
			continue // An observed entry disappeared or changed; do not guess a replacement.
		}
		// A row whose folder holds projects side by side now is not put on the
		// map, whatever it listed before: its review lists each first (22).
		if observed.Project == nil {
			if live, recognized := recognizedProject(observed.RelativeFolder, observed.FileIdentity, rows); recognized {
				if projects := live.sideBySideProjects(); len(projects) > 0 {
					fileType, _, _ := folderdigest.ProjectFormatFileType(projects[0].Format)
					result.State, result.Reason = "projects_side_by_side", sideBySideReason(projects[0].Format, len(projects), fileType)
					result.BlueprintID, result.ProjectRoleLabels = "", nil
					return result, nil
				}
			}
		}
		// This path is derived only from the pinned approved root and exact
		// observed relative folder. It is an inert owner check, not a grant or
		// a selection to pass to the project creator. A side-by-side song's work
		// folder is its project folder: that is what one workspace owns.
		folder := filepath.Join(root.Path, observed.RelativeFolder)
		if observed.Project != nil {
			folder = filepath.Join(folder, observed.Project.Name)
		}
		owner, ownerErr := projectconnection.FindFolderOwner(a.owners, folder, "")
		if ownerErr != nil {
			continue
		}
		if owner != nil {
			result.State, result.Reason = "folder_owned", "This folder already belongs to a workspace; review its exact ownership before linking."
			result.WorkspaceID = "" // Never reveal a foreign workspace in this projection.
			return result, nil
		}
		if withGroups {
			var sectionID, label string
			if section := doc.placementSection(observed, root); section != nil {
				sectionID, label = section.ID, section.Label
			}
			result.MapGroups, _ = projectconnection.MapGroupOptions(a.owners, scope.HomeID, scope.OwnerUserID, folder, sectionID, label)
		}
		result.ProjectFiles = verified
		result.RootID = root.ID
		result.RelativeFolder = observed.RelativeFolder
		// Project files of more than one app are the owner's question. The
		// folder as it is now is asked as well as the last scan, which may be
		// older than a second app's file (or than this rule).
		mixed := observed.Availability == "ambiguous"
		if live, recognized := recognizedProject(observed.RelativeFolder, observed.FileIdentity, rows); recognized && observed.Project == nil {
			mixed = mixed || live.Ambiguous
		}
		if mixed {
			result.State, result.Reason = "file_choice_required", "This folder holds project files of more than one app. Choose the project file in a separate reviewed setup."
		} else {
			// Several files of one app are one project: set-up takes the newest
			// saved and asks nothing.
			result.State, result.Reason = "review_available", "Review this one project's existing-file setup; no workspace or grant was created."
			result.ProjectFile = newest.Name
		}
		return result, nil
	}
	return result, nil
}

// ProjectTeam is the one installed project blueprint this Home can open its
// projects with, and the project roles it requires. Digest is the team
// fingerprint every project opened with it is pinned to.
type ProjectTeam struct {
	PluginID    string
	BlueprintID string
	Digest      string
	Roles       []workspace.AssistantProgramRoleSpec
	// EntryExtensions are the project files the blueprint opens (".ext").
	EntryExtensions []string
}

// Opens reports whether the team's blueprint opens a project file of this type
// (".ext", any case).
func (t ProjectTeam) Opens(fileType string) bool {
	for _, ext := range t.EntryExtensions {
		if strings.EqualFold(ext, fileType) {
			return true
		}
	}
	return false
}

// CompatibleProjectTeam is the team a Base-level reader means by "the Base's
// team" (its stored assistant agreement, its sheet fill): the one installed song
// team another package provides, or the Base's own team when it is the only
// one (plain-song-team). It reports false when none fits, or when two other
// packages' teams do. A reader that has a song picks that song's team by its
// file type instead (CompatibleProjectTeams, ProjectTeamForFormat).
func CompatibleProjectTeam(installed []plugin.InstalledPlugin, homeOwner *workspace.AssistantProgramHomeOwner, scope Scope) (ProjectTeam, bool) {
	team, ok := baseAppTeam(compatibleProjectTeams(installed, homeOwner, scope), scope)
	if !ok {
		return ProjectTeam{}, false
	}
	projected := team.projectTeam()
	return projected, len(projected.Roles) > 0
}

// CompatibleProjectTeams reads, from the host's installed plugins only, every
// song team the Base's songs can be put on the map with now, in installed
// order. Each song takes the one whose file types include its own.
func CompatibleProjectTeams(installed []plugin.InstalledPlugin, homeOwner *workspace.AssistantProgramHomeOwner, scope Scope) []ProjectTeam {
	teams := compatibleProjectTeams(installed, homeOwner, scope)
	projected := make([]ProjectTeam, 0, len(teams))
	for _, team := range teams {
		if candidate := team.projectTeam(); len(candidate.Roles) > 0 {
			projected = append(projected, candidate)
		}
	}
	return projected
}

// ProjectTeamForFormat is the one team of teams that opens a song of this
// listed format, through the host table's file type for it. ambiguous: more
// than one does, and that one song is refused.
func ProjectTeamForFormat(teams []ProjectTeam, format string) (team ProjectTeam, ambiguous, ok bool) {
	fileType, _, known := folderdigest.ProjectFormatFileType(format)
	if !known {
		return ProjectTeam{}, false, false
	}
	found := 0
	for _, candidate := range teams {
		if candidate.Opens(fileType) {
			team = candidate
			found++
		}
	}
	switch found {
	case 0:
		return ProjectTeam{}, false, false
	case 1:
		return team, false, true
	}
	return ProjectTeam{}, true, false
}

// songTeam is one installed song team the Base allows now.
type songTeam struct {
	blueprint *plugin.ResolvedBlueprint
	project   *projecttemplates.AssistantProjectDeclaration
}

func (t songTeam) opens(fileType string) bool {
	for _, ext := range t.blueprint.Template.ProjectConnection.AttachExisting.EntryExtensions {
		if strings.EqualFold(ext, fileType) {
			return true
		}
	}
	return false
}

func (t songTeam) projectTeam() ProjectTeam {
	team := ProjectTeam{
		PluginID: t.blueprint.Template.PluginOwner.PluginID, BlueprintID: t.blueprint.ID,
		Digest:          projecttemplates.AssistantProjectDigest(t.project),
		EntryExtensions: append([]string(nil), t.blueprint.Template.ProjectConnection.AttachExisting.EntryExtensions...),
	}
	for _, role := range t.project.ProgramRoles() {
		if role.Required {
			team.Roles = append(team.Roles, role)
		}
	}
	return team
}

// teamMatch is how one song's file type meets the Base's teams.
type teamMatch int

const (
	teamNone      teamMatch = iota // no team opens it
	teamOne                        // exactly one does: the song's team
	teamAmbiguous                  // two or more do: this song is refused
)

// teamForFileType is the one team that opens project files of this type.
func teamForFileType(teams []songTeam, fileType string) (songTeam, teamMatch) {
	var chosen songTeam
	found := 0
	for _, team := range teams {
		if team.opens(fileType) {
			chosen = team
			found++
		}
	}
	switch found {
	case 0:
		return songTeam{}, teamNone
	case 1:
		return chosen, teamOne
	}
	return songTeam{}, teamAmbiguous
}

// teamForFormat is teamForFileType for a song's listed format, through the
// host table. A format the table gives no file type has no team.
func teamForFormat(teams []songTeam, format string) (songTeam, teamMatch) {
	fileType, _, ok := folderdigest.ProjectFormatFileType(format)
	if !ok {
		return songTeam{}, teamNone
	}
	return teamForFileType(teams, fileType)
}

// baseAppTeam is CompatibleProjectTeam's choice: the one team another package
// provides, else the Base's own team when it is the only team.
func baseAppTeam(teams []songTeam, scope Scope) (songTeam, bool) {
	var others []songTeam
	for _, team := range teams {
		if !strings.EqualFold(team.blueprint.Template.PluginOwner.PluginID, scope.ProviderID) {
			others = append(others, team)
		}
	}
	switch {
	case len(others) == 1:
		return others[0], true
	case len(others) == 0 && len(teams) == 1:
		return teams[0], true
	}
	return songTeam{}, false
}

// projectEntryRow is a listed entry that may stand as a song's project entry:
// a regular file, or a project folder the host table recognizes (R13). Never a
// link, never unreadable, and never any other folder.
func projectEntryRow(row DirectoryRow) bool {
	return !row.IsLink && !row.Unreadable && (!row.IsDir || folderdigest.IsProjectBundle(row.Name))
}

// sideBySideReason says why a folder of several project folders of one app is
// not put on the map, in the host table's words for the format.
func sideBySideReason(format string, count int, fileType string) string {
	label := folderdigest.ProjectFormatLabel(format)
	if label == "" {
		label = fileType + " project"
	}
	return fmt.Sprintf("This folder holds %d %ss side by side, so it is not put on the map as one song. A scan lists each as its own song, and each can then go on the map by itself.", count, label)
}

// compatibleProjectTeams is shared by the inert read and the reviewed creator
// boundary. Only the host's live enabled provider declarations count; a
// browser-supplied blueprint ID can never select or weaken a roster.
func compatibleProjectTeams(installed []plugin.InstalledPlugin, homeOwner *workspace.AssistantProgramHomeOwner, scope Scope) []songTeam {
	var teams []songTeam
	for _, candidate := range installed {
		if !candidate.Enabled || candidate.WorkspaceSurfaces == nil || candidate.EvidenceGeneration() == 0 || candidate.ComponentFingerprint == "" {
			continue
		}
		for i := range candidate.ResolvedBlueprints {
			blueprint := &candidate.ResolvedBlueprints[i]
			template := blueprint.Template
			project := template.AssistantProject
			// A resource workspace's team is never a song team, even if it
			// shares the Home: counting it would make every song ambiguous.
			if template.GroupRequirement == nil || template.GroupRequirement.Policy != projecttemplates.GroupPolicyRequired ||
				template.GroupRequirement.SchemaVersion != projecttemplates.SplitGroupRequirementSchemaVersion ||
				project == nil || project.IsResource() || template.GroupRequirement.AssistantProjectID != project.ID ||
				template.PluginOwner == nil || template.PluginOwner.PluginID != candidate.Name ||
				template.PluginOwner.PluginVersion != candidate.Version || template.PluginOwner.BlueprintID != blueprint.ID ||
				template.PluginOwner.BlueprintVersion != blueprint.Version ||
				project.Home.ProviderPluginID != scope.ProviderID || project.Home.ProgramID != scope.ProgramID ||
				template.ProjectConnection == nil || !template.ProjectConnection.Supports(projecttemplates.ProjectConnectionExistingProject) ||
				template.ProjectConnection.AttachExisting == nil {
				continue
			}
			owner := &workspace.AssistantProjectProviderOwner{
				PluginID: candidate.Name, PluginVersion: candidate.Version,
				BlueprintID: blueprint.ID, BlueprintVersion: blueprint.Version,
				ProjectTeamID: project.ID, ProjectTeamSchema: project.SchemaVersion, ProjectTeamVersion: project.Version,
				ProjectTeamDigest: projecttemplates.AssistantProjectDigest(project),
				PluginGeneration:  candidate.EvidenceGeneration(), ComponentFingerprint: candidate.ComponentFingerprint,
			}
			if !plugin.IndependentProviderEvidenceAvailable(installed, homeOwner, owner) {
				continue
			}
			teams = append(teams, songTeam{blueprint: blueprint, project: project})
		}
	}
	return teams
}
