package server

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-sheet group 3: "Learn them" and "Try again" ask for a fill of every row
// that needs it when an installed plugin fills the Home's sheet, and list
// nothing again.

type fakeFiller struct {
	offered bool
	asks    []projectlibrary.FillAsk
	scopes  []projectlibrary.Scope
	notes   []projectlibrary.FillProgress
	end     projectlibrary.FillRequest
	err     error
}

func (f *fakeFiller) Offered(projectlibrary.Scope) bool { return f.offered }

func (f *fakeFiller) RequestAndWait(_ context.Context, scope projectlibrary.Scope, ask projectlibrary.FillAsk) (projectlibrary.FillRequest, error) {
	f.asks, f.scopes = append(f.asks, ask), append(f.scopes, scope)
	for _, note := range f.notes {
		ask.Progress(note)
	}
	return f.end, f.err
}

func newFillLearnFixture(t *testing.T, filler *fakeFiller) *learnFixture {
	t.Helper()
	f := newLearnFixture(t)
	if err := f.store.Update(f.homeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.ProjectLibrary = json.RawMessage(`{}`)
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := f.songs.Grant(context.Background(), "local", "ws-1", f.homeID); err != nil {
		t.Fatal(err)
	}
	f.songs.fills = func() folderAgentFiller { return filler }
	return f
}

func (f *learnFixture) learnAll(t *testing.T, total int) (folderagent.Learning, []folderagent.Learning) {
	t.Helper()
	var seen []folderagent.Learning
	final := f.songs.Learn(context.Background(), folderagent.Record{WorkspaceID: "ws-1", OwnerUserID: "local"}, f.homeID, total,
		func(l folderagent.Learning) { seen = append(seen, l) })
	return final, seen
}

func TestFolderAgentLearn_AsksForAFillAndListsNothing(t *testing.T) {
	names := &projectlibrary.SongNames{Tracks: []string{"Kick"}}
	filler := &fakeFiller{offered: true, end: projectlibrary.FillRequest{State: projectlibrary.FillCompleted, FillerName: "App Assistant"},
		notes: []projectlibrary.FillProgress{
			{RootID: "another-folder", Row: "Elsewhere", Done: 90, Total: 90, Filled: 90, Filler: "App Assistant"},
			{RootID: "root-1", Row: "Night Drive", Done: 3, Total: 5, Filled: 2, Filler: "App Assistant"},
		}}
	f := newFillLearnFixture(t, filler)
	f.library.songs = []projectlibrary.LearnedSong{{Name: "a", Names: names}, {Name: "b", Names: names}, {Name: "c", Names: names},
		{Name: "d", Names: names}, {Name: "e", Names: names}, {Name: "f", NotRead: "unreadable"}, {Name: "g"}}
	final, seen := f.learnAll(t, 7)
	if len(f.library.rootKeys)+len(f.library.scopeKeys) != 0 {
		t.Fatal("the folder was listed again")
	}
	if len(filler.asks) != 1 || filler.asks[0].StartedBy != projectlibrary.FillByOwner || filler.asks[0].RequestKey == "" ||
		len(filler.asks[0].Columns)+len(filler.asks[0].Rows) != 0 || filler.scopes[0].HomeID != f.homeID || filler.scopes[0].OwnerUserID != "local" {
		t.Fatalf("asked %+v in %+v", filler.asks, filler.scopes)
	}
	// The other folder's rows say nothing here; songs that need no reading count
	// as done.
	if len(seen) != 1 || seen[0].Song != "Night Drive" || seen[0].Done != 5 || seen[0].Read != 4 || seen[0].Total != 7 || seen[0].Reader != "App Assistant" {
		t.Fatalf("progress = %+v", seen)
	}
	// Two songs gave nothing: the reading is done, with what the folder holds now.
	if final.Status != folderagent.LearningDone || final.Read != 5 || final.Empty != 0 || final.Total != 7 || final.Reason != "" || final.Reader != "App Assistant" {
		t.Fatalf("final = %+v", final)
	}
	// Two of the five read songs turn out to hold nothing.
	f.library.songs[0].Names, f.library.songs[1].Names = &projectlibrary.SongNames{}, &projectlibrary.SongNames{}
	if final, _ := f.learnAll(t, 7); final.Read != 5 || final.Empty != 2 {
		t.Fatalf("with two empty songs = %+v", final)
	}
}

func TestFolderAgentLearn_SaysWhyAFillDidNotRun(t *testing.T) {
	for _, test := range []struct{ state, reason, want string }{
		{projectlibrary.FillNeedsOwner, projectlibrary.FillNoModel, folderagent.LearningReasonNoModel},
		{projectlibrary.FillNeedsOwner, projectlibrary.FillNoAssistant, folderagent.LearningReasonNoAssistant},
		{projectlibrary.FillNeedsOwner, projectlibrary.FillAssistantMissing, folderagent.LearningReasonAssistantMissing},
		{projectlibrary.FillNeedsOwner, projectlibrary.FillPluginUpdate, folderagent.LearningReasonPluginUpdate},
		{projectlibrary.FillNeedsOwner, projectlibrary.FillPackageUpdate, folderagent.LearningReasonPackageUpdate},
		{projectlibrary.FillStopped, projectlibrary.FillPluginFailed, folderagent.LearningReasonPluginFailed},
		{projectlibrary.FillStopped, projectlibrary.FillTimeLimit, folderagent.LearningReasonTimeLimit},
		{projectlibrary.FillStopped, projectlibrary.FillRestarted, folderagent.LearningReasonRestarted},
		{projectlibrary.FillStopped, projectlibrary.FillNoCall, folderagent.LearningReasonNoCall},
		{projectlibrary.FillStopped, projectlibrary.FillModelError, folderagent.LearningReasonModelError},
		{projectlibrary.FillCanceled, projectlibrary.FillDetailsOff, folderagent.LearningReasonDetailsOff},
	} {
		f := newFillLearnFixture(t, &fakeFiller{offered: true, end: projectlibrary.FillRequest{State: test.state, Reason: test.reason}})
		if final, _ := f.learnAll(t, 3); final.Status != folderagent.LearningStopped || final.Reason != test.want {
			t.Errorf("%s: %+v", test.reason, final)
		}
	}
	f := newFillLearnFixture(t, &fakeFiller{offered: true, err: errors.New("no")})
	if final, _ := f.learnAll(t, 3); final.Status != folderagent.LearningStopped || final.Reason != "" || len(f.library.rootKeys) != 0 {
		t.Fatalf("refused: %+v", final)
	}
}

// In a Home nothing installed fills, an installed app plugin of an earlier release
// says it needs its update; nothing is asked, and nothing is listed.
func TestFolderAgentLearn_AnEarlierPluginSaysItNeedsItsUpdate(t *testing.T) {
	entry, ok := reviewedintegration.Get("ori_reaper")
	if !ok {
		t.Fatal("no reviewed app plugin")
	}
	for name, test := range map[string]struct {
		installed []plugin.InstalledPlugin
		reason    string
	}{
		"an earlier release": {[]plugin.InstalledPlugin{{Name: entry.PluginID, Enabled: true, WorkspaceSurfaces: &plugin.SurfaceContribution{
			ProjectFacts: &plugin.ProjectFactsRef{ServiceID: "svc", Operation: "project.facts.read", Formats: []string{"reaper"}}}}}, folderagent.LearningReasonPluginUpdate},
		"no app plugin": {nil, ""},
	} {
		filler := &fakeFiller{}
		f := newFillLearnFixture(t, filler)
		f.songs.installed = func() ([]plugin.InstalledPlugin, error) { return test.installed, nil }
		final, _ := f.learnAll(t, 3)
		if final.Status != folderagent.LearningStopped || final.Reason != test.reason || len(filler.asks)+len(f.library.rootKeys) != 0 {
			t.Errorf("%s: %+v, asks %d, listings %d", name, final, len(filler.asks), len(f.library.rootKeys))
		}
	}
}
