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

func TestAnalysisNeverReplaysOrDisplaysUnapprovedResults(t *testing.T) {
	for _, scenario := range []string{"success", "failed", "canceled", "replaced", "revoked", "changed-provider", "bad-response", "withdrawn"} {
		t.Run(scenario, func(t *testing.T) {
			s, scope, q := reviewFixture(t, map[string]string{"Receipt.txt": "Private text"})
			file := fileNamed(t, s, q, "Receipt.txt")
			calls := 0
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			p := recordingProcessor(func(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
				calls++
				if !req.Isolated || !req.SingleAttempt || req.ProviderConfiguration != "fixed-pin" || req.Model != "fixed" || req.MaxTokens != OutputTokens || len(req.Messages) != 1 || strings.Contains(req.Messages[0].Content, "Receipt") || !strings.Contains(req.Messages[0].Content, `"type":".txt"`) {
					t.Fatal("bad request")
				}
				var cents int
				if err := s.db.QueryRow(`SELECT sum(cents) FROM away_ai`).Scan(&cents); err != nil || cents != 21 {
					t.Fatal("not reserved", err)
				}
				switch scenario {
				case "failed":
					return nil, errors.New("unknown outcome")
				case "canceled":
					cancel()
				case "replaced":
					if err := os.WriteFile(filepath.Join(scope.Root.Path, "Receipt.txt"), []byte("replacement"), 0600); err != nil {
						t.Fatal(err)
					}
				case "revoked":
					scope.Instance = "other"
				case "bad-response":
					return &llm.ChatResponse{Content: "Move to Documents", FinishReason: "stop"}, nil
				}
				return &llm.ChatResponse{Content: "Travel", FinishReason: "end_turn"}, nil
			})
			s.host.Analyzer = func() Processor { return p }
			run, err := s.load(t.Context(), "me")
			if err != nil {
				t.Fatal(err)
			}
			if err := s.reviewFiles(ctx, "me", run); err != nil || calls != 0 {
				t.Fatal("AI off", err, calls)
			}
			run.Selected[0].Share = "metadata"
			_, run.AI = s.processor()
			run.AI.Limit = 100 // enough money for duplicates if the stamp is not enforced
			if err := s.save(ctx, "me", run); err != nil {
				t.Fatal(err)
			}
			if err := s.analyze(ctx, "me", run); err != nil && !errors.Is(err, context.Canceled) {
				t.Fatal(err)
			}
			next := New(s.db, s.resolve, s.host)
			defer next.Close()
			if err := next.analyze(t.Context(), "me", run); err != nil || calls != 1 {
				t.Fatal(err, calls)
			}
			if scenario == "replaced" || scenario == "revoked" {
				refused(t, next, "me", file)
				return
			}
			if scenario == "changed-provider" {
				p.Pin = "new"
			}
			if scenario == "withdrawn" {
				if _, err := next.Do(t.Context(), "me", Request{Action: "disable-ai", Revision: next.revision}); err != nil {
					t.Fatal(err)
				}
			}
			d := inspectFile(t, next, file)[0]
			if d.Category == "" || (d.Advice.AI != nil) != (scenario == "success") || calls != 1 {
				t.Fatal(d.Advice, calls)
			}
			if scenario == "success" {
				if !strings.Contains(d.Advice.AI.Source, ".txt") || !inspectFile(t, next, q)[0].Analyzed {
					t.Fatal(d.Advice)
				}
				change(t, next, file, FileEdit{Action: "forget"})
				var category string
				var cents int
				if err := s.db.QueryRow(`SELECT category,cents FROM away_ai`).Scan(&category, &cents); err != nil || category != "" || cents != 21 {
					t.Fatal(err, category, cents)
				}
			}
		})
	}
}
