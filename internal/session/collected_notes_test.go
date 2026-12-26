package session

import "testing"

func TestNotesForAgents_LeavesOutCollectedNotes(t *testing.T) {
	notes := []WorkspaceNoteListItem{
		{ID: "plan"},
		{ID: "idea", Tags: []string{"song-idea"}},
		{ID: "reference", Tags: []string{"mix", "song-reference"}},
		{ID: "tagged", Tags: []string{"mix"}},
	}
	shared := NotesForAgents(notes)
	if len(shared) != 2 || shared[0].ID != "plan" || shared[1].ID != "tagged" {
		t.Fatalf("agents are told of %+v", shared)
	}
	if len(notes) != 4 || notes[1].ID != "idea" {
		t.Fatal("the owner's list changed")
	}
}
