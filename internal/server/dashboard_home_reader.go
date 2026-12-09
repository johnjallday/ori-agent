package server

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/homesheet/kept"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
)

// dashboardHomeReader answers a plugin dashboard's Home reads from the Home's
// project library: the same rows the Home's shelf lists, the same numbers its
// sheet holds, and, for the group that asks for them, each project's tags and
// the name of the folder it is grouped under.
//
// Projects and SheetRows only ever call the library's bounded, metadata-only
// Query, so no path, folder name, file content or track name reaches a
// dashboard through them, and the Home's details switch still governs the
// numbers (Query leaves them out while it is off). Labels is the one read that
// carries the owner's own words: it copies exactly the tags and the one group
// name out of each row and nothing else the row holds.
type dashboardHomeReader struct {
	library *projectlibrary.Store
	// sheet is the installed package's sheet declaration for a Home, or nil.
	sheet func(projectlibrary.Scope) *homesheet.Declaration
	// tagsField is the id of the tags field the Home's installed, enabled
	// package declares, or "" when it has none.
	tagsField func(projectlibrary.Scope) string
	// fill is how the filling in of the Home's projects stands, from the same
	// standing Team and settings' line is drawn from, or nil.
	fill func(projectlibrary.Scope) projectlibrary.FillGlance
}

// homeFills is what the reader asks of the session handler for the home.fill
// read: the Base's fill runner's glance, which reads what the Base's summary
// reads and nothing more.
type homeFills interface {
	HomeFill(projectlibrary.Scope) projectlibrary.FillGlance
}

// homePackageWords is what the reader asks of a Home's installed package: its
// sheet declaration and the id of its tags field. The session handler answers
// both from the Home's pinned, enabled package.
type homePackageWords interface {
	HomeSheet(projectlibrary.Scope) *homesheet.Declaration
	HomeTagsField(projectlibrary.Scope) string
}

// newDashboardHomeReader builds the reader the server installs. Without the
// package's words (no session handler) it still lists projects, with no sheet
// values and no tags.
func newDashboardHomeReader(library *projectlibrary.Store, words homePackageWords) dashboardHomeReader {
	reader := dashboardHomeReader{library: library}
	if words != nil {
		reader.sheet = words.HomeSheet
		reader.tagsField = words.HomeTagsField
		if fills, ok := words.(homeFills); ok {
			reader.fill = fills.HomeFill
		}
	}
	return reader
}

// Fill answers how the filling in of the Home's projects stands. It is the
// fill runner's glance, copied state, counts and code alone; a Home with no
// library scope, or a server with no runner, is quiet.
func (r dashboardHomeReader) Fill(_ context.Context, home *workspace.Workspace) (workspacedashboard.HomeFill, error) {
	quiet := workspacedashboard.HomeFill{State: workspacedashboard.FillStateNone}
	scope, ok := projectlibrary.HomeScope(home)
	if !ok || r.fill == nil {
		return quiet, nil
	}
	glance := r.fill(scope)
	out := workspacedashboard.HomeFill{State: glance.State, Rows: glance.Rows, Reason: glance.Reason}
	if last := glance.Last; last != nil {
		out.Last = &workspacedashboard.HomeFillLast{Rows: last.Rows, Filled: last.Filled, Empty: last.Empty, Unread: last.Unread}
	}
	return out, nil
}

func (r dashboardHomeReader) page(home *workspace.Workspace, page workspacedashboard.HomePage) (projectlibrary.Scope, projectlibrary.SearchPage, bool, error) {
	if r.library == nil {
		return projectlibrary.Scope{}, projectlibrary.SearchPage{}, false, nil
	}
	scope, ok := projectlibrary.HomeScope(home)
	if !ok {
		// A Home whose library has not been set up has no projects yet.
		return projectlibrary.Scope{}, projectlibrary.SearchPage{}, false, nil
	}
	result, err := r.library.Query(scope, projectlibrary.Search{PageSize: page.Limit, Cursor: page.Cursor})
	if errors.Is(err, projectlibrary.ErrNotInitialized) {
		return scope, projectlibrary.SearchPage{}, false, nil
	}
	if err != nil {
		return scope, projectlibrary.SearchPage{}, false, err
	}
	return scope, result, true, nil
}

func (r dashboardHomeReader) Projects(_ context.Context, home *workspace.Workspace, page workspacedashboard.HomePage) (workspacedashboard.HomeProjectsPage, error) {
	_, result, initialized, err := r.page(home, page)
	if err != nil || !initialized {
		return workspacedashboard.HomeProjectsPage{}, err
	}
	out := workspacedashboard.HomeProjectsPage{Initialized: true, NextCursor: result.NextCursor}
	for _, row := range result.Rows {
		project := workspacedashboard.HomeProject{
			ID: row.ID, Name: row.Name, Stage: row.Stage, Status: row.Status,
			NextAction: row.NextAction, Priority: row.Priority, Connection: row.Connection,
		}
		if row.LastSavedAt != nil {
			project.LastSavedAt = *row.LastSavedAt
		}
		out.Projects = append(out.Projects, project)
	}
	return out, nil
}

