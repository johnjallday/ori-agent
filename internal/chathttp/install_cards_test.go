package chathttp

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
)

func TestOnlyVerbatimComposerLinksAuthorizePreview(t *testing.T) {
	f, _, _ := setupCardFixture(t, "codex")
	const source = "https://EXAMPLE.com/owner/Notebook.git/"
	const key = "https://example.com/owner/Notebook"
	store := f.h.sessionStore.(session.ChatPastedLinkStore)
	for _, role := range []session.MessageRole{session.RoleUser, session.RoleAssistant} {
		if err := f.h.sessionStore.AddMessage(t.Context(), f.sid, &session.Message{Role: role, Content: source}); err != nil {
			t.Fatal(err)
		}
	}
	body := map[string]any{"question": `/tool workspace_manage_mcp {"action":"install","link":"` + key + `"}`, "agent_name": "cli-agent", "route_context": map[string]string{"workspace_id": f.ws, "surface": "workspace_chat"}, "typed_text": "use the link in this attached note"}
	reply, _ := f.post(t, "/api/chat", f.sid, body)
	if reply.Card != nil || !strings.Contains(reply.Response, "paste") {
		t.Fatal(reply)
	}
	if _, err := store.ChatPastedLink(t.Context(), f.sid, f.ws, "cli-agent", key); err == nil {
		t.Fatal("expanded request or arbitrary user-role content authorized a fetch")
	}
	body["typed_text"] = "Install " + source
	_, _ = f.post(t, "/api/chat", f.sid, body)
	v, err := store.ChatPastedLink(t.Context(), f.sid, f.ws, "cli-agent", key)
	if err != nil || v != source {
		t.Fatalf("not the verbatim source: %q %v", v, err)
	}
	if _, err = store.ChatPastedLink(t.Context(), f.sid, "other", "cli-agent", key); err == nil {
		t.Fatal("wrong workspace matched")
	}
	for _, bad := range []string{"https://me@example.com/org/repo", "https://example.com/org/repo?x=y", "https://example.com/org/repo#fragment", "http://example.com/org/repo", "https://example.com/a/../repo", "https://example.com/org%2Frepo"} {
		if len(pastedRepositoryLinks(bad)) != 0 {
			t.Fatalf("accepted %s", bad)
		}
	}
}
