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

// dashboardHomeReader answers a plugin dashboard's two Home reads from the
// Home's project library: the same rows the Home's shelf lists, and the same
// numbers its sheet holds. It only ever calls the library's bounded,
// metadata-only Query, so no path, folder name, file content or track name
// reaches a dashboard, and the Home's details switch still governs the
// numbers (Query leaves them out while it is off).
type dashboardHomeReader struct {
	library *projectlibrary.Store
	// sheet is the installed package's sheet declaration for a Home, or nil.
	sheet func(projectlibrary.Scope) *homesheet.Declaration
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
