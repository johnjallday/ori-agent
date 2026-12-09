package workspacedashboard

import (
	"context"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// CodeNotAHome is the fixed refusal for a Home read on a workspace that is not
// a Home: the dashboard declared the group, but its tab is open on an ordinary
// workspace (attached there through one of the plugin's capabilities).
const CodeNotAHome = "not_a_home"

// HomeReader reads a Home's project library for the Home groups. The server
// supplies it, so this package never imports the library. Every method is a
// read; none may create, scan or change anything.
type HomeReader interface {
	Projects(ctx context.Context, home *workspace.Workspace, page HomePage) (HomeProjectsPage, error)
	SheetRows(ctx context.Context, home *workspace.Workspace, page HomePage) (HomeSheetPage, error)
	Labels(ctx context.Context, home *workspace.Workspace, page HomePage) (HomeLabelsPage, error)
	// HasProject reports whether the Home's own list holds a project with this
	// id: the same test Ori's screen for the project applies. A Home with no
	// library yet holds none.
	HasProject(ctx context.Context, home *workspace.Workspace, id string) (bool, error)
	// Fill is how the filling in of the Home's projects stands, in counts and
	// fixed codes (fill.go). It grants nothing and starts nothing.
	Fill(ctx context.Context, home *workspace.Workspace) (HomeFill, error)
}

// HomePage is one page request: a size already bounded to 1–50 and the
// opaque cursor a previous page returned.
type HomePage struct {
	Limit  int
	Cursor string
}

// HomeProject is one project as the Home's shelf lists it. No folder, path or
// workspace id is carried: a dashboard sees the project, not where it lives.
type HomeProject struct {
	ID          string
	Name        string
	Stage       string
	Status      string
	NextAction  string
	Priority    *int
	Connection  string
	LastSavedAt time.Time
}

// HomeProjectsPage is one page of a Home's projects. Initialized is false
// while the Home has no project library yet, which is not a failure.
type HomeProjectsPage struct {
	Initialized bool
	Projects    []HomeProject
	NextCursor  string
}

// SheetColumn is one declared column of a Home's sheet.
type SheetColumn struct {
	ID   string
	Type string
}

// SheetCell is one known value. A column with no known value has no cell.
type SheetCell struct {
	Column string
	Number *float64
	Flag   *bool
}

// SheetRow is one project's row.
type SheetRow struct {
	ID    string
	Name  string
	Cells []SheetCell
}

// HomeSheetPage is one page of a Home's sheet.
type HomeSheetPage struct {
	Initialized bool
	Columns     []SheetColumn
	Rows        []SheetRow
	NextCursor  string
}

// HomeLabelRow is one project's filing in the owner's own words: the tags the
// owner gave it and the name of the folder it is grouped under. No path, no
// folder above or below that one, and no workspace id is carried.
type HomeLabelRow struct {
	ID    string
	Name  string
	Tags  []string
	Group string
}

// HomeLabelsPage is one page of a Home's tags and groups.
type HomeLabelsPage struct {
	Initialized bool
	Rows        []HomeLabelRow
	NextCursor  string
}

// SetHomeReader installs the Home reads. Without one, the Home groups answer
// an empty, uninitialized page on a Home.
func (r *Runtime) SetHomeReader(reader HomeReader) {
	if r != nil {
		r.home = reader
	}
}

// homeWorkspace returns the workspace when it is a Home, or the fixed
// not_a_home refusal. A project linked to a Home is not itself a Home.
func (r *Runtime) homeWorkspace(workspaceID string) (*workspace.Workspace, error) {
	ws, err := r.workspace(workspaceID)
	if err != nil {
		return nil, err
	}
	if ws.GetAssistantProgramState() == nil || ws.GetAssistantProjectLink() != nil {
		return nil, &workspacesurface.OperationRefusal{
			Code: CodeNotAHome, Message: "This data is only available on a Base.",
		}
	}
	return ws, nil
}

func homePageOf(input listInput) HomePage {
	limit := input.Limit
	if limit <= 0 {
		limit = defaultListLimit
	}
	return HomePage{Limit: min(limit, maxHomePageSize), Cursor: strings.TrimSpace(input.Cursor)}
}

// cursorOut drops a cursor too long to send rather than truncating it into a
// different, wrong cursor.
func cursorOut(cursor string) string {
	if len(cursor) > 512 {
		return ""
	}
	return cursor
}

type homeProjectEntry struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Stage       string `json:"stage,omitempty"`
	Status      string `json:"status,omitempty"`
	NextAction  string `json:"next_action,omitempty"`
	Priority    *int   `json:"priority,omitempty"`
	Connection  string `json:"connection,omitempty"`
	LastSavedAt string `json:"last_saved_at,omitempty"`
}

