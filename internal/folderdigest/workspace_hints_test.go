package folderdigest

import (
	"slices"
	"testing"
)

func TestWorkspaceHintsUseRootCountsOnceAndPreferProjectsOverApps(t *testing.T) {
	music := []Holding{{Shape: ShapeAudio, Format: "reaper", Count: 1}}
	scan := Survey{Places: []SurveyPlace{
		{State: SurveyRead, Key: "documents", Holds: music},
		{State: SurveyRead, In: "documents", Name: "Private", Holds: music},
		{State: SurveyPartial, Name: "Studio", Holds: music},
		{State: SurveyRefused, Name: "Hidden", Holds: music},
		{State: SurveyRead, Name: "sdk", Holds: []Holding{{Shape: ShapeCode, Count: 4}}},
	}, Apps: []InstalledApp{{ToolID: "reaper"}, {ToolID: "obsidian"}, {ToolID: "unknown"}}}
	want := []WorkspaceHint{{ShapeAudio, "I found 2 REAPER projects."}, {ShapeNotes, "I found Obsidian on this computer."}, {ShapeCode, "I found 4 software projects."}}
	if got := scan.WorkspaceHints(); !slices.Equal(got, want) {
		t.Fatalf("hints = %#v, want %#v", got, want)
	}
	if len((Survey{}).WorkspaceHints()) != 0 {
		t.Fatal("empty survey invented a hint")
	}
}
