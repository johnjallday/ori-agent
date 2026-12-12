package chathttp

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
)

func setupWorkspaceToolSessionStore(t *testing.T) (session.HybridStore, func()) {
	t.Helper()

	store := session.NewHybridStoreWithDB(testdb.Open(t), 10)
	// The store flushes queued writes and owns its DB. Some callers need to
	// close early, while others rely on cleanup even if fixture setup fails.
	closeStore := sync.OnceFunc(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	t.Cleanup(closeStore)
	return store, closeStore
}

func TestWorkspaceToolSessionStoresCloseIndependently(t *testing.T) {
	first, closeFirst := setupWorkspaceToolSessionStore(t)
	second, _ := setupWorkspaceToolSessionStore(t)
	if first.DB().Path() == second.DB().Path() {
		t.Fatal("session stores share a database")
	}
	closeFirst()
	if first.DB().PingContext(t.Context()) == nil {
		t.Fatal("closing the store left its database open")
	}
	if err := second.DB().PingContext(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestWorkspaceSessionDetailResolvesUniqueTitleFallback(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-1"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Test"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	sess := &session.Session{
		Title:     "Help me plan out 3 days in San Sebastian",
		AgentName: "spain Manager",
		FolderID:  workspaceID,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	if err := sessionStore.CreateSession(ctx, sess); err != nil {
		t.Fatalf("failed to create session: %v", err)
	}
	if err := sessionStore.AddMessage(ctx, sess.ID, &session.Message{
		Role:      session.RoleUser,
		Content:   "Help me plan out 3 days in San Sebastian",
		CreatedAt: time.Now(),
	}); err != nil {
		t.Fatalf("failed to add message: %v", err)
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readSessionDetailTool()
	result, err := tool.Call(ctx, `{"session_id":"Help me plan out 3 days in San Sebastian"}`)
	if err != nil {
		t.Fatalf("expected title fallback to succeed, got error: %v", err)
	}

	var payload struct {
		SessionID string `json:"session_id"`
		Title     string `json:"title"`
		Messages  []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.SessionID != sess.ID {
		t.Fatalf("expected session id %q, got %q", sess.ID, payload.SessionID)
	}
	if payload.Title != sess.Title {
		t.Fatalf("expected title %q, got %q", sess.Title, payload.Title)
	}
	if len(payload.Messages) != 1 {
		t.Fatalf("expected 1 message, got %d", len(payload.Messages))
	}
}

func TestWorkspaceSessionDetailRejectsAmbiguousTitleFallback(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-2"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Test"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	for i := 0; i < 2; i++ {
		sess := &session.Session{
			Title:     "Trip Planning",
			AgentName: "spain Manager",
			FolderID:  workspaceID,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		}
		if err := sessionStore.CreateSession(ctx, sess); err != nil {
			t.Fatalf("failed to create session %d: %v", i, err)
		}
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readSessionDetailTool()
	result, err := tool.Call(ctx, `{"session_id":"Trip Planning"}`)
	if err != nil {
		t.Fatalf("expected ambiguous title fallback to return guidance, got %v", err)
	}

	var payload struct {
		SessionFound     bool             `json:"session_found"`
		RequestedSession string           `json:"requested_session"`
		Message          string           `json:"message"`
		Available        []map[string]any `json:"available_sessions"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.SessionFound {
		t.Fatal("expected ambiguous title guidance payload, got resolved session")
	}
	if !strings.Contains(payload.Message, "Multiple workspace sessions share the title") {
		t.Fatalf("expected ambiguous title guidance, got %q", payload.Message)
	}
	if len(payload.Available) != 2 {
		t.Fatalf("expected 2 available sessions, got %d", len(payload.Available))
	}
}

func TestWorkspaceSessionDetailReturnsGuidanceForMissingSessionID(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-3"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Test"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	sess := &session.Session{
		Title:     "San Sebastian Notes",
		AgentName: "spain Manager",
		FolderID:  workspaceID,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	if err := sessionStore.CreateSession(ctx, sess); err != nil {
		t.Fatalf("failed to create session: %v", err)
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readSessionDetailTool()
	result, err := tool.Call(ctx, `{"session_id":"123e4567-e89b-12d3-a456-426614174000"}`)
	if err != nil {
		t.Fatalf("expected missing session id to return guidance, got %v", err)
	}

	var payload struct {
		SessionFound     bool             `json:"session_found"`
		RequestedSession string           `json:"requested_session"`
		Message          string           `json:"message"`
		Available        []map[string]any `json:"available_sessions"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.SessionFound {
		t.Fatal("expected guidance payload, got resolved session")
	}
	if payload.RequestedSession != "123e4567-e89b-12d3-a456-426614174000" {
		t.Fatalf("unexpected requested session %q", payload.RequestedSession)
	}
	if !strings.Contains(payload.Message, "was not found in this workspace") {
		t.Fatalf("expected missing session guidance, got %q", payload.Message)
	}
	if len(payload.Available) != 1 {
		t.Fatalf("expected 1 available session, got %d", len(payload.Available))
	}
}

func TestWorkspaceNotesResolvesUniqueNameFallback(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-notes"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Notes"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	note := &session.WorkspaceNote{
		ID:          "note-1",
		WorkspaceID: workspaceID,
		Name:        "Workspace Brief",
		Content:     "# Brief\n\nTrip planning context",
		CreatedAt:   time.Now(),
		UpdatedAt:   time.Now(),
	}
	if err := sessionStore.CreateNote(ctx, note); err != nil {
		t.Fatalf("failed to create note: %v", err)
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readNotesTool()
	result, err := tool.Call(ctx, `{"note_id":"Workspace Brief"}`)
	if err != nil {
		t.Fatalf("expected name fallback to succeed, got error: %v", err)
	}

	var payload struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Content string `json:"content"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.ID != note.ID {
		t.Fatalf("expected note id %q, got %q", note.ID, payload.ID)
	}
	if payload.Name != note.Name {
		t.Fatalf("expected note name %q, got %q", note.Name, payload.Name)
	}
	if payload.Content != note.Content {
		t.Fatalf("expected note content %q, got %q", note.Content, payload.Content)
	}
}

func TestWorkspaceNotesRejectsAmbiguousNameFallback(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-notes-ambiguous"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Notes"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	for i := 0; i < 2; i++ {
		note := &session.WorkspaceNote{
			ID:          "note-" + string(rune('A'+i)),
			WorkspaceID: workspaceID,
			Name:        "Workspace Brief",
			Content:     "content",
			CreatedAt:   time.Now(),
			UpdatedAt:   time.Now(),
		}
		if err := sessionStore.CreateNote(ctx, note); err != nil {
			t.Fatalf("failed to create note %d: %v", i, err)
		}
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readNotesTool()
	result, err := tool.Call(ctx, `{"note_id":"Workspace Brief"}`)
	if err != nil {
		t.Fatalf("expected ambiguous note fallback to return guidance, got %v", err)
	}

	var payload struct {
		NoteFound     bool             `json:"note_found"`
		RequestedNote string           `json:"requested_note"`
		Message       string           `json:"message"`
		Available     []map[string]any `json:"available_notes"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.NoteFound {
		t.Fatal("expected ambiguous note guidance payload, got resolved note")
	}
	if !strings.Contains(payload.Message, "Multiple workspace notes share the name") {
		t.Fatalf("expected ambiguous note guidance, got %q", payload.Message)
	}
	if len(payload.Available) != 2 {
		t.Fatalf("expected 2 available notes, got %d", len(payload.Available))
	}
}

func TestWorkspaceNotesReturnsGuidanceForMissingNoteID(t *testing.T) {
	ctx := context.Background()
	sessionStore, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()

	workspaceID := "workspace-notes-missing"
	if err := sessionStore.CreateWorkspace(ctx, &session.Workspace{ID: workspaceID, Name: "Notes"}); err != nil {
		t.Fatalf("failed to create workspace: %v", err)
	}

	note := &session.WorkspaceNote{
		ID:          "note-1",
		WorkspaceID: workspaceID,
		Name:        "Workspace Brief",
		Content:     "content",
		CreatedAt:   time.Now(),
		UpdatedAt:   time.Now(),
	}
	if err := sessionStore.CreateNote(ctx, note); err != nil {
		t.Fatalf("failed to create note: %v", err)
	}

	provider := NewWorkspaceToolProvider(sessionStore, nil, workspaceID)
	tool := provider.readNotesTool()
	result, err := tool.Call(ctx, `{"note_id":"wrong-note-id"}`)
	if err != nil {
		t.Fatalf("expected missing note fallback to return guidance, got %v", err)
	}

	var payload struct {
		NoteFound     bool             `json:"note_found"`
		RequestedNote string           `json:"requested_note"`
		Message       string           `json:"message"`
		Available     []map[string]any `json:"available_notes"`
	}
	if err := json.Unmarshal([]byte(result), &payload); err != nil {
		t.Fatalf("failed to decode result: %v", err)
	}

	if payload.NoteFound {
		t.Fatal("expected missing note guidance payload, got resolved note")
	}
	if payload.RequestedNote != "wrong-note-id" {
		t.Fatalf("unexpected requested note %q", payload.RequestedNote)
	}
	if !strings.Contains(payload.Message, "was not found in this workspace") {
		t.Fatalf("expected missing note guidance, got %q", payload.Message)
	}
	if len(payload.Available) != 1 {
		t.Fatalf("expected 1 available note, got %d", len(payload.Available))
	}
}
