package personalassistanthttp

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

func TestRetiredSuggestionsPreserveSavedMemory(t *testing.T) {
	for _, source := range []string{"file_janitor", personalassistant.SetupBatchSourceKind, "folder_scan", "saved_app"} {
		for _, state := range []personalassistant.KnowledgeState{"approved", "needs_review", "candidate"} {
			item := personalassistant.KnowledgeReviewItem{SourceKind: source, State: state}
			want := state == "candidate" && (source == "file_janitor" || source == "setup_batch")
			if retiredKnowledgeSuggestion(item) != want {
				t.Errorf("wrong visibility for %s %s", source, state)
			}
			item.CanResumeOperation = true
			if retiredKnowledgeSuggestion(item) != want {
				t.Errorf("wrong interrupted %s approval visibility", source)
			}
		}
	}
}
