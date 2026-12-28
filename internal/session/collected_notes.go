package session

import (
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Ideas and web references an owner collects in a Base are ordinary
// notes with one of these tags. What keeps one from agents is a second tag,
// workspace.NoteTagOwnerOnly, which the save adds: a person's own "song-idea"
// tag on any other note changes nothing.
const (
	NoteTagBaseResource  = "base-resource"
	NoteTagBaseIdea      = "base-idea"
	NoteTagBaseReference = "base-reference"
	NoteTagSongIdea      = "song-idea"
	NoteTagSongReference = "song-reference"
)

// CollectedNoteTag is the collected kind of a note with these tags, or "".
func CollectedNoteTag(tags []string) string {
	for _, tag := range []string{NoteTagSongReference, NoteTagBaseReference, NoteTagSongIdea, NoteTagBaseIdea, NoteTagBaseResource} {
		if slices.Contains(tags, tag) {
			return tag
		}
	}
	return ""
}

// NotesForAgents is a workspace's note list as an agent may be told of it: no
// prompt, list or name lookup carries an owner-only note. Taking the tag off,
// or naming the note's exact ID, shares it.
func NotesForAgents(notes []WorkspaceNoteListItem) []WorkspaceNoteListItem {
	shared := make([]WorkspaceNoteListItem, 0, len(notes))
	for _, note := range notes {
		if !slices.Contains(note.Tags, workspace.NoteTagOwnerOnly) {
			shared = append(shared, note)
		}
	}
	return shared
}
