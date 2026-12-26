package session

import "slices"

// Ideas and web references an owner collects in a Music Base are ordinary
// notes with one of these tags. They are the owner's own until shared: no
// agent's prompt, note list or name lookup carries them. Taking the tag off
// the note, naming its exact ID, or giving an agent the folder shares it.
const (
	NoteTagSongIdea      = "song-idea"
	NoteTagSongReference = "song-reference"
)

// CollectedNoteTag is the collected kind of a note with these tags, or "".
func CollectedNoteTag(tags []string) string {
	for _, tag := range []string{NoteTagSongReference, NoteTagSongIdea} {
		if slices.Contains(tags, tag) {
			return tag
		}
	}
	return ""
}

// NotesForAgents is a workspace's note list as an agent may be told of it.
func NotesForAgents(notes []WorkspaceNoteListItem) []WorkspaceNoteListItem {
	shared := make([]WorkspaceNoteListItem, 0, len(notes))
	for _, note := range notes {
		if CollectedNoteTag(note.Tags) == "" {
			shared = append(shared, note)
		}
	}
	return shared
}
