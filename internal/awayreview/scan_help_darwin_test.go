package awayreview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func previewRequest(t *testing.T, s *Service, run session) Request {
	t.Helper()
	r := matchRequest(t, s, run, "paper.txt")
	r.Action, r.Revision = "scan-preview", s.revision
	return r
}

func TestQuestionHelpPreviewIsExactIsolatedAndSingleUse(t *testing.T) {
	s, _, _ := questionFixture(t)
	var calls atomic.Int32
	var preview *HelpPreview
	s.host.Analyzer = func() Processor {
		return recordingProcessor(func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			calls.Add(1)
			if !req.Isolated || !req.SingleAttempt || llm.CheckIsolatedRequest(req) != nil || req.Model != preview.Model || req.ProviderConfiguration != "fixed-pin" || req.SystemPrompt != preview.Prompt || req.MaxTokens != OutputTokens || len(req.Messages) != 1 || req.Messages[0].Role != llm.RoleUser || req.Messages[0].Content != preview.Data {
				t.Error("unexpected disclosure")
			}
			return &llm.ChatResponse{Content: "deduction record", FinishReason: "end_turn"}, nil
		})
	}
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	r := previewRequest(t, s, run)
	preview = scanDo(t, s, r).Help.Preview
	if preview == nil || preview.Token == "" || preview.Provider != "test" || preview.Model != "fixed" || preview.MaxCents != 21 || preview.Data != `{"criteria":{"types":["invoice"],"identifiers":null,"keywords":["tax"],"dates":["2025"],"date_mode":"tax"},"match_basis":"text"}` {
		t.Fatal(preview)
	}
	decision := r
	decision.Action, decision.Approval = "scan-decline", preview.Token
	if v := scanDo(t, s, decision); v.Help.Status != "declined" || len(v.Matches.Items) != 1 {
		t.Fatal(v)
	}
	decision.Action = "scan-send"
	rejectScan(t, s, decision)
	_, categoryOffer := s.processor()
	decision.Approval = categoryOffer.Proof
	rejectScan(t, s, decision)
	if calls.Load() != 0 {
		t.Fatal("sent on decline or with category consent")
	}
	preview = scanDo(t, s, r).Help.Preview
	decision.Approval = preview.Token
	var wg sync.WaitGroup
	var shown atomic.Int32
	for range 5 {
		wg.Go(func() {
			v, err := s.Do(t.Context(), "me", decision)
			if err == nil && v.Help.Suggestion == "deduction record" && v.Help.Preview == nil {
				shown.Add(1)
			} else if !errors.Is(err, ErrChanged) {
				t.Errorf("unexpected result: %+v %v", v, err)
			}
		})
	}
	wg.Wait()
	if calls.Load() != 1 || shown.Load() != 1 {
		t.Fatal(calls.Load(), shown.Load())
	}
	rejectScan(t, s, decision)
	if v := scanDo(t, s, Request{Action: "scan-report", Review: run.ID}); v.Help != nil {
		t.Fatal("AI entered report")
	}
}

func TestQuestionHelpRechecksInputsBeforeDisclosure(t *testing.T) {
	for _, name := range []string{"pin", "model", "manager", "file", "other-match", "criteria", "expired", "restart", "new-preview"} {
		t.Run(name, func(t *testing.T) {
			s, scope, dir := questionFixture(t)
			p := recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
				t.Fatal("stale disclosure")
				return nil, nil
			})
			s.host.Analyzer = func() Processor { return p }
			run := runQuestion(t, s, "tax", taxQuestion(), true)
			preview := previewRequest(t, s, run)
			r := preview
			r.Action, r.Approval = "scan-send", scanDo(t, s, preview).Help.Preview.Token
			switch name {
			case "pin":
				p.Pin = "new"
			case "model":
				p.Model = "new"
			case "manager":
				scope.Instance = "new"
			case "file":
				if err := os.WriteFile(filepath.Join(dir, "paper.txt"), []byte("replacement"), 0600); err != nil {
					t.Fatal(err)
				}
			case "other-match":
				r.Citation = matchRequest(t, s, run, "2025-tax-invoice.txt").Citation
			case "criteria":
				if _, err := s.db.Exec(`UPDATE away_history SET criteria=json_set(criteria,'$.keywords[0]','changed')`); err != nil {
					t.Fatal(err)
				}
			case "expired":
				s.approval.expires = time.Now().Add(-time.Second)
			case "restart":
				s = New(s.db, s.resolve, s.host)
				defer s.Close()
				r.Revision = s.revision
			case "new-preview":
				scanDo(t, s, preview)
			}
			rejectScan(t, s, r)
		})
	}
}

func TestQuestionHelpDoesNotBlockForgetOrDisplayAfterIt(t *testing.T) {
	s, _, _ := questionFixture(t)
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	r := previewRequest(t, s, run)
	s.host.Analyzer = func() Processor {
		return recordingProcessor(func(ctx context.Context, _ llm.ChatRequest) (*llm.ChatResponse, error) {
			// A second request while the network is still in flight.
			if _, err := s.Do(ctx, "me", Request{Action: "forget", Revision: r.Revision}); err != nil {
				t.Fatal(err)
			}
			return &llm.ChatResponse{Content: "Research", FinishReason: "end_turn"}, nil
		})
	}
	r.Approval = scanDo(t, s, r).Help.Preview.Token
	r.Action = "scan-send"
	v, err := s.Do(t.Context(), "me", r)
	if !errors.Is(err, ErrChanged) || v.Matches != nil || v.Help != nil {
		t.Fatal(v, err)
	}
}

func TestQuestionHelpUnavailableOrFailedKeepsLocalResults(t *testing.T) {
	s, _, _ := questionFixture(t)
	run := runQuestion(t, s, "tax", taxQuestion(), true)
	r := previewRequest(t, s, run)
	if v := scanDo(t, s, r); v.Help.Status != "unavailable" || len(v.Matches.Items) != 1 {
		t.Fatal(v)
	}
	for _, content := range []string{"", "<a>link</a>", strings.Repeat("x", 65)} {
		s.host.Analyzer = func() Processor {
			return recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
				if content == "" {
					return nil, errors.New("private provider error")
				}
				return &llm.ChatResponse{Content: content, FinishReason: "end_turn"}, nil
			})
		}
		send := r
		send.Action, send.Approval = "scan-send", scanDo(t, s, r).Help.Preview.Token
		v := scanDo(t, s, send)
		if v.Help.Status != "failed" || v.Help.Suggestion != "" || len(v.Matches.Items[0].Quotes) == 0 {
			t.Fatal(v)
		}
		rejectScan(t, s, send)
	}
}