func (r dashboardHomeReader) SheetRows(_ context.Context, home *workspace.Workspace, page workspacedashboard.HomePage) (workspacedashboard.HomeSheetPage, error) {
	scope, result, initialized, err := r.page(home, page)
	if err != nil || !initialized {
		return workspacedashboard.HomeSheetPage{}, err
	}
	out := workspacedashboard.HomeSheetPage{Initialized: true, NextCursor: result.NextCursor}
	var declaration *homesheet.Declaration
	if r.sheet != nil {
		declaration = r.sheet(scope)
	}
	// Only the details group's number and flag columns carry values a
	// dashboard may see. The names group (track names, markers) is the
	// owner's own typing and is never sent; its columns are not listed.
	var columns []homesheet.Column
	if declaration != nil {
		for _, column := range declaration.Columns {
			if column.ConsentGroup != homesheet.GroupDetails {
				continue
			}
			if _, known := songFactCell(column, nil); !known {
				continue
			}
			columns = append(columns, column)
			out.Columns = append(out.Columns, workspacedashboard.SheetColumn{ID: column.ID, Type: column.Type})
		}
	}
	for _, row := range result.Rows {
		sheetRow := workspacedashboard.SheetRow{ID: row.ID, Name: row.Name}
		for _, column := range columns {
			if cell, ok := songFactCell(column, row.Facts); ok && (cell.Number != nil || cell.Flag != nil) {
				sheetRow.Cells = append(sheetRow.Cells, cell)
			}
		}
		out.Rows = append(out.Rows, sheetRow)
	}
	return out, nil
}

// Labels answers each project's tags and group, in the same order and pages as
// Projects. It runs the library's QueryLabels with the Home's own tags field,
// so a row carries its tags and the group Query already names; the folder
// label, section, workspace id and everything else stay behind. A Home whose
// package declares no tags field answers rows without tags.
func (r dashboardHomeReader) Labels(_ context.Context, home *workspace.Workspace, page workspacedashboard.HomePage) (workspacedashboard.HomeLabelsPage, error) {
	if r.library == nil {
		return workspacedashboard.HomeLabelsPage{}, nil
	}
	scope, ok := projectlibrary.HomeScope(home)
	if !ok {
		return workspacedashboard.HomeLabelsPage{}, nil
	}
	query := projectlibrary.Search{PageSize: page.Limit, Cursor: page.Cursor}
	if r.tagsField != nil {
		query.TagsField = r.tagsField(scope)
	}
	result, err := r.library.QueryLabels(scope, query)
	if errors.Is(err, projectlibrary.ErrNotInitialized) {
		return workspacedashboard.HomeLabelsPage{}, nil
	}
	if err != nil {
		return workspacedashboard.HomeLabelsPage{}, err
	}
	out := workspacedashboard.HomeLabelsPage{Initialized: true, NextCursor: result.NextCursor}
	for _, row := range result.Rows {
		out.Rows = append(out.Rows, workspacedashboard.HomeLabelRow{
			ID: row.ID, Name: row.Name, Tags: append([]string(nil), row.Tags...), Group: row.Group,
		})
	}
	return out, nil
}

// HasProject reports whether the Home's own list holds this project. It asks
// the library for the project as Ori's own screen for it does (Detail), so a
// project Ori could not show is not found here either: one left out of the
// list, forgotten, or never in this Home. Nothing of the project is returned.
func (r dashboardHomeReader) HasProject(_ context.Context, home *workspace.Workspace, id string) (bool, error) {
	if r.library == nil {
		return false, nil
	}
	scope, ok := projectlibrary.HomeScope(home)
	if !ok {
		return false, nil
	}
	_, err := r.library.Detail(scope, id)
	switch {
	case err == nil:
		return true, nil
	case errors.Is(err, projectlibrary.ErrNotInitialized), errors.Is(err, projectlibrary.ErrConflict):
		// The library's answer for an id it does not list.
		return false, nil
	default:
		return false, err
	}
}

// songFactCell maps one declared column onto the stored song facts. known is
// false for a column the library does not keep a number or flag for; a known
// column with no value yet returns an empty cell.
func songFactCell(column homesheet.Column, facts *projectlibrary.SongFacts) (workspacedashboard.SheetCell, bool) {
	cell := workspacedashboard.SheetCell{Column: column.ID}
	number := func(value float64) {
		if facts != nil && value != 0 {
			cell.Number = &value
		}
	}
	switch column.ID {
	case kept.Tempo:
		if facts != nil {
			number(facts.TempoBPM)
		}
	case kept.Length:
		if facts != nil {
			number(facts.LengthSeconds)
		}
	case kept.Tracks:
		if facts != nil {
			number(float64(facts.TrackCount))
		}
	case kept.Varies:
		if facts != nil && facts.TempoVaries {
			varies := true
			cell.Flag = &varies
		}
	default:
		return cell, false
	}
	return cell, true
}
