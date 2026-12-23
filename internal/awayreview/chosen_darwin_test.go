package awayreview

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func chosenFixture(t *testing.T) (*Service, string) {
	t.Helper()
	s, _, docs := folderFixture(t)
	dir := filepath.Join(docs, "Project")
	for _, path := range []string{"", "Omit", "Linked", "Workspace", "In"} {
		if err := os.Mkdir(filepath.Join(dir, path), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"../Sibling.txt", "Omit/private.txt", "Linked/no.txt", "Workspace/workspace.json", "Workspace/inner.txt", "In/receipt.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("Reference: PINE-422. Hidden summary."), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(docs, filepath.Join(dir, "Escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(docs, "Sibling.txt"), filepath.Join(dir, "Alias.txt")); err != nil {
		t.Fatal(err)
	}
	_, err := s.db.Exec(`INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES('parent','me',?,'w',1,'ready');
	 INSERT INTO library_sources(source,epoch,exclusions,snapshot) VALUES('parent','e','["Project/Omit"]','not an index')`, docs)
	if err != nil {
		t.Fatal(err)
	}
	fs := filesearch.Service{Options: filesearch.Options{DB: s.db, Policy: func() filesearch.Policy {
		return filesearch.Policy{Home: filepath.Dir(docs), Protected: []string{filepath.Join(docs, "Data")}}
	}}}
	s.host.PickFolder = func(context.Context) (string, bool, error) { return dir, true, nil }
	s.host.ChosenRoot = func(ctx context.Context, owner, path string) (filesearch.AwayRoot, error) {
		return fs.ChosenRoot(ctx, owner, path, []string{filepath.Join(dir, "Linked")})
	}
	return s, dir
}

func chosenStart(t *testing.T, s *Service, contents bool) Request {
	t.Helper()
	v := scanDo(t, s, Request{Action: "scan-pick", Revision: s.revision})
	if v.Choice == nil || v.Choice.Contents || strings.Join(v.Choice.Excluded, ",") != "Linked,Omit" {
		t.Fatalf("bad picker result: %+v", v.Choice)
	}
	choice := v.Choice.FolderChoice
	choice.Contents = contents
	confirm := scanDo(t, s, Request{Action: "scan-review", Revision: v.Revision, Choice: &choice})
	return Request{Action: "scan", Revision: v.Revision, Choice: &confirm.Choice.FolderChoice}
}

func finishChosen(t *testing.T, s *Service, start Request) View {
	t.Helper()
	v := scanDo(t, s, start)
	// No Mac resource sample is admitted by the fixture. Run the same reader
	// synchronously so tests can change the drive at exact checkpoints.
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil || run.ID != v.Review || !run.chosen() {
		t.Fatal(err, run)
	}
	if err = s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	run.State = "complete"
	if err = s.transition(t.Context(), "me", &run); err != nil {
		t.Fatal(err)
	}
	return scanDo(t, s, Request{Action: "scan-report", Review: v.Review})
}

func TestChosenDepthAndStaleConfirmations(t *testing.T) {
	s, dir := chosenFixture(t)
	start := chosenStart(t, s, false)
	start.Choice.Contents = true
	rejectScan(t, s, start)
	start.Choice.Contents = false
	rejectScan(t, s, start)
	start = chosenStart(t, s, true)
	if _, err := s.db.Exec(`UPDATE library_sources SET exclusions='[]'`); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, start)
	if _, err := s.db.Exec(`UPDATE library_sources SET exclusions='["Project/Omit"]'`); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, start)
	start = chosenStart(t, s, true)
	if err := os.Rename(dir, dir+"Old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	rejectScan(t, s, start)
	if s.worker != nil || scanDo(t, s, Request{Action: "summary"}).Saved {
		t.Fatal("stale confirmation started work")
	}
}

