package chathttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestValidateReplyOffer_RefusesWhatTheButtonCannotShow(t *testing.T) {
	ok, err := validateReplyOffer("  Want the list?  ", "  Make a shopping list for four from this menu ")
	if err != nil || ok.Question != "Want the list?" || ok.Reply != "Make a shopping list for four from this menu" {
		t.Fatalf("valid offer = %+v, %v", ok, err)
	}
	if _, err := validateReplyOffer("", strings.Repeat("a", 80)); err != nil {
		t.Fatalf("80 characters must fit: %v", err)
	}
	if _, err := validateReplyOffer(strings.Repeat("q", 140), "Go"); err != nil {
		t.Fatalf("a 140-character question must fit: %v", err)
	}
	for name, offer := range map[string][2]string{
		"empty reply":           {"", "   "},
		"long reply":            {"", strings.Repeat("a", 81)},
		"reply with a break":    {"", "Make a list\nand a plan"},
		"reply with a return":   {"", "Make a list\rnow"},
		"a drawer command":      {"", "/task Buy two ducks"},
		"long question":         {strings.Repeat("q", 141), "Go"},
		"question with a break": {"Want\nit?", "Go"},
	} {
		if _, err := validateReplyOffer(offer[0], offer[1]); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestReplyOfferTool_OnlyAnAttachedTurnGetsItAndOnlyOneOfferIsKept(t *testing.T) {
	p := NewWorkspaceToolProvider(nil, nil, "ws")
	if toolNames(p)["offer_next_step"] {
		t.Fatal("a provider without the drawer's slot offered the tool")
	}
	turn := &chatTurnRecord{}
	owned := true
	p.replyOffer = &replyOfferSlot{turn: turn, stillOwned: func(context.Context) bool { return owned }}
	if !toolNames(p)["offer_next_step"] {
		t.Fatal("the drawer turn did not get the tool")
	}
	p.SetTaskID("ticket-1")
	if toolNames(p)["offer_next_step"] {
		t.Fatal("a ticket's chat got the tool")
	}
	p.SetTaskID("")
	tool := p.replyOfferTool()
	ctx := context.Background()

	// Refused calls show nothing.
	if _, err := tool.Call(ctx, `{"reply":"Make a list\nnow"}`); err == nil {
		t.Fatal("a two-line reply was accepted")
	}
	if _, ok := turn.pendingOffer(); ok {
		t.Fatal("a refused call left an offer")
	}
	owned = false
	if _, err := tool.Call(ctx, `{"reply":"Make a list"}`); err == nil {
		t.Fatal("a call after the conversation changed hands was accepted")
	}
	owned = true

	if _, err := tool.Call(ctx, `{"question":"Want the list?","reply":"Make a shopping list for four from this menu"}`); err != nil {
		t.Fatalf("first offer: %v", err)
	}
	if _, err := tool.Call(ctx, `{"reply":"Something else"}`); err == nil || err.Error() != "Only one offer per reply." {
		t.Fatalf("second offer: %v", err)
	}
	offer, ok := turn.pendingOffer()
	if !ok || offer.Reply != "Make a shopping list for four from this menu" || offer.Question != "Want the list?" {
		t.Fatalf("kept offer = %+v %v", offer, ok)
	}
	if se, classified := workspace.NativeToolSideEffect("offer_next_step"); !classified || se != workspace.SideEffectRead {
		t.Fatalf("offer_next_step classified %q %v; it writes nothing", se, classified)
	}
}

func TestReplyOffer_IsStoredWithTheReplyAndRidesOnIt(t *testing.T) {
	store, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()
	h := &Handler{sessionStore: store}
	ctx := context.Background()
	now := time.Now()
	if err := store.CreateSession(ctx, &session.Session{ID: "sess-1", Title: "Menu", AgentName: "Manager", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	turnCtx, turn := withChatTurn(ctx)
	if !turn.acceptOffer(session.ReplyOffer{Question: "Want the list?", Reply: "Make a shopping list"}) {
		t.Fatal("offer not accepted")
	}
	h.storeMessageInSession(turnCtx, "sess-1", "user", "How does this look?")
	h.storeMessageInSession(turnCtx, "sess-1", "assistant", "It looks good.")
	payload := attachReplyRecord(turnCtx, map[string]any{"response": "It looks good."})
	offer, ok := payload["reply_offer"].(*session.ReplyOffer)
	if !ok || offer.Reply != "Make a shopping list" || offer.MessageID != payload["message_id"] {
		t.Fatalf("payload = %v", payload)
	}
	open, err := store.(session.ReplyMarkStore).OpenReplyOffer(ctx, "sess-1")
	if err != nil || open == nil || open.MessageID != payload["message_id"] {
		t.Fatalf("stored offer = %+v %v", open, err)
	}

	// A turn that writes no reply text shows no offer (FR33).
	emptyCtx, empty := withChatTurn(ctx)
	empty.acceptOffer(session.ReplyOffer{Reply: "Make a list"})
	h.storeMessageInSession(emptyCtx, "sess-1", "user", "Again")
	h.storeMessageInSession(emptyCtx, "sess-1", "assistant", "   ")
	if got := attachReplyRecord(emptyCtx, map[string]any{}); got["reply_offer"] != nil {
		t.Fatalf("an empty reply carried an offer: %v", got)
	}
	if open, _ := store.(session.ReplyMarkStore).OpenReplyOffer(ctx, "sess-1"); open != nil {
		t.Fatalf("an empty reply's offer was stored: %+v", open)
	}
}

// A model often writes its reply and then attaches the offer, and says nothing
// once the tool answers. That text is the reply, not the host's "couldn't
// generate a reply" sentence, and the offer goes with it. Text beside any
// other tool stays a preamble; a loop that fell back to tool output carries no
// offer.
func TestToolLoop_TheTextBesideAnOfferIsTheReply(t *testing.T) {
	h := &Handler{}
	run := func(initial string, calls []llm.ToolCall, next func() (string, []llm.ToolCall, error)) boundedToolLoopResult {
		return h.runBoundedToolLoop(initial, calls, boundedToolLoopConfig{MaxTurns: 4, MaxRepeatedFingerprints: 3}, boundedToolLoopCallbacks{
			ExecuteToolCalls: func(toolCalls []llm.ToolCall) ExecuteToolCallsResult {
				return ExecuteToolCallsResult{Results: []ToolCallResult{{Function: toolCalls[0].Name, Result: `{"status":"attached"}`, Success: true}}}
			},
			RequestNextResponse: next,
		})
	}
	silent := func() (string, []llm.ToolCall, error) { return "  ", nil, nil }
	offer := []llm.ToolCall{{ID: "o1", Name: "offer_next_step", Arguments: `{"reply":"Make a shopping list"}`}}

	written := run("Here is the plan for four guests.", offer, silent)
	if got := toolLoopResponseText(written); got != "Here is the plan for four guests." || !modelWroteReply(written) {
		t.Fatalf("reply = %q, model wrote = %v", got, modelWroteReply(written))
	}

	// A later answer the model wrote wins over the text beside the offer.
	answered := run("Draft.", offer, func() (string, []llm.ToolCall, error) { return "Final answer.", nil, nil })
	if got := toolLoopResponseText(answered); got != "Final answer." {
		t.Fatalf("reply = %q", got)
	}

	preamble := run("Let me check your notes.", []llm.ToolCall{{ID: "n1", Name: "workspace_notes", Arguments: `{}`}}, silent)
	if got := toolLoopResponseText(preamble); got != emptyResponseText || modelWroteReply(preamble) {
		t.Fatalf("a preamble became the reply: %q", got)
	}

	nothing := run("", offer, silent)
	if got := toolLoopResponseText(nothing); got != emptyResponseText || modelWroteReply(nothing) {
		t.Fatalf("an empty turn: %q, model wrote = %v", got, modelWroteReply(nothing))
	}

	if modelWroteReply(boundedToolLoopResult{FinalContent: "tool output", UsedToolFallback: true}) {
		t.Fatal("tool output after a stopped loop counted as the model's reply")
	}
}

func TestChatTurn_AnOfferWithoutAModelReplyIsDropped(t *testing.T) {
	store, cleanup := setupWorkspaceToolSessionStore(t)
	defer cleanup()
	h := &Handler{sessionStore: store}
	ctx := context.Background()
	now := time.Now()
	if err := store.CreateSession(ctx, &session.Session{ID: "sess-1", Title: "Menu", AgentName: "Manager", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	turnCtx, turn := withChatTurn(ctx)
	turn.acceptOffer(session.ReplyOffer{Reply: "Save this plan as a note"})
	turn.dropOffer() // the host is about to store its own sentence
	h.storeMessageInSession(turnCtx, "sess-1", "user", "Plan it")
	h.storeMessageInSession(turnCtx, "sess-1", "assistant", emptyResponseText)
	if got := attachReplyRecord(turnCtx, map[string]any{}); got["reply_offer"] != nil || got["message_id"] == nil {
		t.Fatalf("payload = %v", got)
	}
	if open, _ := store.(session.ReplyMarkStore).OpenReplyOffer(ctx, "sess-1"); open != nil {
		t.Fatalf("an offer rode on the host's sentence: %+v", open)
	}
}

// replyOfferFixture is the owner's drawer turn with a workspace's entry agent:
// everything attachReplyOffer checks, each of which a case below breaks.
type replyOfferFixture struct {
	h       *Handler
	r       *http.Request
	raw     *chatRouteContext
	who     executionAgentResolution
	ag      *resolvedChatAgent
	wsStore *workspace.InMemoryStore
	ws      *workspace.Workspace
}

func newReplyOfferFixture(t *testing.T) *replyOfferFixture {
	t.Helper()
	store, cleanup := setupWorkspaceToolSessionStore(t)
	t.Cleanup(cleanup)
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Duck Course", Agents: []string{"Duck Course Manager", "Sous Chef"}})
	if err := ws.SetEntryAgentName("Duck Course Manager"); err != nil {
		t.Fatal(err)
	}
	if err := wsStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	now := time.Now()
	if err := store.CreateWorkspace(ctx, &session.Workspace{ID: ws.ID, Name: ws.Name, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for _, s := range []*session.Session{
		{ID: "sess-manager", Title: "Menu", AgentName: "Duck Course Manager", FolderID: ws.ID, CreatedAt: now, UpdatedAt: now},
		{ID: "sess-chef", Title: "Prep", AgentName: "Sous Chef", FolderID: ws.ID, CreatedAt: now, UpdatedAt: now},
	} {
		if err := store.CreateSession(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	h := &Handler{sessionStore: store, workspaceStore: wsStore}
	turnCtx, _ := withChatTurn(ctx)
	r := httptest.NewRequest(http.MethodPost, "http://localhost:9941/api/chat", nil).WithContext(turnCtx)
	r.RemoteAddr = "127.0.0.1:1200"
	r.Header.Set("Origin", "http://localhost:9941")
	r.Header.Set("X-Session-ID", "sess-manager")
	raw := &chatRouteContext{WorkspaceID: ws.ID, Surface: "workspace_detail", Origin: "personal_assistant_panel"}
	return &replyOfferFixture{
		h: h, r: r, raw: raw, wsStore: wsStore, ws: ws,
		who: executionAgentResolution{Name: "Duck Course Manager", Source: executionAgentSourceSessionBinding},
		ag:  &resolvedChatAgent{Agent: &agent.Agent{}, WorkspaceTools: NewWorkspaceToolProvider(store, wsStore, ws.ID)},
	}
}

func (f *replyOfferFixture) attach() bool {
	f.h.attachReplyOffer(f.r, f.raw, normalizeChatRouteContext(f.raw), f.who, f.ag)
	return toolNames(f.ag.WorkspaceTools)["offer_next_step"]
}

func TestReplyOffer_OnlyTheOwnersDrawerTurnWithTheEntryAgentGetsTheTool(t *testing.T) {
	if !newReplyOfferFixture(t).attach() {
		t.Fatal("the owner's drawer turn with the entry agent did not get the tool")
	}
	cases := map[string]func(f *replyOfferFixture){
		"another page's chat":  func(f *replyOfferFixture) { f.raw.Origin = "" },
		"another origin":       func(f *replyOfferFixture) { f.raw.Origin = "workspace_chat_panel" },
		"a ticket's chat":      func(f *replyOfferFixture) { f.raw.TaskID = "ticket-1" },
		"a cross-site request": func(f *replyOfferFixture) { f.r.Header.Set("Origin", "http://foreign.test") },
		"a remote peer":        func(f *replyOfferFixture) { f.r.RemoteAddr = "203.0.113.9:4000" },
		"no conversation":      func(f *replyOfferFixture) { f.r.Header.Del("X-Session-ID") },
		"a conversation that is gone": func(f *replyOfferFixture) {
			f.r.Header.Set("X-Session-ID", "missing")
		},
		"another agent's conversation": func(f *replyOfferFixture) { f.r.Header.Set("X-Session-ID", "sess-chef") },
		"a specialist, not the entry agent": func(f *replyOfferFixture) {
			f.who.Name = "Sous Chef"
			f.r.Header.Set("X-Session-ID", "sess-chef")
		},
		"a fallback agent": func(f *replyOfferFixture) { f.who.Source = executionAgentSourceFallbackFirst },
		"the Personal HQ": func(f *replyOfferFixture) {
			f.h.hqVisibility.IsDesignatedHQ = func(context.Context, string) (bool, error) { return true, nil }
		},
		"an HQ check that fails": func(f *replyOfferFixture) {
			f.h.hqVisibility.IsDesignatedHQ = func(context.Context, string) (bool, error) { return false, context.Canceled }
		},
		"no chat turn": func(f *replyOfferFixture) { f.r = f.r.WithContext(context.Background()) },
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			f := newReplyOfferFixture(t)
			breakIt(f)
			if f.attach() {
				t.Fatalf("%s got the offer tool", name)
			}
		})
	}
}

func TestReplyOffer_TheCallChecksTheConversationAgain(t *testing.T) {
	f := newReplyOfferFixture(t)
	if !f.attach() {
		t.Fatal("not attached")
	}
	// The conversation is moved to another agent before the model calls.
	sess, err := f.h.sessionStore.GetSession(context.Background(), "sess-manager")
	if err != nil {
		t.Fatal(err)
	}
	sess.AgentName = "Sous Chef"
	if err := f.h.sessionStore.UpdateSession(context.Background(), sess); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ag.WorkspaceTools.replyOfferTool().Call(context.Background(), `{"reply":"Make a list"}`); err == nil {
		t.Fatal("the call did not check the conversation again")
	}
}
