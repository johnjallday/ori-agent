package sessionhttp

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestNoteFilename(t *testing.T) {
	tests := []struct {
		name   string
		noteID string
		want   string
	}{
		{"Meeting Notes", "abc12345-6789-0000-0000-000000000000", "meeting-notes--abc12345.md"},
		{"Untitled Note", "deadbeef-1234-5678-9abc-def012345678", "untitled-note--deadbeef.md"},
		{"My API Keys", "12345678-abcd-efgh-ijkl-mnopqrstuvwx", "my-api-keys--12345678.md"},
	}

	for _, tt := range tests {
		got := workspace.NoteFilename(tt.name, tt.noteID)
		if got != tt.want {
			t.Errorf("noteFilename(%q, %q) = %q, want %q", tt.name, tt.noteID, got, tt.want)
		}
	}
}

func TestSyncNoteToFile(t *testing.T) {
	// Create a temp workspace folder structure
	dir := t.TempDir()
	store, err := workspace.NewFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	// Create a workspace
	now := time.Now()
	ws := &workspace.Workspace{
		ID:         "ws-test-123",
		Name:       "Test Workspace",
		Status:     workspace.StatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		SharedData: make(map[string]any),
	}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}

	// Create a handler with the workspace store
	h := &Handler{workspaceStore: store}

	// Sync a note to file
	note := &session.WorkspaceNote{
		ID:          "note-abc12345",
		WorkspaceID: "ws-test-123",
		Name:        "Test Note",
		Content:     "# Hello\n\nThis is a test note.",
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	// The workspace's agents may read this folder, so an owner-only note is
	// not in it, and the tag takes away a file written before.
	private := *note
	private.ID, private.Name = "note-private", "Blue hour"
	h.syncNoteToFile(&private)
	private.Tags = []string{workspace.NoteTagOwnerOnly}
	h.syncNoteToFile(&private)
	if folder, err := store.GetFolderPath("ws-test-123"); err != nil {
		t.Fatal(err)
	} else if files, _ := os.ReadDir(filepath.Join(folder, workspace.NotesDir)); len(files) != 0 {
		t.Fatalf("an owner-only note has a file: %v", files)
	}

	h.syncNoteToFile(note)

	// Verify the file was created
	folderPath, err := store.GetFolderPath("ws-test-123")
	if err != nil {
		t.Fatal(err)
	}

	expectedFile := filepath.Join(folderPath, workspace.NotesDir, "test-note--note-abc.md")
	data, err := os.ReadFile(expectedFile)
	if err != nil {
		t.Fatalf("Expected note file at %s: %v", expectedFile, err)
	}

	content := string(data)

	// Verify frontmatter
	if !strings.Contains(content, "---") {
		t.Error("Expected YAML frontmatter delimiters")
	}
	if !strings.Contains(content, `id: "note-abc12345"`) {
		t.Error("Expected note ID in frontmatter")
	}
	if !strings.Contains(content, `name: "Test Note"`) {
		t.Error("Expected note name in frontmatter")
	}

	// Verify note content
	if !strings.Contains(content, "# Hello") {
		t.Error("Expected note content")
	}
	if !strings.Contains(content, "This is a test note.") {
		t.Error("Expected note content body")
	}
}

func TestSyncNoteToFileAfterRename(t *testing.T) {
	dir := t.TempDir()
	store, err := workspace.NewFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now()
	ws := &workspace.Workspace{
		ID:         "ws-rename-test",
		Name:       "Rename Test",
		Status:     workspace.StatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		SharedData: make(map[string]any),
	}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}

	h := &Handler{workspaceStore: store}

	// Create initial note file
	note := &session.WorkspaceNote{
		ID:          "note-rename-123",
		WorkspaceID: "ws-rename-test",
		Name:        "Old Name",
		Content:     "Some content",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	h.syncNoteToFile(note)

	folderPath, _ := store.GetFolderPath("ws-rename-test")
	oldFile := filepath.Join(folderPath, workspace.NotesDir, workspace.NoteFilename("Old Name", note.ID))

	// Verify old file exists
	if _, err := os.Stat(oldFile); err != nil {
		t.Fatalf("Old file should exist: %v", err)
	}

	// Rename the note
	note.Name = "New Name"
	note.UpdatedAt = time.Now()
	h.syncNoteToFileAfterRename(note, "Old Name")

	// Verify old file is removed
	if _, err := os.Stat(oldFile); !os.IsNotExist(err) {
		t.Error("Old file should be removed after rename")
	}

	// Verify new file exists
	newFile := filepath.Join(folderPath, workspace.NotesDir, workspace.NoteFilename("New Name", note.ID))
	if _, err := os.Stat(newFile); err != nil {
		t.Errorf("New file should exist: %v", err)
	}
}

