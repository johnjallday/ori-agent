package chathttp

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

type recentGrantFixture struct {
	calls int
	grant string
}

func (s *recentGrantFixture) ManagerGrant(context.Context, string, projectlibrary.ManagerAuthority) (string, error) {
	return s.grant, nil
}
func (s *recentGrantFixture) ForManager(_ context.Context, _ string, _ projectlibrary.ManagerAuthority, g string) (projectlibrary.ManagerRecents, error) {
	s.calls++
	if g != s.grant {
		return projectlibrary.ManagerRecents{}, errors.New("changed")
	}
	return projectlibrary.ManagerRecents{State: "unknown"}, nil
}

func TestRecentChatFollowupOnlyReleasesSavedContextForAStillSharedMatch(t *testing.T) {
	called := 0
	allowed := true
	a := &recentChatAccess{disclosed: map[string]bool{"song-b": true}, read: func(context.Context) (projectlibrary.ManagerRecents, error) {
		if !allowed {
			return projectlibrary.ManagerRecents{}, projectlibrary.ErrUnavailable
		}
		return projectlibrary.ManagerRecents{Rows: []projectlibrary.ManagerRecentRow{{ID: "song-b"}}}, nil
	}}
	tool := a.forMatchedEntry(&nativeUtilityTool{definition: toolapi.ToolDefinition{Name: "home_library_detail"}, call: func(context.Context, string) (string, error) { called++; return "saved next step", nil }})
	if v, err := tool.Call(t.Context(), `{"entry_id":"song-c"}`); v != "" || err == nil || called != 0 {
		t.Fatal("not a disclosed match", v, err)
	}
	if v, err := tool.Call(t.Context(), `{"entry_id":"song-b"}`); v != "saved next step" || err != nil {
		t.Fatal(v, err)
	}
	allowed = false
	if v, err := tool.Call(t.Context(), `{"entry_id":"song-b"}`); v != "" || err == nil {
		t.Fatal("released context after revocation", v, err)
	}
}

func TestRecentChatRequiresForegroundSameOwnerSessionAndLocalRecipient(t *testing.T) {
	for _, change := range []string{"bound", "other origin", "no session", "global fallback", "global copy", "task route", "rerouted", "child session", "different recipient", "no sharing"} {
		t.Run(change, func(t *testing.T) {
			fixture := &recentGrantFixture{grant: "fresh"}
			sess := &session.Session{ID: "session", FolderID: "home", AgentName: "Manager"}
			h := &Handler{userProvider: userprofile.LocalUserProvider{}, sessionStore: &modelSessionStore{items: map[string]*session.Session{"session": sess}}, recentProjects: fixture}
			ag := &resolvedChatAgent{Agent: &agent.Agent{}, WorkspaceCopy: true, WorkspaceTools: NewWorkspaceToolProvider(nil, nil, "home")}
			p := ag.WorkspaceTools
			p.SetExecutingInstanceID("instance")
			p.SetExecutingAgent("Manager")
			r := httptest.NewRequest(http.MethodPost, "http://localhost:9941/api/chat", nil)
			r.Header.Set("X-Session-ID", "session")
			r.RemoteAddr = "127.0.0.1:1200"
			r.Header.Set("Origin", "http://localhost:9941")
			raw := &chatRouteContext{WorkspaceID: "home", Surface: "workspace_detail"}
			route := normalizeChatRouteContext(raw)
			who := executionAgentResolution{Name: "Manager", Source: executionAgentSourceSessionBinding}
			switch change {
			case "other origin":
				r.Header.Set("Origin", "http://foreign.test")
			case "no session":
				r.Header.Del("X-Session-ID")
			case "global fallback":
				who.Source = executionAgentSourceFallbackFirst
			case "global copy":
				ag.WorkspaceCopy = false
			case "task route":
				route.TaskID = "ticket"
			case "rerouted":
				raw.WorkspaceID = "child"
			case "child session":
				sess.FolderID = "child"
			case "different recipient":
				sess.AgentName = "Other"
			case "no sharing":
				fixture.grant = ""
			}
			h.attachRecentChatView(r, raw, route, who, ag)
			tool := p.librarySearchTool()
			const q = `{"view":"recent_projects"}`
			_, err := tool.Call(t.Context(), q)
			if change != "bound" {
				if err == nil || p.recentChat != nil || fixture.calls != 0 {
					t.Fatal("foreground restriction lost", change)
				}
				return
			}
			if err != nil || !p.usedRecentChatView() || fixture.calls != 1 {
				t.Fatal(err)
			}
			for _, args := range []string{`{"view":"other"}`, `{"view":null}`, `{"view":"recent_projects","cursor":"next"}`, `{"view":"recent_projects","text":"sibling"}`, `{"view":"recent_projects","view":"recent_projects"}`, `{"View":"recent_projects"}`} {
				if _, err = tool.Call(t.Context(), args); err == nil {
					t.Fatal("accepted mixed query", args)
				}
			}
			for _, name := range []string{"workspace_save_note", "home_library_propose_next_action", "workspace_memory_write", "external_mcp"} {
				if _, ok := h.findTool(ag, name); ok {
					t.Fatal("recent view authorized side effects")
				}
			}
			sess.FolderID = "moved"
			if _, err = tool.Call(t.Context(), q); err == nil || fixture.calls != 1 {
				t.Fatal("did not recheck session at call time")
			}
			sess.FolderID = "home"
			fixture.grant = "revoked"
			if _, err = tool.Call(t.Context(), q); err == nil {
				t.Fatal("did not recheck permission at call time")
			}
		})
	}
}
