package server

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func firstWeekCompleted(builder *ServerBuilder) map[string]bool {
	done := map[string]bool{}
	for _, id := range progression.SecondBrainFirstWeekQuestIDs() {
		done[id] = builder.progressionEngine.HasCompleted(id)
	}
	return done
}

func firstWeekResolved(builder *ServerBuilder, id string) bool {
	for _, mission := range builder.progressionEngine.Status().Missions {
		if mission.ID == id {
			return mission.Status == "completed" || mission.Status == "skipped"
		}
	}
	return false
}

func newProjectWorkspace(t *testing.T, f *draftServerFixture, name string) string {
	t.Helper()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: name})
	ws.Mission = "Release the debut EP."
	if err := f.builder.workspaceStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	return ws.ID
}

func setUpSecondBrain(t *testing.T, f *draftServerFixture) {
	t.Helper()
	if _, err := f.builder.personalAssistantSecondBrain.Create(t.Context(), "local", personalassistant.SecondBrainCreateInput{RequestID: "mission-setup"}); err != nil {
		t.Fatal(err)
	}
	f.builder.personalAssistantSecondBrain.Wait()
}

// The three first-week missions complete from what Ori wrote into the folder,
// seen on the server, one kind at a time.
func TestFirstWeekMissions_CompleteFromWhatOriWrites(t *testing.T) {
	f := newDraftServerFixture(t)
	service := f.builder.personalAssistantSecondBrain
	setUpSecondBrain(t, f)
	if done := firstWeekCompleted(f.builder); done[progression.CaptureFirstNoteQuestID] || done[progression.SaveFirstJournalQuestID] || done[progression.GiveProjectQuestID] {
		t.Fatalf("a fresh setup completed a first-week mission: %v", done)
	}

	if _, err := service.Capture(t.Context(), "local", "Ask Dana about the pressing run", "mission-capture"); err != nil {
		t.Fatal(err)
	}
	if done := firstWeekCompleted(f.builder); !done[progression.CaptureFirstNoteQuestID] || done[progression.SaveFirstJournalQuestID] {
		t.Fatalf("after a capture: %v", done)
	}

	mirror := journalDailyMirror{builder: f.builder}
	if got := mirror.MirrorDaily(t.Context(), "local", "2026-11-02", "# Journal\n\nShipped the mix."); got != personalhq.DailyMirrored {
		t.Fatalf("the journal was not copied: %q", got)
	}
	if done := firstWeekCompleted(f.builder); !done[progression.SaveFirstJournalQuestID] || done[progression.GiveProjectQuestID] {
		t.Fatalf("after a journal: %v", done)
	}

	// A workspace becomes a project note through the sync, and the sync reports
	// the kind it wrote.
	project := newProjectWorkspace(t, f, "Album Launch")
	if _, err := service.Sync(t.Context(), "local", "test"); err != nil {
		t.Fatal(err)
	}
	if done := firstWeekCompleted(f.builder); !done[progression.GiveProjectQuestID] {
		t.Fatalf("after a project note for %s: %v", project, done)
	}
}

