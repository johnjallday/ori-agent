package awayreview

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func deliveryFixture(t *testing.T) (*Service, *Scope, ChatRequest) {
	t.Helper()
	s, scope, _ := questionFixture(t)
	r := proposeScan(t, s, managerChat(t, s, scope))
	// Use the synchronous test runner in place of the desktop sensor loop.
	run := runQuestion(t, s, "chat", taxQuestion(), true)
	s.chats[0].run = run.ID
	r.Action = "preview"
	r.Citations = []FileRef{*matchRequest(t, s, run, "paper.txt").Citation}
	return s, scope, r
}

func decision(r ChatRequest, action, approval string) ChatRequest {
	return ChatRequest{Conversation: r.Conversation, Message: r.Message, Action: action, Approval: approval}
}

func TestChatScanShareOnlyOneSelectedFindingLocally(t *testing.T) {
	s, _, r := deliveryFixture(t)
	s.host.ScanProcessor = func(Requester) Processor { t.Fatal("local delivery looked up a provider"); return Processor{} }
	inbox := decision(r, "inbox", "")
	rejectChat(t, s, inbox)
	dup := r
	dup.Citations = []FileRef{r.Citations[0], r.Citations[0]}
	rejectChat(t, s, dup)
	preview := chatDo(t, s, r)
	if preview.Approval == "" || preview.Shared || len(preview.Delivery.Findings) != 1 || preview.Delivery.Findings[0].File != "paper.txt" || len(preview.Delivery.Findings[0].Quotes) == 0 {
		t.Fatal(preview)
	}
	chatDo(t, s, decision(r, "private", preview.Approval))
	rejectChat(t, s, decision(r, "share", preview.Approval))
	rejectChat(t, s, inbox)
	stale := chatDo(t, s, r)
	fresh := chatDo(t, s, r)
	rejectChat(t, s, decision(r, "share", stale.Approval))
	share := decision(r, "share", fresh.Approval)
	if !chatDo(t, s, share).Shared {
		t.Fatal("not delivered")
	}
	rejectChat(t, s, share)
	rejectChat(t, s, r)
	got := chatDo(t, s, inbox)
	if digest(got.Delivery) != digest(fresh.Delivery) {
		t.Fatal("attachment differs from approved evidence")
	}
	inbox.Conversation = "other"
	rejectChat(t, s, inbox)
	cards, _ := json.Marshal(chatDo(t, s, ChatRequest{Action: "list", Conversation: r.Conversation}))
	if strings.Contains(string(cards), "paper") || strings.Contains(string(cards), "Deductible") {
		t.Fatal(string(cards))
	}
	var count int
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM away_sharing)+(SELECT count(*) FROM messages WHERE content<>?)`, ScanOffer).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestChatScanRevalidatesOnDisclosureAndRedisplay(t *testing.T) {
	for name, revoke := range map[string]func(*testing.T, *Service, *Scope){
		"disabled": func(_ *testing.T, s *Service, _ *Scope) { s.host.ScanManager = func(Requester) bool { return false } },
		"seat":     func(_ *testing.T, _ *Service, scope *Scope) { scope.Instance = "replacement" },
		"exclude":  func(_ *testing.T, _ *Service, scope *Scope) { scope.Root.Exclude = []string{"paper.txt"} },
		"forget": func(t *testing.T, s *Service, _ *Scope) {
			scanDo(t, s, Request{Action: "forget", Revision: s.revision})
		},
		"conversation": func(t *testing.T, s *Service, _ *Scope) {
			if _, err := s.db.Exec(`DELETE FROM messages`); err != nil {
				t.Fatal(err)
			}
		},
		"file": func(t *testing.T, _ *Service, scope *Scope) {
			path := filepath.Join(scope.Root.Path, "paper.txt")
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("Invoice for tax year 2025. AC-413."), 0600); err != nil {
				t.Fatal(err)
			}
		},
	} {
		for _, phase := range []string{"confirm", "redisplay"} {
			t.Run(name+"/"+phase, func(t *testing.T) {
				s, scope, r := deliveryFixture(t)
				share := decision(r, "share", chatDo(t, s, r).Approval)
				if phase == "redisplay" {
					chatDo(t, s, share)
				}
				revoke(t, s, scope)
				rejectChat(t, s, share)
				rejectChat(t, s, decision(r, "inbox", ""))
			})
		}
	}
}

func TestChatScanRecipientChecksOnlyCurrentDeliveredFindingsAcrossRescan(t *testing.T) {
	s, scope, r := deliveryFixture(t)
	actor := s.chats[0].Requester
	const command = "Check shared findings."
	if !DirectScan(command) {
		t.Fatal("not a local turn")
	}
	check := func() string { return s.ScanTool(t.Context(), "me", actor, command).LocalReply(t.Context()) }
	before := check()
	preview := chatDo(t, s, r)
	if check() != before {
		t.Fatal("preview disclosed a finding")
	}
	chatDo(t, s, decision(r, "share", preview.Approval))
	receipt := check()
	if !strings.Contains(receipt, "Findings: 1 · Cited passages: 2") || strings.Contains(receipt, "paper") || strings.Contains(receipt, "Deductible") {
		t.Fatal(receipt)
	}
	runQuestion(t, s, "next", &Criteria{Keywords: []string{"missing"}}, true)
	if got := chatDo(t, s, decision(r, "inbox", "")); digest(got.Delivery) != digest(preview.Delivery) || check() != receipt {
		t.Fatal("unchanged evidence lost or substituted")
	}
	scope.Root.Exclude = []string{"paper.txt"}
	if check() != before {
		t.Fatal("excluded evidence in recipient inbox")
	}
}

func TestChatScanReplacementWhileResolvingProviderBlocksSend(t *testing.T) {
	s, scope, r := deliveryFixture(t)
	chatDo(t, s, decision(r, "share", chatDo(t, s, r).Approval))
	replace := false
	s.host.ScanProcessor = func(Requester) Processor {
		if replace {
			path := filepath.Join(scope.Root.Path, "paper.txt")
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		return recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
			t.Fatal("stale disclosure")
			return nil, nil
		})
	}
	p := chatDo(t, s, decision(r, "provider-preview", ""))
	replace = true
	rejectChat(t, s, decision(r, "send", p.Approval))
}

func TestChatScanForgetDuringProviderRequestHidesResult(t *testing.T) {
	s, _, r := deliveryFixture(t)
	chatDo(t, s, decision(r, "share", chatDo(t, s, r).Approval))
	s.host.ScanProcessor = func(Requester) Processor {
		return recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
			scanDo(t, s, Request{Action: "forget", Revision: s.revision})
			return &llm.ChatResponse{Content: "private", FinishReason: "end_turn"}, nil
		})
	}
	p := chatDo(t, s, decision(r, "provider-preview", ""))
	rejectChat(t, s, decision(r, "send", p.Approval))
	rejectChat(t, s, decision(r, "inbox", ""))
}

func TestChatScanProviderNeedsSeparateExactDecision(t *testing.T) {
	s, _, r := deliveryFixture(t)
	var calls atomic.Int32
	var expected *DeliveryView
	pin := "one"
	s.host.ScanProcessor = func(actor Requester) Processor {
		if actor != s.chats[0].Requester {
			t.Fatal("wrong recipient")
		}
		p := recordingProcessor(func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			calls.Add(1)
			if !req.Isolated || !req.SingleAttempt || llm.CheckIsolatedRequest(req) != nil || req.ProviderConfiguration != pin || len(req.Messages) != 1 || req.Messages[0].Content != expected.Data || req.SystemPrompt != expected.Prompt || req.Model != expected.Model || req.MaxTokens != 512 {
				t.Error("wrong disclosure")
			}
			return &llm.ChatResponse{Content: "One invoice", FinishReason: "end_turn"}, nil
		})
		p.Pin = pin
		return p
	}
	local := chatDo(t, s, r)
	rejectChat(t, s, decision(r, "send", local.Approval))
	chatDo(t, s, decision(r, "share", local.Approval))
	rejectChat(t, s, decision(r, "send", local.Approval))
	preview := decision(r, "provider-preview", "")
	p := chatDo(t, s, preview)
	chatDo(t, s, decision(r, "local", p.Approval))
	rejectChat(t, s, decision(r, "send", p.Approval))
	p = chatDo(t, s, preview)
	pin = "replacement"
	rejectChat(t, s, decision(r, "send", p.Approval))
	p = chatDo(t, s, preview)
	expected = p.Delivery
	if calls.Load() != 0 || !strings.Contains(expected.Data, "Deductible") || strings.Contains(expected.Data, "2025-tax-invoice") || strings.Contains(expected.Data, "contracts expiring") {
		t.Fatal(expected)
	}
	send := decision(r, "send", p.Approval)
	if got := chatDo(t, s, send); got.Delivery.Answer != "One invoice" || !got.Delivery.Sent {
		t.Fatal(got)
	}
	rejectChat(t, s, send)
	rejectChat(t, s, preview)
	if got := chatDo(t, s, decision(r, "inbox", "")); got.Delivery.Answer != "" || calls.Load() != 1 {
		t.Fatal(got)
	}
}
