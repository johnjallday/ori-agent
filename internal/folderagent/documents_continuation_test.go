package folderagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestDocumentsProgressiveListingAndReviewAreSeparate(t *testing.T) {
	names := make([]string, 1200)
	for i := range names {
		names[i] = fmt.Sprintf("D%04d", i)
	}
	var calls []documentsNamesInput
	l, a, v := documentsFixtureWith(t, func(s *Service, _ *EverydayLook) {
		s.deps.AskDocumentsNames = func(_ context.Context, _, _, _, payload string) (*llm.ChatResponse, error) {
			var in documentsNamesInput
			if err := json.Unmarshal([]byte(payload), &in); err != nil {
				t.Fatal(err)
			}
			calls = append(calls, in)
			if len(calls) == 2 {
				return nil, errors.New("interruption")
			}
			first := in.Folders[0]
			groups := []map[string]any{{"name": "First", "folders": []int{1, 2}, "reason": first + " is a reference."}}
			if len(calls) > 1 {
				groups[0]["name"] = "Renamed"
				groups[0]["folders"] = []int{2, 1}
				groups = append(groups, map[string]any{"name": "Together", "folders": []int{1, 9}, "reason": first + " might go here too."})
			}
			reply, _ := json.Marshal(map[string]any{"observation": first + " is a folder.", "question": "Do you use this?", "next": []int{1}, "groups": groups})
			return &llm.ChatResponse{FinishReason: "stop", Content: string(reply)}, nil
		}
	}, names...)
	choose := func(action string) {
		t.Helper()
		q := DocumentsChoice{Revision: v.Revision, Action: action}
		var err error
		v, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
		if err != nil {
			t.Fatal(action, err)
		}
		if _, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q); err == nil {
			t.Fatal("replay", action)
		}
	}
	if !v.More || v.NamesListed != 500 || v.NamesChecked != 96 || len(calls) != 1 {
		t.Fatal(v.More, v.NamesListed, v.NamesChecked, len(calls))
	}
	first := v.Folders
	choose("dismiss")
	choose("list_more")
	if len(calls) != 1 || v.NamesListed != 1000 || len(v.Reused) != 8 || v.Pending != 0 {
		t.Fatal(len(calls), v.NamesListed, v.Reused, v.Pending)
	}
	choose("review_names")
	if v.NamesChecked != 96 || !v.CanAsk || !strings.Contains(v.Basis, "interrupted") {
		t.Fatal(v.NamesChecked, v.Basis)
	}
	reused := v.Reused
	choose("review_names")
	if len(calls) != 3 || len(calls[2].Folders) != 96 || !slices.Equal(calls[2].Folders[:8], reused) || !slices.Equal(calls[2].Folders, calls[1].Folders) || slices.Contains(first, calls[2].Folders[8]) {
		t.Fatal(calls)
	}
	if v.NamesChecked != 184 || len(v.Suggestions) != 2 || v.Pending != 1 || v.Suggestions[0].Group.Action != "dismiss" || v.Suggestion.Name != "Together" {
		t.Fatal(v.NamesChecked, v.Suggestions)
	}
	choose("list_more")
	if v.Partial || v.More || !slices.Equal(names, v.Folders) || len(calls) != 3 {
		t.Fatal(v.Partial, v.More, len(v.Folders), len(calls))
	}
	if _, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Revision: v.Revision, Action: "list_more"}); err == nil {
		t.Fatal("unbounded continuation")
	}
}

func TestDocumentsContinuationRechecksPrefixAndRetainsOriginals(t *testing.T) {
	names := make([]string, 510)
	for i := range names {
		names[i] = fmt.Sprintf("D%04d", i)
	}
	l, a, v := documentsFixture(t, names...)
	original := v.Folders[0]
	path := filepath.Join(a.Root, original)
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	step := func() {
		t.Helper()
		var err error
		v, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Revision: v.Revision, Action: "list_more"})
		if err != nil {
			t.Fatal(err)
		}
	}
	step()
	if !v.Interrupted || !v.More || v.NamesListed != 500 {
		t.Fatal(v.Interrupted, v.More, v.NamesListed)
	}
	step()
	step()
	got, err := l.svc.CollectionReview(a.Owner, a.WorkspaceID, "")
	if err != nil || got.More || !got.Partial || got.NamesListed != 511 || !slices.Equal(got.Unavailable, []string{original}) {
		t.Fatal(err, got.More, got.Partial, got.NamesListed, got.Unavailable)
	}
}

func TestDocumentsNamesBudgetIsUTF8Bytes(t *testing.T) {
	l, _, _ := documentsFixture(t, "One")
	r, err := l.svc.deps.Store.Read("studio")
	if err != nil {
		t.Fatal(err)
	}
	for i := range 100 {
		r.DocumentsLook.Files = append(r.DocumentsLook.Files, ObservedName{Name: fmt.Sprintf("%03d%s", i, strings.Repeat("文", 60))})
	}
	in := r.namesInput()
	if !in.Partial || len(in.Files) < 50 || len(in.Files) >= 95 || len(strings.Join(in.Files, ""))+3 > 12<<10 {
		t.Fatal(len(in.Files), in.Partial)
	}
}
