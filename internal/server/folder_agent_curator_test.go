package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
)

func TestFolderHireCannotSelectRetiredCurator(t *testing.T) {
	for _, policy := range []folderlook.RootPolicy{folderlook.RootOrdinary, folderlook.RootDownloads, folderlook.RootDocuments, folderlook.RootDesktop} {
		facts := foldermap.Facts{Dump: true, RootLooseFiles: 36}
		rec := folderagent.Record{FolderName: "Loose files", AgentName: "Manager", RootPolicy: policy, Facts: facts, Candidates: folderlook.CandidatesForPolicy(policy, facts, folderlook.Readiness{})}
		if len(rec.Candidates) != 0 {
			t.Fatal(rec.Candidates)
		}
		rec.Candidates = []folderlook.Candidate{{ID: "file-curator", Kind: "file_curator", Required: true, Name: "Filing"}}
		if plan := folderagent.BuildPlan(rec, []string{"file-curator"}); plan.Runnable || len(plan.Steps) != 0 {
			t.Fatalf("%s: stale offer accepted: %+v", policy, plan)
		}
	}
}