type homeProjectsResponse struct {
	Projects    []homeProjectEntry `json:"projects"`
	Initialized bool               `json:"initialized"`
	NextCursor  string             `json:"next_cursor,omitempty"`
}

func (r *Runtime) homeProjects(ctx context.Context, workspaceID string, input listInput) (homeProjectsResponse, error) {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return homeProjectsResponse{}, err
	}
	out := homeProjectsResponse{Projects: []homeProjectEntry{}}
	var page HomeProjectsPage
	if r.home != nil && !strings.HasPrefix(strings.TrimSpace(input.Cursor), linkedProjectCursor) {
		page, err = r.home.Projects(ctx, home, homePageOf(input))
		if err != nil {
			return homeProjectsResponse{}, fmt.Errorf("workspace dashboard could not list the Base's projects: %w", err)
		}
	}
	if !page.Initialized {
		// Until the Home's project library is set up, its projects are the
		// project workspaces linked into it.
		page = r.linkedProjects(home, homePageOf(input))
	}
	out.Initialized, out.NextCursor = page.Initialized, cursorOut(page.NextCursor)
	for _, project := range page.Projects[:min(len(page.Projects), maxHomePageSize)] {
		entry := homeProjectEntry{
			ID: clip(project.ID), Name: clip(project.Name), Stage: clip(project.Stage),
			Status: clip(project.Status), NextAction: clip(project.NextAction),
			Connection: clip(project.Connection),
		}
		if project.Priority != nil && *project.Priority >= -1000 && *project.Priority <= 1000 {
			priority := *project.Priority
			entry.Priority = &priority
		}
		if !project.LastSavedAt.IsZero() {
			entry.LastSavedAt = project.LastSavedAt.UTC().Format(time.RFC3339)
		}
		if entry.ID == "" || entry.Name == "" {
			continue
		}
		out.Projects = append(out.Projects, entry)
	}
	return out, nil
}

// linkedProjectCursor marks a cursor this runtime issued for the linked
// projects list, so a library cursor is never misread as an offset.
const linkedProjectCursor = "links:"

// linkedProjects lists the project workspaces linked into a Home, in link
// order: name and status only. A link whose workspace is gone or trashed is
// skipped. Initialized stays false: this is not the project library.
func (r *Runtime) linkedProjects(home *workspace.Workspace, page HomePage) HomeProjectsPage {
	state := home.GetAssistantProgramState()
	if state == nil {
		return HomeProjectsPage{}
	}
	offset := 0
	if rest, ok := strings.CutPrefix(page.Cursor, linkedProjectCursor); ok {
		if parsed, err := strconv.Atoi(rest); err == nil && parsed > 0 {
			offset = parsed
		}
	}
	ids := state.LinkedProjectIDs
	out := HomeProjectsPage{}
	index := min(offset, len(ids))
	for ; index < len(ids) && len(out.Projects) < page.Limit; index++ {
		project, err := r.workspaces.Get(ids[index])
		if err != nil || project == nil || project.GetStatus() == workspace.StatusTrashed {
			continue
		}
		out.Projects = append(out.Projects, HomeProject{
			ID: project.ID, Name: project.Name, Status: string(project.GetStatus()), Connection: "connected",
		})
	}
	if index < len(ids) {
		out.NextCursor = linkedProjectCursor + strconv.Itoa(index)
	}
	return out
}

type labelRowEntry struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Tags  []string `json:"tags"`
	Group string   `json:"group,omitempty"`
}

type homeLabelsResponse struct {
	Rows        []labelRowEntry `json:"rows"`
	Initialized bool            `json:"initialized"`
	NextCursor  string          `json:"next_cursor,omitempty"`
}

// MaxLabelTags is the most tags one labels row carries. It equals the project
// library's own limit on a project's tags; this package does not import the
// library, so the server's tests hold the two together. maxLabelTagsText is
// the same number as the output schema writes it.
const (
	MaxLabelTags     = 8
	maxLabelTagsText = "8"
)

