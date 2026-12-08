package workspace

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func decodeAnswer(t *testing.T, out *httptest.ResponseRecorder, v any) {
	t.Helper()
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), v) != nil {
		t.Fatalf("response: %d %s", out.Code, out.Body.String())
	}
}

func downloadsFixture(t *testing.T) *linkedOpenFixture {
	t.Helper()
	f := newMoveFixture(t)
	if err := f.store.Update(f.id, func(ws *Workspace) error {
		r, err := ws.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		r.Name = "Downloads"
		return ws.UpdateDirectoryReference(*r)
	}); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSuggestFoldersOnlyAsksAboutTheSelectionAndMovesNothing(t *testing.T) {
	f := downloadsFixture(t)
	rows, _ := f.listAt(t)
	items := []moveItem{{"Song.rpp", rows["Song.rpp"].MoveSelection}, {"Notes.txt", rows["Notes.txt"].MoveSelection}, {"Song.als", rows["Song.als"].MoveSelection}}
	calls := 0
	f.h.folderSuggester = func(_ context.Context, id string, input FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		calls++
		if id != f.id || !slices.Equal(input.Files, []FolderSuggestionFile{{"Song.rpp", ".rpp"}, {"Notes.txt", ".txt"}, {"Song.als", ".als"}}) || !slices.Contains(input.Folders, "Albums") {
			t.Fatalf("unexpected input: %#v", input)
		}
		return FolderSuggestionAnswer{Lead: "Avery", Choices: map[string]string{"Song.rpp": "albums", "Notes.txt": "Notes", "Song.als": "../unsafe", "unselected": "Spurious"}}, nil
	}
	out, _ := f.send(t, f.h.SuggestLinkedFolders, map[string]any{"items": items})
	var preview folderProposal
	decodeAnswer(t, out, &preview)
	if calls != 1 || preview.Lead != "Avery" || preview.Notice != "" || preview.Rejected != 1 || !slices.Equal(preview.Choices, []string{"Albums", "Notes", ""}) || preview.ParentSelection == "" {
		t.Fatalf("preview: %+v", preview)
	}
	if _, err := os.Stat(filepath.Join(f.root, "Notes")); !os.IsNotExist(err) {
		t.Fatal("preview created a folder")
	}
	items[0].Selection = rows["Notes.txt"].MoveSelection
	bad, _ := f.send(t, f.h.SuggestLinkedFolders, map[string]any{"items": items})
	if bad.Code != http.StatusConflict || calls != 1 {
		t.Fatalf("invalid selection sent: %d, %d", bad.Code, calls)
	}
}

func TestSuggestFoldersKeepsVerifiedPickerButDoesNotInventAgentAdvice(t *testing.T) {
	f := downloadsFixture(t)
	rows, _ := f.listAt(t)
	items := []moveItem{{"Notes.txt", rows["Notes.txt"].MoveSelection}}
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"explicitly stay", nil, ""},
		{"unsupported", ErrFolderSuggestionUnsupported, "Codex can’t run a names-only suggestion for Avery"},
		{"output limit", ErrFolderSuggestionCap, "Codex can’t hold Avery to the output limit set for it, so nothing was sent"},
		{"user instructions", ErrFolderSuggestionUserInstructions, "Codex would add your global AGENTS.md instructions to the request, so nothing was sent"},
		{"failed", ErrFolderSuggestionCall, "Avery couldn’t complete the request with Codex"},
		{"unusable", ErrFolderSuggestionReply, "Avery didn’t return a usable folder proposal"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.h.folderSuggester = func(context.Context, string, FolderSuggestionInput) (FolderSuggestionAnswer, error) {
				answer := FolderSuggestionAnswer{Lead: "Avery", Provider: "Codex"}
				if tc.err == nil {
					answer.Choices = map[string]string{"Notes.txt": ""}
				}
				return answer, tc.err
			}
			out, _ := f.send(t, f.h.SuggestLinkedFolders, map[string]any{"items": items})
			var draft folderProposal
			decodeAnswer(t, out, &draft)
			if draft.Lead != "Avery" || !slices.Equal(draft.Choices, []string{""}) || draft.ParentSelection == "" || !slices.ContainsFunc(draft.Folders, func(f suggestedFolder) bool { return f.Name == "Albums" && f.Selection != "" }) || (tc.err == nil && draft.Notice != "") || !strings.Contains(draft.Notice, tc.want) {
				t.Fatalf("unexpected draft: %+v", draft)
			}
		})
	}
}
