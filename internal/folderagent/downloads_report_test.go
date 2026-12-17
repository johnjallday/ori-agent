package folderagent

import (
	"errors"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

func TestDownloadsReportProjectsOldRunsWithoutChangingOtherReports(t *testing.T) {
	root := oneSong(t, "Downloads")
	l, key, _ := lookWithWords(t, root, "Several downloads to review.")
	policy := "downloads"
	l.svc.deps.KnownFolderRoot = func(id string) (string, error) {
		if id == policy {
			return root, nil
		}
		return "", nil
	}
	available := true
	l.svc.deps.CanSuggestDownloads = func(id, link string) bool { return available && id == key.WorkspaceID && link == key.Link }
	view := func() View {
		v, err := l.svc.ViewAt(t.Context(), "me", key)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, policy = range []string{"desktop", "documents", "ordinary"} {
		if v := view(); v.AsksWhere || !slices.Contains(v.Actions, ActionKeep) {
			t.Fatalf("changed %s report", policy)
		}
	}
	policy = "downloads"
	available = false
	legacy := view()
	if legacy.AsksWhere || slices.Contains(legacy.Plan.Selected, "file-curator") {
		t.Fatalf("unavailable: %+v", legacy.Plan)
	}
	legacy.Plan.Selected = append(legacy.Plan.Selected, "file-curator")
	legacy.Plan.Lines = append(legacy.Plan.Lines, personalassistant.FolderPlanLine{Kind: FolderPlanFilingAdvice, Step: "file-curator"})
	available = true
	v := view()
	if !v.AsksWhere || slices.Contains(v.Actions, ActionKeep) || slices.Contains(v.Plan.Selected, "file-curator") || !slices.Contains(v.Plan.Selected, StepRemember) || len(v.Candidates) != 0 {
		t.Fatalf("new projection: %+v", v)
	}
	if _, err := l.svc.SetUpAt(t.Context(), "me", key, SetUpRequest{PlanDigest: v.Plan.Digest, Selected: legacy.Plan.Selected}); !errors.Is(err, personalassistant.ErrFolderPlanChanged) {
		t.Fatalf("accepted retired step: %v", err)
	}
	for _, state := range []State{StateReported, StateKept, StateSetUp} {
		_, err := l.svc.deps.Store.UpdateAt(key, func(r *Record) error {
			r.State = state
			r.Setup = &Setup{Status: personalassistant.FolderSetupDone, Selected: legacy.Plan.Selected, Lines: legacy.Plan.Lines}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		v = view()
		if !v.AsksWhere || v.FilingRecommendationDone || slices.Contains(v.Setup.Selected, "file-curator") || slices.ContainsFunc(v.Setup.Lines, func(l personalassistant.FolderPlanLine) bool { return l.Kind == FolderPlanFilingAdvice }) {
			t.Fatalf("legacy %s receipt: %+v", state, v.Setup)
		}
		if state != StateSetUp && !v.Plan.Runnable {
			t.Fatal("historical run blocked new plan")
		}
		saved, _ := l.svc.deps.Store.ReadAt(key)
		if !slices.Contains(saved.Setup.Selected, "file-curator") {
			t.Fatal("projection rewrote record")
		}
	}
}
