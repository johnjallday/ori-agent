package chathttp

import (
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// An idea or reference the owner collected is not told to the workspace's
// agents: not by the list, not by a name, and never as the note to add to.
func TestWorkspaceNotes_LeaveOutCollectedIdeas(t *testing.T) {
	fixture := newWorkspaceNoteFallbackFixture(t)
	createWorkspaceNoteForTest(t, fixture, "plan", "Session plan", "Tuesday", time.Now().Add(-time.Hour))
	for id, tag := range map[string]string{"idea": "song-idea", "reference": "song-reference"} {
		if err := fixture.sessionStore.CreateNote(fixture.ctx, &session.WorkspaceNote{
			ID: id, WorkspaceID: fixture.workspaceID, Name: "Blue " + id, Content: "private", Tags: []string{tag, workspace.NoteTagOwnerOnly}, UpdatedAt: time.Now(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	tools := &WorkspaceToolProvider{sessionStore: fixture.sessionStore, workspaceID: fixture.workspaceID}
	for _, args := range []string{`{}`, `{"note_id":"Blue idea"}`, `{"note_id":"nothing"}`} {
		answer, err := tools.readNotesTool().Call(fixture.ctx, args)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(answer, "Session plan") || strings.Contains(answer, "private") || strings.Contains(answer, "Blue reference") {
			t.Errorf("%s told %s", args, answer)
		}
	}
	id, _, _, err := prepareWorkspaceNoteAppend(fixture.ctx, tools, "more")
	if err != nil || id != "plan" {
		t.Errorf("a reply would be added to %q: %v", id, err)
	}
}