func TestChosenScanOnlyConfirmedSubtreeAndCurrentEvidence(t *testing.T) {
	for _, change := range []string{"marker", "exclude", "replace", "forget", "restart", "depth"} {
		t.Run(change, func(t *testing.T) {
			s, dir := chosenFixture(t)
			start := chosenStart(t, s, true)
			start.Criteria = &Criteria{Identifiers: []string{"PINE-422"}}
			v := finishChosen(t, s, start)
			if v.Folders[0].Progress.Total != 1 || v.References.Count != 1 || !v.References.Chosen || v.References.Incomplete || len(v.Matches.Items) != 1 || v.Folders[0].Manager != "" || v.Folders[0].Workspace != "" {
				t.Fatal(v, v.References, v.Matches)
			}
			var path string
			if err := s.db.QueryRow(`SELECT group_concat(path) FROM away_files`).Scan(&path); err != nil || path != "In/receipt.txt" {
				t.Fatal(path, err)
			}
			start.Revision = s.revision
			rejectScan(t, s, start)
			hit := Request{Action: "scan-inspect", Review: v.Review, Citation: &v.Matches.Items[0].Ref}
			if len(scanDo(t, s, hit).Matches.Items[0].Quotes) != 1 {
				t.Fatal("no question citation")
			}
			row := referenceView(t, s, v.Review, ReferenceFilter{}).References.Items[0]
			ref := Request{Action: "scan-reference", Review: v.Review, Citation: &row.Ref}
			d := scanDo(t, s, ref).Folders[0].Findings[0]
			if d.Understanding.Sources["reference"].Text != "Reference: PINE-422" || d.Understanding.Summary != "" || d.Advice != nil {
				t.Fatal(d)
			}
			refused(t, s, "me", FileRequest{Key: row.Key, Workspace: "ws", Ref: &row.Ref, Source: "reference"})
			switch change {
			case "marker":
				if err := os.WriteFile(filepath.Join(dir, "workspace.json"), nil, 0600); err != nil {
					t.Fatal(err)
				}
			case "exclude":
				if _, err := s.db.Exec(`UPDATE library_sources SET exclusions='["Project/In"]'`); err != nil {
					t.Fatal(err)
				}
			case "replace":
				if err := os.Rename(dir, dir+"Old"); err != nil {
					t.Fatal(err)
				}
			case "forget":
				scanDo(t, s, Request{Action: "forget", Revision: s.revision})
			case "restart":
				s.Close()
				s = New(s.db, s.resolve, s.host)
				defer s.Close()
			case "depth":
				shallow := chosenStart(t, s, false)
				shallow.Criteria = &Criteria{Types: []string{"receipt"}}
				m := finishChosen(t, s, shallow)
				inspect := Request{Action: "scan-inspect", Review: m.Review, Citation: &m.Matches.Items[0].Ref}
				item := scanDo(t, s, inspect).Matches.Items[0]
				if m.References.Approved || m.References.Count != 0 || item.Text || item.Quotes != nil || item.Status != "metadata" {
					t.Fatal(m, item)
				}
			}
			rejectScan(t, s, ref)
			rejectScan(t, s, hit)
			if change == "replace" {
				if err := os.Rename(dir+"Old", dir); err != nil {
					t.Fatal(err)
				}
			}
			report := Request{Action: "scan-report", Review: v.Review}
			if change == "forget" {
				rejectScan(t, s, report)
				return
			}
			lost := scanDo(t, s, report)
			data, _ := json.Marshal(lost)
			if !lost.References.Incomplete || lost.References.Count != 0 || lost.Folders[0].Progress.Total != 1 || lost.Folders[0].Problem != accessLost || lost.Matches != nil || strings.Contains(string(data), "Project") || strings.Contains(string(data), "PINE") {
				t.Fatal(string(data))
			}
			rejectScan(t, s, ref)
		})
	}
}

func TestChosenCitationCannotReviveAfterNestedWorkspace(t *testing.T) {
	s, dir := chosenFixture(t)
	v := finishChosen(t, s, chosenStart(t, s, true))
	row := referenceView(t, s, v.Review, ReferenceFilter{}).References.Items[0]
	path := filepath.Join(dir, "In", "workspace.json")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		view := scanDo(t, s, Request{Action: "scan-report", Review: v.Review})
		if view.References.Count != 0 || !view.References.Incomplete || view.Folders[0].Progress.Total != 1 {
			t.Fatal(view)
		}
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		rejectScan(t, s, Request{Action: "scan-reference", Review: v.Review, Citation: &row.Ref})
	}
}

func TestChosenExclusionAfterInventoryPreventsReads(t *testing.T) {
	s, _ := chosenFixture(t)
	v := scanDo(t, s, chosenStart(t, s, true))
	s.worker.stop()
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.inventory(t.Context(), "me", run, run.Selected[0]); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if _, err := s.db.Exec(`UPDATE library_sources SET exclusions='["Project/In"]'`); err != nil {
		t.Fatal(err)
	}
	if err := s.reviewFiles(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	scanDo(t, s, Request{Action: "scan-stop", Revision: v.Revision, Review: v.Review})
	lost := scanDo(t, s, Request{Action: "scan-report", Review: v.Review})
	if !lost.References.Incomplete || lost.Folders[0].Problem != accessLost || lost.Folders[0].Progress.Remaining != 1 {
		t.Fatal(lost)
	}
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_files`).Scan(&n); err != nil || n != 0 {
		t.Fatal(err, n)
	}
}

func TestChosenOrdinaryScanResumeAndStop(t *testing.T) {
	s, _ := chosenFixture(t)
	v := scanDo(t, s, chosenStart(t, s, true))
	command := func(action string) Request { return Request{Action: action, Revision: s.revision, Review: v.Review} }
	if paused := scanDo(t, s, command("scan-pause")); paused.State != "paused" {
		t.Fatal(paused)
	}
	if resumed := scanDo(t, s, command("scan-resume")); resumed.Review != v.Review || resumed.Folders[0].Problem != "" {
		t.Fatal(resumed)
	}
	scanDo(t, s, command("scan-pause"))
	run, err := s.load(t.Context(), "me")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.inventory(t.Context(), "me", run, run.Selected[0]); !ok || err != nil {
		t.Fatal(ok, err)
	}
	s.Close()
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	lost := scanDo(t, next, Request{Action: "scan-options"})
	if lost.State != "paused" || lost.Folders[0].Problem != accessLost {
		t.Fatal(lost)
	}
	rejectScan(t, next, Request{Action: "scan-resume", Revision: lost.Revision, Review: v.Review})
	scanDo(t, next, Request{Action: "scan-stop", Revision: lost.Revision, Review: v.Review})
	if err := run.checkSession(t.Context(), s.db, "me"); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	report := scanDo(t, next, Request{Action: "scan-report", Review: v.Review})
	if !report.References.Incomplete || report.Folders[0].Progress.Remaining != 1 || report.State != "interrupted" {
		t.Fatal(report)
	}
}
