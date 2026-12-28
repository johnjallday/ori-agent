package folderagent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const travelReply = `{"observation":"Flights and Hotels might be easier to find together when planning a trip.","question":"Do you usually search by trip or by booking type?","next":[3,1],"group":{"name":"Travel","folders":[3,1]}}`

func TestDocumentsFirstLookReasonsOverTopLevelNamesOnce(t *testing.T) {
	calls := 0
	l, a, v := documentsFixtureWith(t, func(s *Service, a *EverydayLook) {
		for _, name := range []string{"Diary.txt", "Flights/Hidden itinerary.txt", ".env"} {
			if err := os.WriteFile(filepath.Join(a.Root, name), []byte("never send this"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		s.deps.AskDocumentsNames = func(ctx context.Context, id, lead, prompt, payload string) (*llm.ChatResponse, error) {
			calls++
			if _, ok := ctx.Deadline(); !ok || lead != a.Agent || id != a.WorkspaceID || prompt != documentsNamesPrompt {
				t.Error("wrong call scope")
			}
			var in documentsNamesInput
			if json.Unmarshal([]byte(payload), &in) != nil || !slices.Equal(in.Folders, []string{"Flights", "Guitar", "Hotels"}) || !slices.Equal(in.Files, []string{"Diary.txt"}) {
				t.Errorf("unexpected listing %s", payload)
			}
			if encoded, _ := json.Marshal(in); string(encoded) != payload {
				t.Error("sent additional metadata")
			}
			return &llm.ChatResponse{FinishReason: "end_turn", Content: travelReply}, nil
		}
	}, "Hotels", "Guitar", "Flights")
	if calls != 1 || v.CanAsk || !strings.HasPrefix(v.Basis, "Model review") || v.GroupName != "Travel" || !slices.Equal(v.Members, []string{"Flights", "Hotels"}) || !slices.Equal(v.Next, []string{"Hotels", "Flights"}) || len(v.Listed) > 0 || v.Question == "" {
		t.Fatalf("%d calls: %+v", calls, v)
	}
	base := t.TempDir()
	l.svc.deps.OrganizationMemory = workspace.NewMemoryStore(preferenceFolder(func(string) (string, error) { return base, nil }))
	p, err := l.svc.InterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent)
	if err != nil || p.Question != v.Question || p.Text != "" {
		t.Fatal("interview lost the question or inferred a preference", err)
	}
	view, err := l.svc.View(t.Context(), a.Owner, a.WorkspaceID)
	if err != nil || view.WhatItIs != v.Observation || ReportLead(view) == "" || strings.Contains(ReportLead(view), v.Observation) || strings.Count(ReportText(view), v.Observation) != 1 {
		t.Fatal("observation should appear once, on the card", err)
	}
	choose := func(q DocumentsChoice) (DocumentsSummary, error) {
		q.Revision = v.Revision
		return l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
	}
	for _, q := range []DocumentsChoice{{Action: "review_names"}, {Action: "keep", Name: "Travel", Folders: []string{"Guitar", "Hotels"}}} {
		if _, err := choose(q); err == nil {
			t.Fatal("accepted", q)
		}
	}
	v, err = choose(DocumentsChoice{Action: "keep", Name: v.GroupName, Folders: v.Members})
	if err != nil || v.Group == nil || v.Group.Name != "Travel" || v.Question != "" {
		t.Fatal(v, err)
	}
	v, err = choose(DocumentsChoice{Action: "undo"})
	if err != nil || v.Group != nil || v.GroupName != "Travel" {
		t.Fatal(v, err)
	}
	v, err = choose(DocumentsChoice{Action: "dismiss"})
	if err != nil || len(v.Members)+len(v.Next) != 0 || v.Question != "" || v.CanAsk || strings.Contains(v.Observation, "Flights") || calls != 1 || l.memory.calls.Load() != 0 || l.pins.calls.Load() != 1 {
		t.Fatal(v, err)
	}
}

func TestDocumentsAdviceRejectsUngroundedOrExecutableSuggestions(t *testing.T) {
	in := documentsNamesInput{Folders: []string{"Flights", "Guitar", "Hotels"}}
	for _, text := range []string{
		travelReply + `{}`,
		strings.Replace(travelReply, `"next":[3,1]`, `"next":[4]`, 1),
		strings.Replace(travelReply, `"folders":[3,1]`, `"folders":[3,3]`, 1),
		strings.Replace(travelReply, `"folders":[3,1]`, `"folders":[2,0]`, 1),
		strings.Replace(travelReply, `"Travel"`, `"../Travel"`, 1),
		strings.Replace(travelReply, `"group":`, `"move":true,"group":`, 1),
		strings.Replace(travelReply, "Flights and Hotels", "Unknown", 1),
		strings.Replace(travelReply, "Do you", "https://example.test Do you", 1),
	} {
		if in.parse(text) != nil {
			t.Error("accepted", text)
		}
	}
	weak := `{"observation":"Flights and Guitar look unrelated.","next":[1],"question":"Do you find bookings by date?","group":null}`
	if a := in.parse(weak); a == nil || len(a.Members) > 0 || len(a.Next) != 1 {
		t.Fatal("a group must be optional")
	}
}

func TestDocumentsFirstLookFallsBackWithoutLeakingProviderOutput(t *testing.T) {
	for _, tc := range []struct {
		name string
		resp *llm.ChatResponse
		err  error
	}{
		{"tools", &llm.ChatResponse{Content: travelReply, FinishReason: "stop", ToolCalls: []llm.ToolCall{{Name: "list"}}}, nil},
		{"cut short", &llm.ChatResponse{Content: travelReply, FinishReason: "length"}, nil},
		{"unavailable", nil, errors.New("private provider failure")},
		{"unsupported", nil, llm.ErrIsolationUnsupported},
		{"invalid", &llm.ChatResponse{Content: "private model output", FinishReason: "stop"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, _, v := documentsFixtureWith(t, func(s *Service, _ *EverydayLook) {
				s.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
					return tc.resp, tc.err
				}
			}, "Flights", "Guitar", "Hotels")
			if !v.CanAsk || !strings.Contains(v.Basis, "Local summary") || strings.Contains(v.Basis+v.Observation, "private") || !strings.Contains(v.Observation, "Flights") || v.Question == "" || len(v.Members) > 0 {
				t.Fatal(v)
			}
		})
	}
}

func TestDocumentsSavedLookRequiresExplicitCurrentReview(t *testing.T) {
	l, a, v := documentsFixture(t, "Flights", "Guitar", "Hotels")
	s := l.svc
	if _, err := s.deps.Store.Update(a.WorkspaceID, func(r *Record) error { r.DocumentsLook.Advice = nil; return nil }); err != nil {
		t.Fatal(err)
	}
	calls := 0
	var q DocumentsChoice
	review := func() (DocumentsSummary, error) { return s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q) }
	s.deps.AskDocumentsNames = func(_ context.Context, _, _, _, payload string) (*llm.ChatResponse, error) {
		calls++
		if strings.Contains(payload, "hidden.txt") {
			t.Error("sent child names")
		}
		if _, err := review(); err == nil {
			t.Error("duplicate review during inference")
		}
		return &llm.ChatResponse{Content: travelReply, FinishReason: "stop"}, nil
	}
	q = DocumentsChoice{Action: "review_names", Revision: v.Revision}
	if _, err := review(); err == nil {
		t.Fatal("accepted old revision")
	}
	v, err := s.DocumentsFirstLook(a.Owner, a.WorkspaceID)
	if err != nil || !v.CanAsk || calls != 0 {
		t.Fatal(v, err)
	}
	if err = os.WriteFile(filepath.Join(a.Root, "Guitar", "hidden.txt"), []byte("not approved"), 0o600); err != nil {
		t.Fatal(err)
	}
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "list", Revision: v.Revision, Folders: []string{"Guitar"}})
	if err != nil || calls != 0 {
		t.Fatal(v, err)
	}
	q.Revision = v.Revision
	v, err = review()
	if err != nil || calls != 1 || v.CanAsk || v.GroupName != "Travel" || len(v.Listed) != 1 {
		t.Fatal(v, err)
	}
	if _, err = review(); err == nil || calls != 1 {
		t.Fatal("review replayed")
	}
}

