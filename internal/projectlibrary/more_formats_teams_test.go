package projectlibrary

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

// An FL Studio song and a Pro Tools song go on the map with the Base's plain
// song team, as an Ableton set does: the newest saved file of one app, asking
// nothing; files of two apps ask for the choice (fl-studio-pro-tools-songs
// requirements 3, 4 and 7). With or without REAPER's plugin, nothing else
// takes them.
func TestSongTeams_FLStudioAndProToolsSongsGoOnTheMapWithThePlainTeam(t *testing.T) {
	for _, keepReaper := range []bool{true, false} {
		a, scope, roots, file, tree, installed := activationFixture(t)
		inspector := NewActivationInspector(a.library, roots, withSongTeams(t, file, scope, installed, keepReaper), file)
		write := func(folder string, files map[string]int) {
			t.Helper()
			if err := os.MkdirAll(folder, 0o750); err != nil {
				t.Fatal(err)
			}
			for name, day := range files {
				path := filepath.Join(folder, name)
				if err := os.WriteFile(path, []byte("never read"), 0o600); err != nil {
					t.Fatal(err)
				}
				at := time.Date(2026, 12, day, 9, 0, 0, 0, time.UTC)
				if err := os.Chtimes(path, at, at); err != nil {
					t.Fatal(err)
				}
			}
		}
		beat := filepath.Join(tree.root, "Beat")
		write(beat, map[string]int{"Beat.flp": 1, "Beat v2.flp": 3})
		observeFolder(t, inspector, scope, "beat", beat, "fl-studio", "Beat v2.flp", "Beat.flp")
		session := filepath.Join(tree.root, "Session")
		write(session, map[string]int{"Session.ptx": 2})
		observeFolder(t, inspector, scope, "session", session, "pro-tools", "Session.ptx")
		mixed := filepath.Join(tree.root, "Mixed")
		write(mixed, map[string]int{"Mixed.als": 1, "Mixed.flp": 2})
		observeFolder(t, inspector, scope, "mixed", mixed, "ableton", "Mixed.als")

		for id, want := range map[string]string{"beat": "Beat v2.flp", "session": "Session.ptx"} {
			got, err := inspector.Eligibility(t.Context(), scope, id)
			if err != nil || got.State != "review_available" || got.BlueprintID != plainBlueprintID ||
				!slices.Equal(got.ProjectRoleLabels, []string{"Song Assistant"}) || got.ProjectFile != want {
				t.Fatalf("REAPER kept %v, %s: %+v %v", keepReaper, id, got, err)
			}
		}
		// The folder as it is now is asked too: an FL Studio project saved beside
		// a set makes it a question, whatever the last scan listed.
		got, err := inspector.Eligibility(t.Context(), scope, "mixed")
		if err != nil || got.State != "file_choice_required" || got.ProjectFile != "" || !slices.Equal(got.ProjectFiles, []string{"Mixed.als"}) {
			t.Fatalf("REAPER kept %v, a set beside an FL Studio project: %+v %v", keepReaper, got, err)
		}
		teams := CompatibleProjectTeams(inspector.installedList(t), stateOwner(t, file, scope), scope)
		for _, format := range []string{"fl-studio", "pro-tools"} {
			if team, ambiguous, ok := ProjectTeamForFormat(teams, format); !ok || ambiguous || team.BlueprintID != "plain-song" {
				t.Fatalf("REAPER kept %v, %s team: %+v %v %v", keepReaper, format, team, ambiguous, ok)
			}
		}
	}
}
