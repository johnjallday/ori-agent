package folderagent

import (
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/llm"
)

// lookWithWords links one folder and lets the lead's turn answer with words.
func lookWithWords(t *testing.T, root, whatItIs string) (*linkedHarness, RecordKey, View) {
	t.Helper()
	l := newLinkedHarness(t)
	l.svc.deps.Turns = &scriptedTurns{responses: []*llm.ChatResponse{{Content: "What it is: " + whatItIs +
		"\nPlan: Nothing needs doing first.\nSuggested goal: Finish the songs.\nNext: Finish the first song."}}}
	key := l.link(t, "night", root)
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	return l, key, view
}

func rememberStepOf(view View) (bool, bool, string) {
	if view.Plan == nil {
		return false, false, ""
	}
	for _, s := range view.Plan.Steps {
		if s.Handle == StepRemember {
			return true, s.Chosen, s.Why
		}
	}
	return false, false, ""
}

func lineOf(view View, kind string) (string, string, bool) {
	if view.Plan == nil {
		return "", "", false
	}
	for _, l := range view.Plan.Lines {
		if l.Kind == kind {
			return l.Name, l.Detail, true
		}
	}
	return "", "", false
}

// PRD 32, 34, 36, 37: the report offers Remember what <folder> is, ticked,
// with the sentence under it; the plan line says what is saved. The look
// itself saved nothing.
func TestRemember_OfferedTickedWithTheSentence(t *testing.T) {
	l, _, view := lookWithWords(t, oneSong(t, "Night Drive"), "One REAPER song in progress.")
	offered, chosen, why := rememberStepOf(view)
	if !offered || !chosen || why != "What Night Drive is: One REAPER song in progress." {
		t.Fatalf("step = %v %v %q; steps %+v", offered, chosen, why, view.Plan.Steps)
	}
	for _, s := range view.Plan.Steps {
		if s.Handle == StepRemember && s.Title != "Remember what Night Drive is" {
			t.Fatalf("title = %q", s.Title)
		}
	}
	name, detail, ok := lineOf(view, StepRemember)
	if !ok || name != "Save what Night Drive is in Memory" || detail != why {
		t.Fatalf("line = %q %q %v", name, detail, ok)
	}
	l.noWorkspaceWideEffects(t)
}

// PRD 38: this step alone can be set up, as a Memory-only plan; PRD 37:
// unticked, the run saves nothing.
func TestRemember_AloneRunsAndUntickedSavesNothing(t *testing.T) {
	l, key, view := lookWithWords(t, oneSong(t, "Night Drive"), "One REAPER song in progress.")
	alone := BuildPlan(*mustRecord(t, l, key), []string{StepRemember})
	if !alone.Runnable || alone.Stage != foldermap.StageFolder || alone.RememberText == "" || len(alone.Candidates) != 0 || !adviceOrRulesOnly(alone) {
		t.Fatalf("remember alone = %+v", alone)
	}
	var others []string
	for _, s := range view.Plan.Steps {
		if s.Handle != StepRemember && s.Chosen {
			others = append(others, s.Handle)
		}
	}
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{Selected: others, PlanDigest: BuildPlan(*mustRecord(t, l, key), others).Digest}); err != nil {
		t.Fatal(err)
	}
	l.svc.Wait()
	if len(l.setups.runs) != 1 || l.setups.runs[0].RememberText != "" {
		t.Fatalf("unticked run = %+v", l.setups.runs)
	}
	for _, line := range l.setups.runs[0].Lines {
		if line.Kind == StepRemember {
			t.Fatal("an unticked step reached the run")
		}
	}
}

func mustRecord(t *testing.T, l *linkedHarness, key RecordKey) *Record {
	t.Helper()
	rec, err := l.svc.RecordAt("me", key)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

// PRD 35: no sentence (no model, so no finished turn), or one that fails the
// checks (a path, more than three sentences), offers no step.
func TestRemember_NotOfferedWithoutAGoodSentence(t *testing.T) {
	l := newLinkedHarness(t)
	key := l.link(t, "night", oneSong(t, "Night Drive"))
	view, err := l.svc.ViewAt(t.Context(), "me", key)
	if err != nil {
		t.Fatal(err)
	}
	if offered, _, _ := rememberStepOf(view); offered {
		t.Fatal("a look with no model offers the step")
	}
	for name, words := range map[string]string{
		"path":      "Songs kept in /Users/me/Music/Night Drive for now.",
		"sentences": "One song. Two takes. Three mixes. Four notes.",
	} {
		_, _, view := lookWithWords(t, oneSong(t, "Night Drive"), words)
		if offered, _, _ := rememberStepOf(view); offered {
			t.Fatalf("%s: offered %q", name, words)
		}
	}
}

// PRD 39: a place of its own excludes the step, as it excludes every step:
// while the place is chosen the step is not listed at all
// (linked-folder-becomes-place: the workspace of its own carries the look
// over), and choosing another way brings it back. The fed folder's own report
// never offers it (PRD 44).
func TestRemember_APlaceOfItsOwnExcludesItAndAFedFolderNeverHasIt(t *testing.T) {
	l, key, view := lookWithWords(t, demo(t), "Albums and picker songs, mostly REAPER.")
	if offered, chosen, _ := rememberStepOf(view); offered || chosen {
		t.Fatalf("with a place of its own ticked by default: offered %v chosen %v", offered, chosen)
	}
	tools, _ := stepOfKind(view.Plan, folderlook.StepIntegration)
	other, err := l.svc.PlanWithHiresAt(t.Context(), "me", key, []string{tools.Handle}, nil)
	if err != nil || !slices.ContainsFunc(other.Steps, func(s folderlook.Step) bool { return s.Kind == StepRemember }) {
		t.Fatalf("the tools instead: remember offered = %v (%v)", other.Steps, err)
	}
	both := BuildPlan(*mustRecord(t, l, key), []string{HandlePlace, StepRemember})
	if both.RememberText != "" || !slices.Equal(both.Selected, []string{HandlePlace}) {
		t.Fatalf("place and remember = %+v", both.Selected)
	}
	fed := Record{FolderName: "Ori Music Demo", Turn: &TurnReceipt{Status: TurnFinished}}
	fed.Sections = mustRecord(t, l, key).Sections
	if fed.rememberText() != "" {
		t.Fatal("a fed folder's record offers the linked step")
	}
	if !strings.HasPrefix(LinkedMemoryProvenance(*mustRecord(t, l, key)), "linked_look/night/") {
		t.Fatalf("provenance = %q", LinkedMemoryProvenance(*mustRecord(t, l, key)))
	}
}