func TestDeleteNoteFile(t *testing.T) {
	dir := t.TempDir()
	store, err := workspace.NewFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now()
	ws := &workspace.Workspace{
		ID:         "ws-delete-test",
		Name:       "Delete Test",
		Status:     workspace.StatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		SharedData: make(map[string]any),
	}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}

	h := &Handler{workspaceStore: store}

	// Create a note file
	note := &session.WorkspaceNote{
		ID:          "note-delete-123",
		WorkspaceID: "ws-delete-test",
		Name:        "To Delete",
		Content:     "Will be deleted",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	h.syncNoteToFile(note)

	folderPath, _ := store.GetFolderPath("ws-delete-test")
	noteFile := filepath.Join(folderPath, workspace.NotesDir, workspace.NoteFilename("To Delete", note.ID))

	// Verify file exists
	if _, err := os.Stat(noteFile); err != nil {
		t.Fatalf("Note file should exist before delete: %v", err)
	}

	// Delete the note file
	h.deleteNoteFile(note)

	// Verify file is removed
	if _, err := os.Stat(noteFile); !os.IsNotExist(err) {
		t.Error("Note file should be removed after delete")
	}
}

func TestSyncNoteToFile_TagsFrontmatterRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := workspace.NewFileStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now()
	ws := &workspace.Workspace{
		ID:         "ws-tags-test",
		Name:       "Tags Test",
		Status:     workspace.StatusActive,
		CreatedAt:  now,
		UpdatedAt:  now,
		SharedData: make(map[string]any),
	}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}

	h := &Handler{workspaceStore: store}

	note := &session.WorkspaceNote{
		ID:          "note-tags-1234",
		WorkspaceID: "ws-tags-test",
		Name:        "Tagged Note",
		Content:     "body",
		Tags:        []string{"music", "deep work"},
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	h.syncNoteToFile(note)

	folderPath, err := store.GetFolderPath("ws-tags-test")
	if err != nil {
		t.Fatal(err)
	}
	noteFile := filepath.Join(folderPath, workspace.NotesDir, workspace.NoteFilename("Tagged Note", note.ID))
	data, err := os.ReadFile(noteFile)
	if err != nil {
		t.Fatalf("Expected note file: %v", err)
	}

	content := string(data)
	if !strings.Contains(content, "tags:\n  - \"music\"\n  - \"deep work\"\n") {
		t.Fatalf("Expected tags list in frontmatter, got:\n%s", content)
	}

	// The workspace-folder importer parses the tags back out.
	parsed, err := parseImportedWorkspaceNoteFile("ws-tags-test", noteFile, filepath.Base(noteFile))
	if err != nil {
		t.Fatalf("parseImportedWorkspaceNoteFile: %v", err)
	}
	if len(parsed.Tags) != 2 || parsed.Tags[0] != "music" || parsed.Tags[1] != "deep work" {
		t.Fatalf("Expected tags to round-trip through the importer, got %#v", parsed.Tags)
	}

	// A note without tags writes no tags key (legacy format unchanged).
	plain := &session.WorkspaceNote{
		ID:          "note-plain-1234",
		WorkspaceID: "ws-tags-test",
		Name:        "Plain Note",
		Content:     "body",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	h.syncNoteToFile(plain)
	plainFile := filepath.Join(folderPath, workspace.NotesDir, workspace.NoteFilename("Plain Note", plain.ID))
	plainData, err := os.ReadFile(plainFile)
	if err != nil {
		t.Fatalf("Expected plain note file: %v", err)
	}
	if strings.Contains(string(plainData), "tags:") {
		t.Fatalf("Plain note should have no tags key, got:\n%s", string(plainData))
	}
}

func TestSyncNoteToFile_NilWorkspaceStore(t *testing.T) {
	// Handler without workspace store should not panic
	h := &Handler{}
	note := &session.WorkspaceNote{
		ID:          "note-nil-test",
		WorkspaceID: "ws-nil",
		Name:        "Test",
		Content:     "Content",
		CreatedAt:   time.Now(),
		UpdatedAt:   time.Now(),
	}
	h.syncNoteToFile(note)                   // Should be a no-op
	h.deleteNoteFile(note)                   // Should be a no-op
	h.syncNoteToFileAfterRename(note, "Old") // Should be a no-op
}
