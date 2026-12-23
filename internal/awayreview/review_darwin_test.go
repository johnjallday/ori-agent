package awayreview

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/filesearch"
)

func folderFixture(t *testing.T) (*Service, *Scope, string) {
	t.Helper()
	s, scope := fixture(t)
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	docs := filepath.Join(home, "Documents")
	if err = os.Mkdir(docs, 0700); err != nil {
		t.Fatal(err)
	}
	fs := filesearch.Service{Options: filesearch.Options{DB: s.db, Policy: func() filesearch.Policy {
		return filesearch.Policy{Home: home, Protected: []string{filepath.Join(home, "Data")}}
	}}}
	scope.Root, err = fs.AwayRoot(t.Context(), "me", "documents", []string{filepath.Join(docs, "Private")})
	if err != nil {
		t.Fatal(err)
	}
	return s, scope, docs
}

func TestAwayVersionDepthAndExclusions(t *testing.T) {
	s, scope, docs := folderFixture(t)
	if err := os.Mkdir(filepath.Join(docs, "Private"), 0700); err != nil {
		t.Fatal(err)
	}
	put := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(docs, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const path = "contract 2030-02-02.txt"
	put(path, "Keep this secret. Expires on 2031-03-12. Due 2031-02-31.")
	put("other.txt", "Invoice due 2031-04-01")
	put("Private/no.txt", "Private")
	put(".hidden", "private")
	if err := os.Symlink(filepath.Join(docs, path), filepath.Join(docs, "alias")); err != nil {
		t.Fatal(err)
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	review := func(id string, wantReused int) {
		t.Helper()
		if err := s.reviewFiles(t.Context(), "me", session{ID: id, Selected: []Selection{sel}}); err != nil {
			t.Fatal(err)
		}
		var count, reused int
		if err := s.db.QueryRow(`SELECT count(*),coalesce(sum(reused),0) FROM away_files WHERE run=?`, id).Scan(&count, &reused); err != nil || count != 2 || reused != wantReused {
			t.Fatalf("%s: count %d reused %d err %v", id, count, reused, err)
		}
	}
	review("one", 0)
	var raw string
	if err := s.db.QueryRow(`SELECT result FROM away_files WHERE path=?`, path).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	// Approved text can now supply a bounded summary and quotes. Only the
	// valid, explicitly stated date qualifies as a date finding.
	var result filesearch.Observation
	if json.Unmarshal([]byte(raw), &result) != nil || len(result.Dates) != 1 || !strings.HasPrefix(result.Dates[0], "Expires on 2031-03-12") || result.Understanding == nil || result.Understanding.Summary != "Keep this secret." || strings.Contains(raw, "2030-02-02") {
		t.Fatal(raw)
	}
	review("two", 2)
	put(path, "Renewal: 2032-12-24")
	review("three", 1)
	sel.Contents = false
	review("metadata", 0)
	var metadata filesearch.Observation
	if err := s.db.QueryRow(`SELECT result FROM away_files WHERE path=? AND contents=0`, path).Scan(&raw); err != nil || json.Unmarshal([]byte(raw), &metadata) != nil || metadata.Status != "metadata" || len(metadata.Dates) != 0 || metadata.Understanding != nil {
		t.Fatal(raw, err)
	}
	if err := s.forget(t.Context(), "me"); err != nil {
		t.Fatal(err)
	}
	review("after-forget", 0)
}

func TestAwayFrozenInventoryAndLostManager(t *testing.T) {
	s, scope, docs := folderFixture(t)
	for i := range 130 {
		if err := os.WriteFile(filepath.Join(docs, fmt.Sprintf("sample%d.txt", i)), []byte("draft"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	if ok, err := s.inventory(t.Context(), "me", session{ID: "run"}, sel); err != nil || !ok {
		t.Fatal(ok, err)
	}
	batch, err := s.pending(t.Context(), "me", "run", sel.Proof)
	if err != nil || len(batch) != 16 {
		t.Fatal(len(batch), err)
	}
	name := filepath.Join(docs, batch[0].Path)
	if err = os.Rename(name, name+".saved"); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(name, []byte("Due 2032-04-02"), 0600); err != nil {
		t.Fatal(err)
	}
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if err = next.reviewFolder(t.Context(), "me", session{ID: "run"}, sel); err != nil {
		t.Fatal(err)
	}
	var raw string
	var count int
	var got filesearch.Observation
	if err = s.db.QueryRow(`SELECT count(*),max(CASE WHEN path=? THEN result END) FROM away_files`, batch[0].Path).Scan(&count, &raw); err != nil || count != 130 || json.Unmarshal([]byte(raw), &got) != nil || got.Status != "skipped" || got.Checked == "" || len(got.Dates) != 0 {
		t.Fatal(count, raw, err)
	}
	if ok, err := s.inventory(t.Context(), "me", session{ID: "next"}, sel); err != nil || !ok {
		t.Fatal(ok, err)
	}
	scope.Instance = "someone else"
	if err = next.reviewFolder(t.Context(), "me", session{ID: "next"}, sel); err != nil {
		t.Fatal(err)
	}
	if err = s.db.QueryRow(`SELECT problem FROM away_coverage WHERE run='next'`).Scan(&raw); err != nil || raw != revoked {
		t.Fatal(raw, err)
	}
	if err = s.db.QueryRow(`SELECT result FROM away_files WHERE path=?`, batch[0].Path).Scan(&raw); err != nil || raw != "" {
		t.Fatal(raw, err)
	}
}

func TestAwayCanceledBeforeReadAndPartial(t *testing.T) {
	s, scope, docs := folderFixture(t)
	if err := os.WriteFile(filepath.Join(docs, "long.md"), []byte("Due 2032-10-02. "+strings.Repeat("read me ", 20000)), 0600); err != nil {
		t.Fatal(err)
	}
	sel := Selection{Key: "documents", Proof: scope.proof("me", "documents"), Contents: true}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.reviewFolder(ctx, "me", session{ID: "id"}, sel); err == nil {
		t.Fatal("accepted canceled work")
	}
	if err := s.reviewFolder(t.Context(), "me", session{ID: "id"}, sel); err != nil {
		t.Fatal(err)
	}
	var raw string
	var got filesearch.Observation
	if err := s.db.QueryRow(`SELECT result FROM away_files WHERE run='id'`).Scan(&raw); err != nil || json.Unmarshal([]byte(raw), &got) != nil || got.Status != "partial" {
		t.Fatal(raw, err)
	}
	if ok, err := s.inventory(t.Context(), "me", session{ID: "retry"}, sel); err != nil || !ok {
		t.Fatal(ok, err)
	}
	v, err := s.Do(t.Context(), "me", Request{Action: "records", Revision: s.revision})
	if err != nil || len(v.Folders[0].Findings) != 1 || len(v.Folders[0].Findings[0].Dates) != 1 || v.Folders[0].Findings[0].Checked != got.Checked {
		t.Fatal(v, err)
	}
	q := FileRequest{Key: sel.Key, Workspace: scope.Workspace, Ref: v.Folders[0].Findings[0].Ref, Source: "date:0"}
	if d := inspectFile(t, s, q)[0]; d.Status != "partial" || d.Checked != got.Checked || d.Understanding.Sources[q.Source].Number != 1 {
		t.Fatal(d)
	}
}
