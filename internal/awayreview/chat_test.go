package awayreview

import (
	"context"
	"testing"
)

func scanConversation(t *testing.T, s *Service, actor Requester) {
	t.Helper()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.db.ExecContext(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users(id,created_at,updated_at) VALUES('me',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`)
	exec(`INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?,?,'me',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, actor.Workspace, actor.Workspace)
	exec(`INSERT INTO sessions(id,title,workspace_id,agent_name,created_at,updated_at) VALUES(?,'test',?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, actor.Conversation, actor.Workspace, actor.Agent)
	exec(`INSERT INTO messages(id,session_id,role,content,created_at) VALUES('reply',?,'assistant',?,CURRENT_TIMESTAMP)`, actor.Conversation, ScanOffer)
}

func chatDo(t *testing.T, s *Service, r ChatRequest) ChatView {
	t.Helper()
	v, err := s.Chat(t.Context(), "me", r)
	if err != nil {
		t.Fatalf("%s: %v", r.Action, err)
	}
	return v
}

func rejectChat(t *testing.T, s *Service, r ChatRequest) {
	t.Helper()
	if _, err := s.Chat(t.Context(), "me", r); err != ErrChanged {
		t.Fatalf("%s: expected refusal, got %v", r.Action, err)
	}
}

func proposeScan(t *testing.T, s *Service, actor Requester) ChatRequest {
	t.Helper()
	tool := s.ScanTool(t.Context(), "me", actor, "Find contracts expiring within six months.")
	if tool == nil || tool.LocalReply(t.Context()) != ScanOffer || tool.Bind(t.Context(), actor.Conversation, "reply") == nil {
		t.Fatal("missing scan offer")
	}
	if tool.Bind(t.Context(), actor.Conversation, "reply") != nil || tool.LocalReply(t.Context()) == ScanOffer {
		t.Fatal("reused a turn")
	}
	return ChatRequest{Action: "options", Conversation: actor.Conversation, Message: "reply"}
}

func managerChat(t *testing.T, s *Service, scope *Scope) Requester {
	t.Helper()
	s.host.ScanManager = func(a Requester) bool { return a.Agent == scope.Manager && a.Workspace == scope.Workspace }
	actor := Requester{Agent: scope.Manager, Instance: scope.Instance, Workspace: scope.Workspace, Conversation: "thread"}
	scanConversation(t, s, actor)
	return actor
}

func TestChatScanOnlyCurrentManagerCanProposeOwnFolder(t *testing.T) {
	s, scope := fixture(t)
	actor := managerChat(t, s, scope)
	for _, mutate := range []func(*Requester){func(a *Requester) { a.Instance = "old" }, func(a *Requester) { a.Conversation = "other" }, func(a *Requester) { a.Agent = "River 2" }, func(a *Requester) { a.Workspace = "other" }} {
		wrong := actor
		mutate(&wrong)
		if s.ScanTool(t.Context(), "me", wrong, "Scan Documents") != nil {
			t.Fatal(wrong)
		}
	}
	tool := s.ScanTool(t.Context(), "me", actor, "Scan Downloads")
	if tool == nil || tool.Definition().Name != ScanToolName || tool.LocalReply(t.Context()) != ScanRefusal || tool.Bind(t.Context(), actor.Conversation, "reply") != nil {
		t.Fatal("manager escaped its folder")
	}
	tool = s.ScanTool(t.Context(), "me", actor, "Scan Documents")
	for _, bad := range []string{`{"path":"/tmp"}`, `{"workspace_id":"ws"}`, `{"contents":true}`, `null`} {
		if _, err := tool.Call(t.Context(), bad); err == nil {
			t.Fatal(bad)
		}
	}
	if got := chatDo(t, s, ChatRequest{Action: "list", Conversation: "thread"}); len(got.Cards) != 0 {
		t.Fatal("message conferred authority")
	}
	r := proposeScan(t, s, actor)
	if v := chatDo(t, s, r).View; len(v.Folders) != 1 || v.Folders[0].Key != "documents" || v.Folders[0].Contents {
		t.Fatal(v)
	}
	if _, err := s.Chat(t.Context(), "other", r); err != ErrChanged {
		t.Fatal(err)
	}
	scope.Instance = "replacement"
	rejectChat(t, s, r)
}

func TestChatScanManagerDistinguishesDestinationFromTerms(t *testing.T) {
	for q, refused := range map[string]bool{
		"Scan Finance for contracts":                    true,
		"Scan in Documents for contracts":               true,
		"Scan Downloads for tax documents":              false,
		"Find receipts in Downloads":                    false,
		"Scan the Finance workspace for contracts":      true,
		"Scan my Downloads and Documents for contracts": true,
		"Scan contracts in the work folder":             true,
		"Find contracts in Documents":                   true,
		"Scan this workspace for invoices":              false,
	} {
		if !DirectScan(q) || otherDestination(q, "downloads") != refused {
			t.Error(q)
		}
	}
}

func TestChatScanAssistantDeclineDoesNotStartOrGrant(t *testing.T) {
	s, _ := fixture(t)
	a := Assistant{ID: "hire", Name: "Atlas", Instance: "seat", HQ: "hq"}
	s.host.Assistant = func(context.Context, string) Assistant { return a }
	actor := Requester{AssistantID: a.ID, Instance: a.Instance, Agent: "profile", Workspace: a.HQ, Conversation: "thread"}
	scanConversation(t, s, actor)
	r := proposeScan(t, s, actor)
	old := s.revision
	if v := chatDo(t, s, r); len(v.View.Folders) != len(keys) || !DirectScan(v.Question) {
		t.Fatal(v)
	}
	r.Action = "decline"
	chatDo(t, s, r)
	rejectChat(t, s, r)
	if s.revision != old || s.worker != nil || scanDo(t, s, Request{Action: "summary"}).Saved {
		t.Fatal("decline changed review state")
	}
	a.Instance = "replacement"
	if s.ScanTool(t.Context(), "me", actor, "Scan Downloads") != nil {
		t.Fatal("same-named replacement")
	}
}
