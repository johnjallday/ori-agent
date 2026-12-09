package workspacedashboard

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// Data groups name what a plugin dashboard may read. A plugin declares groups,
// not operations: the install prompt shows each group in plain words and the
// broker grants exactly that group's operations. Both read this one table, so
// what the user agreed to and what is enforced cannot drift.
//
// A user dashboard declares nothing. It keeps the six workspace operations it
// has always had (operationIDs) and never gets the Home groups.
const (
	GroupWorkspaceSummary = "workspace.summary"
	GroupTickets          = "workspace.tickets"
	GroupNotes            = "workspace.notes"
	GroupAgents           = "workspace.agents"
	GroupSessions         = "workspace.sessions"
	GroupFiles            = "workspace.files"
	GroupHomeProjects     = "home.projects"
	GroupHomeSheet        = "home.sheet"
	// GroupHomeLabels is the owner's own filing of each project: its tags, and
	// the name of the folder it is grouped under. Both are the owner's words,
	// so they are a group of their own and never part of home.projects.
	GroupHomeLabels = "home.labels"
	// GroupHomeFill is how the filling in of a Base's projects stands: a state,
	// counts and a fixed code, never a name, a path or a value (fill.go).
	GroupHomeFill = "home.fill"
)

// The Home operations. They exist only for plugin dashboards that declare the
// matching group, and answer only on a Home.
const (
	OpHomeProjectsList = "home.projects.list"
	OpHomeSheetRows    = "home.sheet.rows"
	OpHomeLabelsRows   = "home.labels.rows"
	OpHomeFillStatus   = "home.fill.status"
)

// DataGroup is one readable kind of workspace data.
type DataGroup struct {
	ID string
	// Label and Detail are the install prompt's plain words: what the group is
	// and exactly which fields it carries.
	Label  string
	Detail string
	// Operations are the read-only operations the group grants.
	Operations []string
	// HomeOnly groups answer only on a Home; anywhere else they are refused
	// with not_a_home.
	HomeOnly bool
}

var dataGroups = []DataGroup{
	{ID: GroupWorkspaceSummary, Label: "Workspace summary", Detail: "name, description, tags and counts", Operations: []string{OpWorkspaceSummary}},
	{ID: GroupTickets, Label: "Tickets", Detail: "titles, status, priority and who they are assigned to", Operations: []string{OpTasksList}},
	{ID: GroupNotes, Label: "Notes", Detail: "note names, not what they say", Operations: []string{OpNotesList}},
	{ID: GroupAgents, Label: "Agents", Detail: "names and roles, not their instructions", Operations: []string{OpAgentsList}},
	{ID: GroupSessions, Label: "Conversations", Detail: "titles, agent names and times, not what was said", Operations: []string{OpSessionsList}},
	{ID: GroupFiles, Label: "Files", Detail: "names, sizes and dates in the workspace's files folder, not their contents", Operations: []string{OpFilesList}},
	{ID: GroupHomeProjects, Label: "Projects", Detail: "on a Base: each project's name, stage, status, next action and priority", Operations: []string{OpHomeProjectsList}, HomeOnly: true},
	{ID: GroupHomeSheet, Label: "Sheet rows", Detail: "on a Base: the numbers its sheet holds for each project", Operations: []string{OpHomeSheetRows}, HomeOnly: true},
	{ID: GroupHomeLabels, Label: "Tags and groups", Detail: "on a Base: the tags you gave each project and the name of the folder it is grouped under", Operations: []string{OpHomeLabelsRows}, HomeOnly: true},
	{ID: GroupHomeFill, Label: "Filling in", Detail: "on a Base: how many projects are not filled in yet, whether they are being filled in now, and whether filling them in needs you first", Operations: []string{OpHomeFillStatus}, HomeOnly: true},
}

// DataGroups returns every group a plugin dashboard may declare, in the order
// the install prompt lists them.
func DataGroups() []DataGroup {
	out := make([]DataGroup, len(dataGroups))
	for i, group := range dataGroups {
		group.Operations = slices.Clone(group.Operations)
		out[i] = group
	}
	return out
}

// LookupDataGroup returns one group by id.
func LookupDataGroup(id string) (DataGroup, bool) {
	for _, group := range dataGroups {
		if group.ID == id {
			group.Operations = slices.Clone(group.Operations)
			return group, true
		}
	}
	return DataGroup{}, false
}

// GroupForOperation names the group an operation belongs to, so the broker can
// tell "undeclared data group" from "no such operation".
func GroupForOperation(operationID string) (string, bool) {
	for _, group := range dataGroups {
		if slices.Contains(group.Operations, operationID) {
			return group.ID, true
		}
	}
	return "", false
}

// OperationsForGroups returns the operation ids and their trusted policies
// for a set of declared groups, in declaration order. Unknown ids are skipped;
// the manifest validator has already refused them.
func OperationsForGroups(groups []string) ([]string, map[string]workspacesurface.Operation) {
	all := allOperations()
	ids := []string{}
	policies := map[string]workspacesurface.Operation{}
	for _, id := range groups {
		group, ok := LookupDataGroup(id)
		if !ok {
			continue
		}
		for _, operationID := range group.Operations {
			if _, seen := policies[operationID]; seen {
				continue
			}
			ids = append(ids, operationID)
			policies[operationID] = all[operationID]
		}
	}
	return ids, policies
}
