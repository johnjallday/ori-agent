package projectlibrary

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// linkSongs lists workspaces in a Home and gives each its own library record,
// in the order given.
func linkSongs(tb testing.TB, file workspace.Store, scope Scope, records []Entry) {
	tb.Helper()
	home, err := file.Get(scope.HomeID)
	if err != nil {
		tb.Fatal(err)
	}
	state := home.GetAssistantProgramState()
	var doc Document
	if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
		tb.Fatal(err)
	}
	doc.Entries = append(doc.Entries, records...)
	for _, record := range records {
		state.LinkedProjectIDs = append(state.LinkedProjectIDs, record.Link.WorkspaceID)
	}
	if state.ProjectLibrary, err = json.Marshal(doc); err != nil {
		tb.Fatal(err)
	}
	home.SetAssistantProgramState(state)
	if err := file.Save(home); err != nil {
		tb.Fatal(err)
	}
}

func songRecord(scope Scope, workspaceID, stage string) Entry {
	return Entry{ID: newID(), Revision: 1, Fields: Fields{Stage: stage},
		Link: &ExactLink{WorkspaceID: workspaceID, LinkID: workspace.AssistantProjectLinkID(scope.HomeID, workspaceID), Revision: 1}}
}

func TestStageForWorkspace(t *testing.T) {
	file, scope := libraryHome(t)
	s := NewStore(file)
	if stage, err := s.StageForWorkspace(scope, "song-a"); stage != "" || !errors.Is(err, ErrNotInitialized) {
		t.Fatalf("before the library is on: %q %v", stage, err)
	}
	initializeLibrary(t, s, scope)
	elsewhere := songRecord(scope, "moved-here", "idea")
	elsewhere.Link.LinkID = workspace.AssistantProjectLinkID("another-home", "moved-here")
	linkSongs(t, file, scope, []Entry{
		songRecord(scope, "song-a", "mixing"), songRecord(scope, "song-b", "writing"), songRecord(scope, "song-c", ""),
		songRecord(scope, "agreed", "editing"), songRecord(scope, "agreed", "editing"),
		songRecord(scope, "disputed", "editing"), songRecord(scope, "disputed", "mixing"),
		songRecord(scope, "half-set", "editing"), songRecord(scope, "half-set", ""),
		elsewhere,
	})
	for workspaceID, want := range map[string]string{
		"song-a": "mixing", "song-b": "writing", "song-c": "", "agreed": "editing", "disputed": "", "half-set": "",
		// A record whose link is not this Home's own, and no record at all.
		"moved-here": "", "unknown": "", "": "",
	} {
		if stage, err := s.StageForWorkspace(scope, workspaceID); err != nil || stage != want {
			t.Errorf("%q = %q, %v, want %q", workspaceID, stage, err, want)
		}
	}

	// A song the Home no longer lists leaves a record behind, which tells nothing.
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	state := home.GetAssistantProgramState()
	state.LinkedProjectIDs = nil
	home.SetAssistantProgramState(state)
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	if stage, err := s.StageForWorkspace(scope, "song-a"); err != nil || stage != "" {
		t.Fatalf("a detached song = %q, %v", stage, err)
	}
}

// BenchmarkStageForWorkspace is the library's part of what the stage adds to a
// call, with 1,000 songs and, as the server has it, a second copy of the Base to
// compare. Here both copies are files; the server's first one is in SQLite.
//
//	go test ./internal/projectlibrary -run '^$' -bench BenchmarkStageForWorkspace -benchtime=100x
func BenchmarkStageForWorkspace(b *testing.B) {
	logger.SetLevel(logger.ErrorLevel)
	b.Cleanup(func() { logger.SetLevel(logger.InfoLevel) })
	fixture := newThousandRecordFixture(b)
	file, err := workspace.NewFileStore(fixture.root)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = file.Close() })
	linkSongs(b, file, fixture.scope, []Entry{songRecord(fixture.scope, "last-song", "mixing")})
	home, err := file.Get(fixture.scope.HomeID)
	if err != nil {
		b.Fatal(err)
	}
	s := NewStore(workspace.NewSyncStore(file, file))
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if stage, err := s.StageForWorkspace(fixture.scope, "last-song"); err != nil || stage != "mixing" {
			b.Fatalf("%q %v", stage, err)
		}
	}
	b.ReportMetric(float64(len(home.GetAssistantProgramState().ProjectLibrary)), "library-bytes")
}
