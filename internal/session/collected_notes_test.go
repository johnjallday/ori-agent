package session

import "testing"

// The tag alone decides: a person's own "song-idea" note anywhere else stays
// with the agents that had it.
func TestNotesForAgents_LeavesOutOwnerOnlyNotes(t *testing.T) {
	notes := []WorkspaceNoteListItem{
		{ID: "plan"},
		{ID: "idea", Tags: []string{"song-idea", "owner-only"}},
		{ID: "reference", Tags: []string{"mix", "song-reference", "owner-only"}},
		{ID: "tagged", Tags: []string{"song-idea"}},
	}
	shared := NotesForAgents(notes)
	if len(shared) != 2 || shared[0].ID != "plan" || shared[1].ID != "tagged" {
		t.Fatalf("agents are told of %+v", shared)
	}
	if len(notes) != 4 || notes[1].ID != "idea" {
		t.Fatal("the owner's list changed")
	}
}