// homeLabels answers each project's tags and group. They are the owner's own
// typing and folder name: text for the page to show, never markup, a path or
// an instruction. A tag that is empty or listed twice is dropped.
func (r *Runtime) homeLabels(ctx context.Context, workspaceID string, input listInput) (homeLabelsResponse, error) {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return homeLabelsResponse{}, err
	}
	out := homeLabelsResponse{Rows: []labelRowEntry{}}
	if r.home == nil {
		return out, nil
	}
	page, err := r.home.Labels(ctx, home, homePageOf(input))
	if err != nil {
		return homeLabelsResponse{}, fmt.Errorf("workspace dashboard could not read the Base's tags and groups: %w", err)
	}
	out.Initialized, out.NextCursor = page.Initialized, cursorOut(page.NextCursor)
	for _, row := range page.Rows[:min(len(page.Rows), maxHomePageSize)] {
		entry := labelRowEntry{ID: clip(row.ID), Name: clip(row.Name), Tags: []string{}, Group: clip(row.Group)}
		if entry.ID == "" || entry.Name == "" {
			continue
		}
		seen := map[string]bool{}
		for _, tag := range row.Tags {
			tag = clip(tag)
			if tag == "" || seen[tag] || len(entry.Tags) >= MaxLabelTags {
				continue
			}
			seen[tag] = true
			entry.Tags = append(entry.Tags, tag)
		}
		out.Rows = append(out.Rows, entry)
	}
	return out, nil
}

type sheetColumnEntry struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type sheetCellEntry struct {
	Column string   `json:"column"`
	Number *float64 `json:"number,omitempty"`
	Flag   *bool    `json:"flag,omitempty"`
}

type sheetRowEntry struct {
	ID    string           `json:"id"`
	Name  string           `json:"name"`
	Cells []sheetCellEntry `json:"cells"`
}

type homeSheetResponse struct {
	Columns     []sheetColumnEntry `json:"columns"`
	Rows        []sheetRowEntry    `json:"rows"`
	Initialized bool               `json:"initialized"`
	NextCursor  string             `json:"next_cursor,omitempty"`
}

// maxSheetColumns matches the sheet declaration's own column limit.
const maxSheetColumns = 16

func (r *Runtime) homeSheet(ctx context.Context, workspaceID string, input listInput) (homeSheetResponse, error) {
	home, err := r.homeWorkspace(workspaceID)
	if err != nil {
		return homeSheetResponse{}, err
	}
	out := homeSheetResponse{Columns: []sheetColumnEntry{}, Rows: []sheetRowEntry{}}
	if r.home == nil {
		return out, nil
	}
	page, err := r.home.SheetRows(ctx, home, homePageOf(input))
	if err != nil {
		return homeSheetResponse{}, fmt.Errorf("workspace dashboard could not read the Base's sheet: %w", err)
	}
	out.Initialized, out.NextCursor = page.Initialized, cursorOut(page.NextCursor)
	declared := map[string]bool{}
	for _, column := range page.Columns[:min(len(page.Columns), maxSheetColumns)] {
		entry := sheetColumnEntry{ID: clip(column.ID), Type: clip(column.Type)}
		if entry.ID == "" || entry.Type == "" || declared[entry.ID] {
			continue
		}
		declared[entry.ID] = true
		out.Columns = append(out.Columns, entry)
	}
	for _, row := range page.Rows[:min(len(page.Rows), maxHomePageSize)] {
		entry := sheetRowEntry{ID: clip(row.ID), Name: clip(row.Name), Cells: []sheetCellEntry{}}
		if entry.ID == "" || entry.Name == "" {
			continue
		}
		for _, cell := range row.Cells {
			// A cell for a column the sheet does not declare, or with no value,
			// is dropped rather than passed through.
			if !declared[cell.Column] || (cell.Number == nil) == (cell.Flag == nil) || len(entry.Cells) >= maxSheetColumns {
				continue
			}
			if cell.Number != nil && (math.IsNaN(*cell.Number) || math.IsInf(*cell.Number, 0)) {
				continue
			}
			entry.Cells = append(entry.Cells, sheetCellEntry(cell))
		}
		out.Rows = append(out.Rows, entry)
	}
	return out, nil
}
