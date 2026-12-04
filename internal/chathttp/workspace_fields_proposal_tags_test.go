package chathttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// A refused tags suggestion tells the agent the field is the owner's, so it
// suggests the other declared fields instead of retrying.
func TestFieldsSuggestionErrorNamesTheOwnersTags(t *testing.T) {
	message := fieldsSuggestionError(projectlibrary.ErrOwnerOnlyField).Error()
	if !strings.Contains(message, "tags field, which only the owner sets") || !strings.HasPrefix(message, "suggestion not saved") {
		t.Fatalf("message = %q", message)
	}
	if undeclared := fieldsSuggestionError(projectlibrary.ErrUndeclaredField).Error(); strings.Contains(undeclared, "owner sets") {
		t.Fatalf("an undeclared field reads as the tags: %q", undeclared)
	}
}
