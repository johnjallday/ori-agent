package sessionhttp

import (
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// The Map's set-up card follows the set-up's own root: not connected, not
// listed, listing now, cut off by a restart, failed, or listed (with how many
// songs, and whether some folders were not checked).
func TestBaseSetupStageFollowsTheSetUpsRoot(t *testing.T) {
	now := time.Now()
	revoked := now.Add(-time.Hour)
	songs := []projectlibrary.Entry{
		{ID: "a", Observations: []projectlibrary.Observation{{RootID: "r1"}}},
		{ID: "b", Observations: []projectlibrary.Observation{{RootID: "r1"}}},
		{ID: "c", Observations: []projectlibrary.Observation{{RootID: "other"}}},
	}
	doc := func(scans ...projectlibrary.Scan) projectlibrary.Document {
		return projectlibrary.Document{Revision: 9, Entries: songs, Scans: scans, Roots: []projectlibrary.Root{
			{ID: "r1", Path: "/music/Ori Music Demo", Revision: 1},
			{ID: "gone", Path: "/music/Gone", Revision: 1, RevokedAt: &revoked},
		}}
	}
	scan := func(status string, started time.Time, extra ...func(*projectlibrary.Scan)) projectlibrary.Scan {
		s := projectlibrary.Scan{ID: status, RootID: "r1", RootRevision: 1, Status: status, StartedAt: started, IncludeSubfolders: true}
		for _, change := range extra {
			change(&s)
		}
		return s
	}
	for _, tc := range []struct {
		name     string
		doc      projectlibrary.Document
		root     string
		inactive map[string]bool
		stage    string
		songs    int
		partial  bool
	}{
		{"never connected", doc(), "", nil, baseSetupConnect, -1, false},
		{"its folder was disconnected", doc(), "gone", nil, baseSetupConnect, -1, false},
		{"its root needs review", doc(), "r1", map[string]bool{"r1": true}, baseSetupConnect, -1, false},
		{"connected, not listed", doc(), "r1", nil, baseSetupList, -1, false},
		{"listing now", doc(scan("running", now)), "r1", nil, baseSetupListing, -1, false},
		{"cut off by a restart", doc(scan("running", processStartedAt.Add(-time.Minute))), "r1", nil, baseSetupInterrupted, -1, false},
		{"running far too long", doc(scan("running", now.Add(-time.Hour))), "r1", nil, baseSetupInterrupted, -1, false},
		{"the last listing failed", doc(scan("complete", now.Add(-time.Hour)), scan("failed", now)), "r1", nil, baseSetupList, -1, false},
		{"listed", doc(scan("complete", now)), "r1", nil, baseSetupResult, 2, false},
		{"cut short by its limits", doc(scan("partial", now, func(s *projectlibrary.Scan) { s.PartialReason = "time" })), "r1", nil, baseSetupResult, 2, true},
		{"a smaller folder's scan is not the set-up's", doc(scan("complete", now), scan("failed", now, func(s *projectlibrary.Scan) { s.ScopeID = "sub" })), "r1", nil, baseSetupResult, 2, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := baseSetupStage(baseSetupView{Open: true, Folder: "Ori Music Demo"}, tc.doc, tc.root, tc.inactive, now)
			if got.Stage != tc.stage || got.Partial != tc.partial || got.Revision != 9 {
				t.Fatalf("view = %+v", got)
			}
			if (tc.songs < 0) != (got.Songs == nil) || (got.Songs != nil && *got.Songs != tc.songs) {
				t.Fatalf("songs = %v, want %d", got.Songs, tc.songs)
			}
			if connected := tc.stage != baseSetupConnect; connected != (got.Path == "/music/Ori Music Demo" && got.RootID == "r1") {
				t.Fatalf("path %q root %q", got.Path, got.RootID)
			}
		})
	}
}
