package awayreview

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/llm"
)

func recordingProcessor(chat func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error)) Processor {
	return Processor{Provider: "test", Model: "fixed", Pin: "fixed-pin", MaxCents: 21, Chat: chat}
}

func TestAIConsentFailsClosed(t *testing.T) {
	s, scope := fixture(t)
	p := recordingProcessor(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		t.Error("unexpected request")
		return nil, nil
	})
	s.host.Analyzer = func() Processor { return p }
	_, offer := s.processor()
	for _, tt := range []struct {
		share, proof string
		limit        int
	}{
		{"", offer.Proof, 21}, {"all", offer.Proof, 21}, {"metadata", "", 21}, {"metadata", offer.Proof, 20}, {"name", offer.Proof, -1}, {"excerpt", offer.Proof, 21}, {"name", "missing", 0},
	} {
		q := Request{Action: "activate", Revision: s.revision, Selected: []Selection{{Key: "documents", Proof: scope.proof("me", "documents"), Share: tt.share}}, AI: &AIConsent{Proof: tt.proof, Limit: tt.limit}}
		if tt.proof == "missing" {
			q.AI = nil
		}
		if _, err := s.Do(t.Context(), "me", q); !errors.Is(err, ErrChanged) {
			t.Fatal(tt, err)
		}
	}
	p.MaxCents = 0
	if _, v := s.processor(); v != nil {
		t.Fatal("offered unpriced provider")
	}
}

func TestAIProjectionNeverCombinesPermissions(t *testing.T) {
	passage := fileparser.Passage{Number: 1, Text: strings.Repeat("é", 120) + "NEVER"}
	r := record{file: filesearch.AwayFile{Path: "private/Receipt.txt"}, finding: Finding{Contents: true, Corrections: map[string]string{"category": "secret"}}}
	r.finding.Understanding = &filesearch.Understanding{Sources: map[string]fileparser.Passage{"summary": passage}}
	for share, want := range map[string]string{"": "", "name": `{"filename":"Receipt.txt"}`, "metadata": `{"modified_utc":"1970-01-01","type":".txt"}`, "excerpt": `{"opening_excerpt":"` + strings.Repeat("é", 120) + `"}`} {
		got, _ := aiEvidence(Selection{Share: share, Contents: true}, r)
		if got != want {
			t.Fatal(share, got)
		}
	}
	passage.Text = "short file"
	r.finding.Understanding.Sources["summary"] = passage
	if data, _ := aiEvidence(Selection{Share: "excerpt", Contents: true}, r); data != "" {
		t.Fatal(data)
	}
}

func TestAIWithdrawalCannotBeOverwrittenByStaleWorker(t *testing.T) {
	s, _ := fixture(t)
	run := session{ID: "first", State: "waiting", AI: &AIView{AIConsent: AIConsent{Proof: "p", Limit: 21}, Maximum: 21}}
	if err := s.transition(t.Context(), "me", &run); err != nil {
		t.Fatal(err)
	}
	// Another owner can have a live session in the same store. Withdrawing
	// consent must change only the requesting owner's snapshot.
	if err := s.save(t.Context(), "another-owner", session{ID: "second", State: "waiting", AI: run.AI}); err != nil {
		t.Fatal(err)
	}
	other := New(s.db, s.resolve, s.host)
	defer other.Close()
	if _, err := other.Do(t.Context(), "me", Request{Action: "disable-ai", Revision: other.revision}); err != nil {
		t.Fatal(err)
	}
	run.State = "complete"
	if err := s.transition(t.Context(), "me", &run); !errors.Is(err, ErrChanged) {
		t.Fatal("stale completion", err)
	}
	if current, err := s.load(t.Context(), "me"); err != nil || current.AI != nil {
		t.Fatal("consent restored", err)
	}
	if current, err := s.load(t.Context(), "another-owner"); err != nil || current.ID != "second" || current.AI == nil || *current.AI != *run.AI {
		t.Fatal("another owner's consent changed", err)
	}
}

func TestAIAtomicSessionLimitAndUncertainRestart(t *testing.T) {
	s, _ := fixture(t)
	run := session{ID: "run", AI: &AIView{AIConsent: AIConsent{Proof: "proof", Limit: 41}, Maximum: 21}}
	if err := s.save(t.Context(), "me", run); err != nil {
		t.Fatal(err)
	}
	var admitted atomic.Int32
	var wg sync.WaitGroup
	for i := range 24 {
		wg.Go(func() {
			ok, err := s.reserve(t.Context(), "me", run, FileRef{Stamp: fmt.Sprint(i), Row: int64(i + 1)})
			if err != nil {
				t.Error(err)
			}
			if ok {
				admitted.Add(1)
			}
		})
	}
	wg.Wait()
	if admitted.Load() != 1 {
		t.Fatal(admitted.Load())
	}
	next := New(s.db, s.resolve, s.host)
	defer next.Close()
	if ok, err := next.reserve(t.Context(), "me", run, FileRef{Stamp: "other folder"}); ok || err != nil {
		t.Fatal(ok, err)
	}
	v, err := next.aiView(t.Context(), "me", run)
	if err != nil || v.Reserved != 21 {
		t.Fatal(v, err)
	}
	data, _ := json.Marshal(v)
	if strings.Contains(string(data), "other folder") {
		t.Fatal("leaked ledger")
	}
}
