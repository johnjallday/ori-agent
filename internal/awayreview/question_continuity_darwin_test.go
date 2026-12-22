package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestQuestionInterruptionAfterFirstCheckpoint(t *testing.T) {
	for _, stop := range []bool{false, true} {
		name := "restart"
		if stop {
			name = "stop"
		}
		t.Run(name, func(t *testing.T) {
			s, _, dir := folderFixture(t)
			ctx := t.Context()
			for _, path := range []string{"one.txt", "two.txt", "three.txt"} {
				if err := os.WriteFile(filepath.Join(dir, path), []byte("Invoice for tax year 2025"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			sel := s.offer(ctx, "me", "documents").Selection
			sel.Contents = true
			run := session{ID: scanPrefix + name, State: "waiting", Selected: []Selection{sel}, Criteria: taxQuestion()}
			if err := s.transition(ctx, "me", &run); err != nil {
				t.Fatal(err)
			}
			resolve := s.resolve
			work, pause := context.WithCancel(ctx)
			defer pause()
			s.resolve = func(c context.Context, owner, key string) (Scope, error) {
				var n int
				if err := s.db.QueryRow(`SELECT count(*) FROM away_scan_hits`).Scan(&n); err != nil {
					t.Fatal(err)
				}
				if n == 1 {
					pause()
				}
				return resolve(c, owner, key)
			}
			if err := s.reviewFiles(work, "me", run); !errors.Is(err, context.Canceled) {
				t.Fatal(err)
			}
			s.resolve = resolve
			remaining, err := s.pending(ctx, "me", run.ID, sel.Proof)
			if err != nil || len(remaining) != 2 {
				t.Fatal(remaining, err)
			}
			other := New(s.db, resolve, s.host)
			defer other.Close()
			want := 3
			if stop {
				want = 1
				scanDo(t, other, Request{Action: "scan-stop", Revision: other.revision, Review: run.ID})
				if err := s.reviewFiles(ctx, "me", run); !errors.Is(err, ErrChanged) {
					t.Fatal("stale worker resumed", err)
				}
				if err := s.checkpoint(ctx, "me", run, sel, remaining[0].Path, finished, `{"status":"readable"}`, &scanEvidence{}); !errors.Is(err, ErrChanged) {
					t.Fatal("late write accepted", err)
				}
			} else {
				loaded, err := other.load(ctx, "me")
				if err != nil {
					t.Fatal(err)
				}
				if err := other.reviewFiles(ctx, "me", loaded); err != nil {
					t.Fatal(err)
				}
				loaded.State = "complete"
				if err := other.transition(ctx, "me", &loaded); err != nil {
					t.Fatal(err)
				}
			}
			v := scanDo(t, other, Request{Action: "scan-report", Review: run.ID})
			if len(v.Matches.Items) != want || v.Folders[0].Progress.Remaining != 3-want || v.References.Incomplete != stop {
				t.Fatal(v.Matches, v.Folders)
			}
		})
	}
}

func TestQuestionEarlierCitationSurvivesFailedRetryButNotReplacement(t *testing.T) {
	s, _, dir := questionFixture(t)
	original := runQuestion(t, s, "tax", taxQuestion(), true)
	runQuestion(t, s, "id", &Criteria{Identifiers: []string{"AC-413"}}, true)
	// A parser timeout mutates the ordinary result, not the file version.
	if _, err := s.db.Exec(`UPDATE away_files SET priority=?,result='{"status":"unreadable"}' WHERE path='paper.txt'`, retryNextTime); err != nil {
		t.Fatal(err)
	}
	inspect := matchRequest(t, s, original, "paper.txt")
	item := scanDo(t, s, inspect).Matches.Items[0]
	if item.Status != "readable" || len(item.Quotes) != 2 {
		t.Fatal(item)
	}
	if err := os.WriteFile(filepath.Join(dir, "paper.txt"), []byte("something different"), 0600); err != nil {
		t.Fatal(err)
	}
	runQuestion(t, s, "again", taxQuestion(), true)
	rejectScan(t, s, inspect)
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM away_scan_hits WHERE path='paper.txt'`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestQuestionProviderReplacedDuringValidation(t *testing.T) {
	s, _, _ := questionFixture(t)
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	p := recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		t.Fatal("used stale client")
		return nil, nil
	})
	s.host.Analyzer = func() Processor { return p }
	r := previewRequest(t, s, run)
	r.Approval = scanDo(t, s, r).Help.Preview.Token
	r.Action = "scan-send"
	resolve := s.resolve
	s.resolve = func(ctx context.Context, owner, key string) (Scope, error) {
		p.Pin = "replacement"
		return resolve(ctx, owner, key)
	}
	rejectScan(t, s, r)
}

func TestQuestionPageRechecksEarlierHitsAndDistinguishesPathsOnInspection(t *testing.T) {
	s, _, dir := folderFixture(t)
	for _, client := range []string{"ClientA", "ClientB"} {
		if err := os.Mkdir(filepath.Join(dir, client), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, client, "invoice.txt"), []byte("private"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := runQuestion(t, s, "names", &Criteria{Types: []string{"invoice"}}, false)
	r := Request{Action: "scan-report", Review: run.ID}
	v := scanDo(t, s, r)
	var paths []string
	for _, item := range v.Matches.Items {
		if item.Path != "" {
			t.Fatal("path in summary")
		}
		inspection := scanDo(t, s, Request{Action: "scan-inspect", Review: run.ID, Citation: &item.Ref})
		paths = append(paths, inspection.Matches.Items[0].Path)
	}
	if len(paths) != 2 || paths[0] == paths[1] || !strings.HasPrefix(paths[0], "Client") {
		t.Fatal(paths)
	}
	count := 0
	resolve := s.resolve
	s.resolve = func(ctx context.Context, owner, key string) (Scope, error) {
		count++
		if count == 2 {
			if err := os.Remove(filepath.Join(dir, paths[0])); err != nil {
				t.Fatal(err)
			}
		}
		return resolve(ctx, owner, key)
	}
	if result, err := s.scanMatches(t.Context(), "me", r); !errors.Is(err, ErrChanged) || result != nil {
		t.Fatal(result, err)
	}
}