func TestDocumentsReviewDiscardsReplacedFolder(t *testing.T) {
	l, a, v := documentsFixture(t, "Flights", "Guitar", "Hotels")
	calls := 0
	l.svc.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
		calls++
		path := filepath.Join(a.Root, "Flights")
		if err := os.Rename(path, path+"-old"); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(path, 0o750); err != nil {
			t.Fatal(err)
		}
		return &llm.ChatResponse{FinishReason: "stop", Content: travelReply}, nil
	}
	for range 2 {
		if _, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "review_names", Revision: v.Revision}); err == nil || calls != 1 {
			t.Fatal("saved a stale suggestion or sent a second request")
		}
	}
}

func TestDocumentsReviewDiscardsLateReply(t *testing.T) {
	l, a, v := documentsFixture(t, "Flights", "Guitar", "Hotels")
	l.svc.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
		a.Instance = "new seat"
		return &llm.ChatResponse{FinishReason: "stop", Content: travelReply}, nil
	}
	if _, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "review_names", Revision: v.Revision}); err == nil {
		t.Fatal("saved a late reply")
	}
	a.Instance = "seat"
	if next, err := l.svc.DocumentsFirstLook(a.Owner, a.WorkspaceID); err != nil || next.Revision != v.Revision {
		t.Fatal(next, err)
	}
}

func TestDocumentTagsLocalFirstLookNeverRequestsAdvice(t *testing.T) {
	calls := 0
	_, _, view := startDocumentsFixture(t, func(s *Service, _ *EverydayLook) {
		s.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
			calls++
			return &llm.ChatResponse{FinishReason: "end_turn", Content: travelReply}, nil
		}
	}, (*Service).StartLocalDocumentsLook, "Flights", "Guitar", "Hotels")
	if calls != 0 || len(view.Folders) != 3 || strings.HasPrefix(view.Basis, "Model review") {
		t.Fatalf("local look made %d provider requests, view %+v", calls, view)
	}
}
