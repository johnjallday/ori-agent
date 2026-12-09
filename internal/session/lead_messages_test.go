package session

import (
	"errors"
	"testing"
	"time"
)

// A Files folder proposal's turns go to the conversation it was bound to while
// that is still the lead's, else to the lead's most recent one, else to a new
// one; the person's request is their own message.
func TestLeadMessage_StaysInItsBoundConversation(t *testing.T) {
	store, closeStore := setupHybridStore(t, 10)
	defer closeStore()
	h := store.(*hybridStore)
	folderReportWorkspace(t, store, "ws")

	// No conversation yet: a new one, titled for the turn.
	first, firstMessage, err := h.PostLeadMessage(t.Context(), LeadMessageInput{WorkspaceID: "ws", AgentName: "Avery", Role: RoleUser, Content: "Suggest folders for the 2 files I selected in Downloads."})
	if err != nil || first == "" || firstMessage == "" {
		t.Fatalf("first turn: %q %q %v", first, firstMessage, err)
	}
	// The person talks to Avery elsewhere, and another agent too.
	for _, s := range []*Session{{ID: "newer", Title: "Talk", AgentName: "Avery", FolderID: "ws"}, {ID: "other", Title: "Other", AgentName: "Journal", FolderID: "ws"}} {
		if err := store.CreateSession(t.Context(), s); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(5 * time.Millisecond)
	if err := store.AddMessage(t.Context(), "newer", &Message{Role: "user", Content: "hello"}); err != nil {
		t.Fatal(err)
	}
	// The proposal's answer still goes where its request went.
	bound, answer, err := h.PostLeadMessage(t.Context(), LeadMessageInput{WorkspaceID: "ws", AgentName: "avery", SessionID: first, Role: RoleAssistant, Content: "Here’s what I’d do."})
	if err != nil || bound != first || answer == firstMessage {
		t.Fatalf("answer went to %q (%v), want %q", bound, err, first)
	}
	loaded, err := store.GetSession(t.Context(), first)
	if err != nil || loaded.Title != "Folder suggestions" || len(loaded.Messages) != 2 || loaded.Messages[0].Role != RoleUser || loaded.Messages[1].Role != RoleAssistant || loaded.Messages[1].Model != "" {
		t.Fatalf("conversation: %+v %v", loaded, err)
	}
	// A conversation that is not Avery's in this workspace is never used: the
	// turn goes to Avery's most recently used one instead.
	time.Sleep(5 * time.Millisecond)
	if again, _, err := h.PostLeadMessage(t.Context(), LeadMessageInput{WorkspaceID: "ws", AgentName: "Avery", SessionID: "newer", Role: RoleUser, Content: "again"}); err != nil || again != "newer" {
		t.Fatalf("a named conversation of Avery's: %q %v", again, err)
	}
	moved, _, err := h.PostLeadMessage(t.Context(), LeadMessageInput{WorkspaceID: "ws", AgentName: "Avery", SessionID: "other", Role: RoleAssistant, Content: "Outcome."})
	if err != nil || moved != "newer" {
		t.Fatalf("posted to %q (%v), want Avery's most recent conversation", moved, err)
	}

	for name, in := range map[string]LeadMessageInput{
		"system role":    {WorkspaceID: "ws", AgentName: "Avery", Role: RoleSystem, Content: "x"},
		"no content":     {WorkspaceID: "ws", AgentName: "Avery", Role: RoleUser, Content: "  "},
		"no agent":       {WorkspaceID: "ws", Role: RoleUser, Content: "x"},
		"no workspace":   {AgentName: "Avery", Role: RoleUser, Content: "x"},
		"gone workspace": {WorkspaceID: "gone", AgentName: "Avery", Role: RoleUser, Content: "x"},
	} {
		if _, _, err := h.PostLeadMessage(t.Context(), in); err == nil || (name == "gone workspace" && !errors.Is(err, ErrFolderReportUnavailable)) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