// The Journal toast says "copied to Daily in your notes" only when a note was
// written, and that is the only time the mission completes (FR24): a day the
// user already wrote in Daily is theirs, the toast says so, and nothing was
// added.
func TestFirstWeekMissions_AJournalDayTheUserOwnsDoesNotCompleteTheMission(t *testing.T) {
	f := newDraftServerFixture(t)
	setUpSecondBrain(t, f)
	view, err := f.builder.personalAssistantSecondBrain.Status(t.Context(), "local")
	if err != nil || view.Source == nil {
		t.Fatalf("status = %+v, %v", view.Source, err)
	}
	daily := filepath.Join(view.Source.Path, "Daily")
	if err := os.MkdirAll(daily, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(daily, "2026-11-03.md"), []byte("My own day.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	mirror := journalDailyMirror{builder: f.builder}
	if got := mirror.MirrorDaily(t.Context(), "local", "2026-11-03", "# Journal\n\nShipped the mix."); got != personalhq.DailyUserOwned {
		t.Fatalf("a day the user wrote = %q, want %q", got, personalhq.DailyUserOwned)
	}
	if f.builder.progressionEngine.HasCompleted(progression.SaveFirstJournalQuestID) {
		t.Fatal("a journal that was not copied completed the mission")
	}
	// The next day's Journal is copied, and that one counts.
	if got := mirror.MirrorDaily(t.Context(), "local", "2026-11-04", "# Journal\n\nMixed the second song."); got != personalhq.DailyMirrored {
		t.Fatalf("the next day = %q", got)
	}
	if !f.builder.progressionEngine.HasCompleted(progression.SaveFirstJournalQuestID) {
		t.Fatal("the first Journal copied to Daily did not complete the mission")
	}
}

// The reconcile and the backfill read the snapshot, and the snapshot reads the
// folder: an install whose notes already hold a capture sees the mission done
// from durable state, never from the browser.
func TestFirstWeekMissions_TheSnapshotReadsTheNotesOnDisk(t *testing.T) {
	f := newDraftServerFixture(t)
	service := f.builder.personalAssistantSecondBrain
	if snapshot := f.builder.scanProgression(); snapshot.SecondBrainCaptured || snapshot.SecondBrainJournaled || snapshot.SecondBrainProject {
		t.Fatalf("nothing connected: %+v", snapshot)
	}
	setUpSecondBrain(t, f)
	if _, err := service.Capture(t.Context(), "local", "An old capture", "old-capture"); err != nil {
		t.Fatal(err)
	}

	snapshot := f.builder.scanProgression()
	if !snapshot.SecondBrainCaptured || snapshot.SecondBrainJournaled || snapshot.SecondBrainProject {
		t.Fatalf("snapshot = %+v", snapshot)
	}
}

// "I don't keep notes" takes every notes quest out of the Quests list and its
// count, read on the running server's own status, and records no skip: the
// quests cannot apply, which is not the same as put off (quests-one-list FR5,
// FR6).
func TestNotesQuests_ADeclinedAskLeavesThemOutOfTheList(t *testing.T) {
	f := newDraftServerFixture(t)
	engine := f.builder.progressionEngine
	notesQuests := append([]string{progression.SecondBrainQuestID}, progression.SecondBrainFirstWeekQuestIDs()...)
	before := engine.Status()
	for _, id := range notesQuests {
		if !firstWeekListed(before, id) {
			t.Fatalf("%s is missing before any decision", id)
		}
	}
	if _, err := f.builder.personalAssistantSecondBrain.DecideAsk(t.Context(), "local", secondbrain.DecisionNone, "ask-none"); err != nil {
		t.Fatal(err)
	}
	after := engine.Status()
	for _, id := range notesQuests {
		if firstWeekListed(after, id) {
			t.Fatalf("%s is still listed after declining", id)
		}
		if firstWeekResolved(f.builder, id) {
			t.Fatalf("%s was recorded as resolved", id)
		}
	}
	if after.TotalCount != before.TotalCount-len(notesQuests) {
		t.Fatalf("count after declining = %d, before %d", after.TotalCount, before.TotalCount)
	}
}

func firstWeekListed(status progression.Status, id string) bool {
	for _, mission := range status.Missions {
		if mission.ID == id {
			return true
		}
	}
	return false
}

// Which notes quests can apply, from the notes connection alone: a declined ask
// with nothing connected rules them all out, a vault the person connected rules
// out only the ones that wait on Ori's writes, and a folder Ori set up rules
// out none, whatever the ask once said.
func TestNotesApplicability(t *testing.T) {
	cases := []struct {
		name             string
		view             personalassistant.SecondBrainView
		declined, notOri bool
	}{
		{"nothing decided", personalassistant.SecondBrainView{Status: personalassistant.SecondBrainNotConnected}, false, false},
		{"declined", personalassistant.SecondBrainView{
			Status: personalassistant.SecondBrainNotConnected, Ask: personalassistant.SecondBrainAskView{State: secondbrain.AskDeclined},
		}, true, false},
		{"own vault", personalassistant.SecondBrainView{
			Status: personalassistant.SecondBrainConnected,
			Source: &personalassistant.SecondBrainSourceView{Origin: secondbrain.OriginConnected},
		}, false, true},
		{"Ori's folder after a decline", personalassistant.SecondBrainView{
			Status: personalassistant.SecondBrainConnected, Ask: personalassistant.SecondBrainAskView{State: secondbrain.AskDeclined},
			Source: &personalassistant.SecondBrainSourceView{Origin: secondbrain.OriginCreatedByOri},
		}, false, false},
	}
	for _, tc := range cases {
		declined, notOri := notesApplicability(tc.view)
		if declined != tc.declined || notOri != tc.notOri {
			t.Fatalf("%s: declined %t notOri %t", tc.name, declined, notOri)
		}
	}
}
