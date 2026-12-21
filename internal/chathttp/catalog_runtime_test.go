package chathttp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestCatalogOnlyStopsCommandsAndCrossedSongSessions(t *testing.T) {
	ctx := t.Context()
	sessions, closeSessions := setupWorkspaceToolSessionStore(t)
	defer closeSessions()
	ws := workspace.NewInMemoryStore()
	if err := sessions.CreateSession(ctx, &session.Session{ID: "unfiled", AgentName: "Guide", Title: "Unfiled"}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for _, id := range []string{"studio", "first", "second"} {
		if err := sessions.CreateWorkspace(ctx, &session.Workspace{ID: id, Name: id, CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
		if err := sessions.CreateSession(ctx, &session.Session{ID: "chat-" + id, Title: id, AgentName: "Guide", FolderID: id, CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
		if err := sessions.AddMessage(ctx, "chat-"+id, &session.Message{Role: session.RoleUser, Content: "private " + id}); err != nil {
			t.Fatal(err)
		}
		view := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: id, Agents: []string{"Guide"}})
		view.ID = id
		view.AgentInstances = []workspace.AgentInstance{{ID: "seat-" + id, Name: "Guide", CatalogOnly: id == "studio"}}
		if id != "studio" {
			view.SetAssistantProjectLink(&workspace.AssistantProjectLink{ProjectProvider: &workspace.AssistantProjectProviderOwner{PluginID: "reaper-plugin", BlueprintID: "reaper-song"}})
		}
		if id == "second" {
			view.UpdatedAt = now.Add(time.Hour)
		}
		if err := ws.Save(view); err != nil {
			t.Fatal(err)
		}
	}
	h := NewHandler(newPreflightStore("Guide", &agent.Agent{}), nil)
	h.SetSessionStore(sessions)
	h.SetWorkspaceStore(ws)
	resolver := &stubChatRuntimeResolver{}
	h.SetRuntimeResolver(resolver)
	for _, tc := range []struct{ route, sessionID, question, want string }{
		{"studio", "", "/tool resource_catalog_search {}", "Catalog page"},
		{"studio", "", "/help", "Catalog page"},
		{"studio", "chat-studio", "what templates?", "Catalog page"},
		{"", "chat-studio", "resume", "Catalog page"},
		{"second", "missing-chat", "continue", "Conversation unavailable"},
		{"first", "unfiled", "/help", "original workspace"},
		{"second", "unfiled", "continue", "original workspace"},
		{"", "unfiled", "review code in this repository", "original workspace"},
		{"second", "chat-first", "continue", "original workspace"},
		{"", "chat-first", "review code in this repository", "original workspace"},
		{"first", "chat-studio", "/tool resource_catalog_search {}", "original workspace"},
	} {
		body, _ := json.Marshal(map[string]any{"question": tc.question, "agent_name": "Guide", "route_context": map[string]string{"workspace_id": tc.route, "surface": "workspace_detail"}})
		req := httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Session-ID", tc.sessionID)
		rr := httptest.NewRecorder()
		h.ChatHandler(rr, req)
		if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), tc.want) || len(resolver.calls) != 0 {
			t.Fatalf("%+v: %d %s, calls=%v", tc, rr.Code, rr.Body.String(), resolver.calls)
		}
	}
	for _, id := range []string{"studio", "first", "second"} {
		messages, err := sessions.GetMessages(ctx, "chat-"+id)
		if err != nil || len(messages) != 1 || messages[0].Content != "private "+id {
			t.Fatal("refusal changed saved history", id, err)
		}
	}
}
