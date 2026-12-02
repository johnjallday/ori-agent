package server

import (
	"context"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
)

// Only the stored number and flag facts map onto sheet columns; a names
// column (track names, markers) is never given a value.
func TestDashboardSheetCellsCarryOnlyStoredNumbers(t *testing.T) {
	facts := &projectlibrary.SongFacts{TempoBPM: 92, TempoVaries: true, LengthSeconds: 201.5, TrackCount: 14}
	for id, check := range map[string]func(workspacedashboard.SheetCell) bool{
		"tempo_bpm":      func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 92 },
		"length_seconds": func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 201.5 },
		"track_count":    func(c workspacedashboard.SheetCell) bool { return c.Number != nil && *c.Number == 14 },
		"tempo_varies":   func(c workspacedashboard.SheetCell) bool { return c.Flag != nil && *c.Flag },
	} {
		cell, known := songFactCell(homesheet.Column{ID: id}, facts)
		if !known || !check(cell) {
			t.Fatalf("%s cell = %+v known=%v", id, cell, known)
		}
		if empty, known := songFactCell(homesheet.Column{ID: id}, nil); !known || empty.Number != nil || empty.Flag != nil {
			t.Fatalf("%s with no facts = %+v", id, empty)
		}
	}
	for _, private := range []string{"track_names", "markers"} {
		if _, known := songFactCell(homesheet.Column{ID: private, ConsentGroup: homesheet.GroupNames}, facts); known {
			t.Fatalf("%s mapped to a value", private)
		}
	}
}

// A Home whose project library has not been set up is "no projects yet", not
// an error, and nothing is queried.
func TestDashboardHomeReaderAnswersUninitializedHomes(t *testing.T) {
	home := &workspace.Workspace{ID: "home-1", OwnerUserID: "local", Kind: "group"}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key: workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"},
	})
	reader := dashboardHomeReader{library: projectlibrary.NewStore(nil)}
	projects, err := reader.Projects(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || projects.Initialized || len(projects.Projects) != 0 {
		t.Fatalf("projects = %+v, %v", projects, err)
	}
	sheet, err := reader.SheetRows(context.Background(), home, workspacedashboard.HomePage{Limit: 25})
	if err != nil || sheet.Initialized || len(sheet.Rows) != 0 {
		t.Fatalf("sheet = %+v, %v", sheet, err)
	}
}
