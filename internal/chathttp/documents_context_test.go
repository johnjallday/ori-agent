package chathttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDocumentsPlacementQuestionsDoNotRouteLocationLookupsToAdvice(t *testing.T) {
	for q, advice := range map[string]bool{"Where does Acme proposal.pdf belong?": true, "Which folder should I choose?": true, "Where is my file?": false, "Move this PDF to Acme": false} {
		if documentsAdviceQuestion(q) != advice {
			t.Fatal(q)
		}
	}
}

func TestDocumentsPlacementAdviceKeepsToolsOutOfTheModelRequest(t *testing.T) {
	const convention = "Keep signed proposals in Clients."
	provider := &scriptedChatProvider{name: "claude", supportsTools: true, responses: []llm.ChatResponse{{Content: "ok"}, {Content: "ok"}}}
	h, _ := newCLIChatTestHandler(t, provider.name, "test-model", provider)
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Documents"})
	ws.OwnerUserID = userprofile.LocalUserID
	ws.SharedData = map[string]any{"guided_purpose": "documents"}
	ws.AgentInstances = []workspace.AgentInstance{{ID: "lead", Name: "cli-agent", EntryPoint: true}}
	folders := workspace.NewInMemoryStore()
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	h.SetWorkspaceStore(folders)
	h.SetUserProfileDeps(nil, userprofile.LocalUserProvider{})
	h.SetDocumentsContext(func(context.Context, string, string, string) string { return convention })

	for i, tc := range []struct {
		question string
		advice   bool
	}{{"Which folder should I choose for this proposal?", true}, {"Hello!", false}} {
		body, err := json.Marshal(chatRequest{Question: tc.question, AgentName: "cli-agent", RouteContext: &chatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID}})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body))
		w := httptest.NewRecorder()
		h.ChatHandler(w, req)
		if w.Code != http.StatusOK || len(provider.requests) != i+1 {
			t.Fatalf("%q did not reach the provider: %d %s", tc.question, w.Code, w.Body.String())
		}
		got := provider.requests[i]
		if !strings.Contains(got.SystemPrompt, convention) {
			t.Fatalf("%q lost the saved convention", tc.question)
		}
		if tc.advice && len(got.Tools) != 0 || !tc.advice && !requestHasTool(got, "record_fact") {
			t.Fatalf("wrong tools offered for %q: %v", tc.question, got.Tools)
		}
	}
}

func TestDocumentsChatUsesVerifiedConventionNotRawMemory(t *testing.T) {
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Documents"})
	ws.OwnerUserID = userprofile.LocalUserID
	// A folder hire has an anchor but no guided creation flag. Only the
	// live reader may project its canonical convention into chat.
	ws.SharedData = map[string]interface{}{workspace.AnchorDirectoryReferenceIDKey: "ref"}
	ws.AgentInstances = []workspace.AgentInstance{{ID: "lead", Name: "Manager", EntryPoint: true}, {ID: "helper", Name: "Helper"}}
	if err := folders.Save(ws); err != nil {
		t.Fatal(err)
	}
	if err := workspace.NewMemoryStore(folders).Append(ws.ID, workspace.MemoryEntry{Type: workspace.MemoryTypeFeedback, Date: "2026-01-01", Provenance: workspace.DocumentsConventionPrefix + "old-root", Text: "Obsolete rule"}); err != nil {
		t.Fatal(err)
	}
	h := &Handler{workspaceStore: folders, fileStore: folders, userProvider: userprofile.LocalUserProvider{}}
	h.SetDocumentsContext(func(_ context.Context, owner, id, manager string) string {
		if owner != ws.OwnerUserID || id != ws.ID || manager != "Manager" {
			t.Fatal("wrong principal")
		}
		return "verified"
	})
	for _, surface := range []string{"existing", "guided", "detached"} {
		switch surface {
		case "guided":
			ws.SharedData = map[string]interface{}{"guided_purpose": "documents"}
		case "detached":
			ws.SharedData = nil
		}
		if err := folders.Save(ws); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"Manager", "Helper"} {
			route := normalizedChatRouteContext{Surface: "workspace_detail", WorkspaceID: ws.ID, AgentName: name}
			prompt := &resolvedChatAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: "Context {{workspace.memory}}"}}}
			h.resolveAgentBasePromptVars(t.Context(), route, prompt)
			if strings.Contains(h.buildWorkspaceMemoryPrompt(t.Context(), route, true)+prompt.Settings.SystemPrompt, "Obsolete rule") {
				t.Fatal("stale marker escaped through generic memory")
			}
			if got := h.documentsChatSection(t.Context(), route); (got == "verified") != (name == "Manager" && surface != "detached") {
				t.Fatal("wrong projection", surface, name, got)
			}
		}
	}
}
