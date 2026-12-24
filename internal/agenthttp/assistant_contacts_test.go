package agenthttp

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/vault"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type fakeContacts struct {
	missing bool
	ready   error
	found   beeper.Found
	asked   []string
}

func (c *fakeContacts) HasConnection(context.Context, string) bool { return !c.missing }
func (c *fakeContacts) Ready(context.Context, string) error {
	if c.missing {
		return beeper.ErrNotConnected
	}
	return c.ready
}
func (c *fakeContacts) FindPeople(_ context.Context, _, name string) (beeper.Found, error) {
	c.asked = append(c.asked, name)
	return c.found, c.ready
}
func (c *fakeContacts) PersonToWrite(_ context.Context, _, key string) (beeper.Person, error) {
	c.asked = append(c.asked, key)
	if c.ready != nil {
		return beeper.Person{}, c.ready
	}
	return c.found.People[0], nil
}

type messageBroker struct {
	cardBrokerProbe
	owner MessageCardOwner
	draft *MessageDraft
	hq    bool
	saves int
	fails error
}

func (b *messageBroker) WaitingSayHi(conversationID string, to beeper.ChatRef) bool {
	return b.draft != nil && b.draft.SayHi && b.owner.SessionID == conversationID && b.draft.People[0].Chat == to
}

func (b *messageBroker) WaitingBirthday(conversationID string, to beeper.ChatRef) bool {
	return b.draft != nil && b.draft.Birthday && b.owner.SessionID == conversationID && b.draft.People[0].Chat == to
}

func (b *messageBroker) HasHQConnections(string, string) bool { return b.hq }
func (b *messageBroker) SaveMessageCard(_ context.Context, owner MessageCardOwner, draft MessageDraft) (*session.WriteCard, error) {
	b.saves++
	if b.fails != nil {
		return nil, b.fails
	}
	b.owner, b.draft = owner, &draft
	return &session.WriteCard{ID: "card", SessionID: owner.SessionID, State: "Waiting", Calls: []session.WriteCardCall{{Message: &session.MessageCard{Text: draft.Text}}}}, nil
}

type contactsFixture struct {
	*conversationFixture
	model    *scriptedPanelProvider
	contacts *fakeContacts
	broker   *messageBroker
}

func newContactsFixture(t *testing.T) *contactsFixture {
	t.Helper()
	f := &contactsFixture{conversationFixture: newConversationFixture(t), model: &scriptedPanelProvider{}, broker: &messageBroker{}}
	f.handler.LLMFactory.Register("scripted", f.model)
	f.broker.inventoryFunc = func(context.Context, string, string) HQInventory { return HQInventory{} }
	f.contacts = &fakeContacts{found: beeper.Found{People: []beeper.Person{
		{Name: "Dana Okafor", App: "WhatsApp", LastTalked: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)},
		{Name: "Dana Kim", App: "WhatsApp", LastTalked: time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)},
	}}}
	f.handler.HQConnections, f.handler.Contacts = f.broker, f.contacts
	return f
}

// proposes answers the find with the reference it returned.
type proposesProvider struct {
	*scriptedPanelProvider
	name, text string
}

func (p *proposesProvider) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	p.requests = append(p.requests, req)
	if len(p.requests) == 1 {
		step := toolCall(contactsFindTool, map[string]any{"name": p.name})
		return &step, nil
	}
	_, data, _ := strings.Cut(req.Messages[len(req.Messages)-1].Content, "\n")
	var found struct {
		Reference string `json:"reference"`
	}
	_ = json.Unmarshal([]byte(data), &found)
	step := toolCall(contactsProposeTool, map[string]any{"reference": found.Reference, "text": p.text})
	return &step, nil
}

func hasTool(req llm.ChatRequest, name string) bool {
	return slices.ContainsFunc(req.Tools, func(tool llm.Tool) bool { return tool.Name == name })
}

func TestMessageRequestEndsInACard(t *testing.T) {
	f := newContactsFixture(t)
	model := &proposesProvider{scriptedPanelProvider: f.model, name: "Dana Kim", text: " I'm running 10 minutes late "}
	f.handler.LLMFactory.Register("scripted", model)
	reply := f.say("tell Dana I'm running 10 minutes late", "")
	if reply.WriteCard.Message() == nil || reply.Response != "" || len(reply.Actions) != 0 || reply.Confirmation != nil || reply.Delegation != nil {
		t.Fatalf("%+v", reply)
	}
	// The model asked for one Dana; the person wrote only "Dana".
	if !slices.Equal(f.contacts.asked, []string{"Dana"}) || len(f.broker.draft.People) != 2 || f.broker.draft.People[0].Name != "Dana Kim" || f.broker.draft.Text != "I'm running 10 minutes late" {
		t.Fatalf("asked %v, draft %+v", f.contacts.asked, f.broker.draft)
	}
	if len(model.requests) != 2 {
		t.Fatalf("%d model steps", len(model.requests))
	}
	result := model.requests[1].Messages[len(model.requests[1].Messages)-1].Content
	if !strings.Contains(result, "reference data only") || !strings.Contains(result, `"last_talked":"2026-12-22"`) {
		t.Fatal(result)
	}
	messages, _ := f.store.Messages(t.Context(), reply.Conversation.ID)
	if len(messages) != 1 || messages[0].Role != "user" {
		t.Fatalf("%+v", messages)
	}

	// The card's press is checked against today's owner, not the model.
	valid := f.broker.owner.Valid
	f.context.StateVersion++
	if err := valid(t.Context()); err != nil {
		t.Fatal("an unrelated change ended the card")
	}
	f.context.AssistantID += "-new"
	if valid(t.Context()) == nil {
		t.Fatal("another hire may answer this card")
	}
}

func TestContactsToolsAreOnlyForTheAttendedConversation(t *testing.T) {
	f := newContactsFixture(t)
	f.say("what should I cook?", "")
	if !hasTool(f.model.requests[0], contactsFindTool) || !strings.Contains(f.model.requests[0].SystemPrompt, "Messages to people") {
		t.Fatal("the attended conversation is offered the tools")
	}
	f.handler.Ask(t.Context(), HomeAssistantAskRequest{Prompt: "what should I cook?", Intent: homeAssistantConversationIntent.Key})
	f.contacts.missing = true
	f.say("what should I cook?", "")
	for _, req := range f.model.requests[1:] {
		if hasTool(req, contactsFindTool) || hasTool(req, contactsProposeTool) || strings.Contains(req.SystemPrompt, "Messages to people") {
			t.Fatal("tools offered outside the attended conversation or without a connection")
		}
	}
}

func TestContactsToolRefusals(t *testing.T) {
	f := newContactsFixture(t)
	f.model.script = []llm.ChatResponse{
		toolCall(contactsProposeTool, map[string]any{"reference": "people-made-up", "text": "hi"}),
		toolCall(contactsFindTool, map[string]any{"name": "Omar"}), // nobody wrote Omar
		{ToolCalls: []llm.ToolCall{{Name: contactsFindTool, Arguments: `{"name":"Dana"}`}, {Name: contactsFindTool, Arguments: `{"name":"Dana"}`}}},
		{Content: "Who do you mean?"},
	}
	reply := f.say("tell Dana hello", "")
	if reply.WriteCard != nil || f.broker.draft != nil || reply.Response != "Who do you mean?" || len(f.contacts.asked) != 0 {
		t.Fatalf("%+v asked %v", reply, f.contacts.asked)
	}
	last := f.model.requests[3].Messages
	for _, want := range []string{"not from this turn", "did not write that name", "only tool call"} {
		if !slices.ContainsFunc(last, func(m llm.Message) bool { return strings.Contains(m.Content, want) }) {
			t.Errorf("no tool answer says %q", want)
		}
	}
}

func TestMessageRequestWithoutACard(t *testing.T) {
	find := []llm.ChatResponse{toolCall(contactsFindTool, map[string]any{"name": "Dana"})}
	for _, c := range []struct {
		name  string
		setup func(*contactsFixture)
		want  string
		steps int
	}{
		{"not connected", func(f *contactsFixture) { f.contacts.missing = true }, "Contacts station", 0},
		{"no account", func(f *contactsFixture) { f.contacts.ready = beeper.ErrNoAccounts }, "Contacts station", 0},
		{"closed", func(f *contactsFixture) { f.contacts.ready = beeper.ErrClosed }, "Beeper isn’t open.", 0},
		{"slow", func(f *contactsFixture) { f.contacts.ready = beeper.ErrSlow }, "Beeper isn’t answering.", 0},
		{"ran out", func(f *contactsFixture) { f.contacts.ready = beeper.ErrTokenRefused }, "Reconnect Beeper", 0},
		{"locked", func(f *contactsFixture) { f.contacts.ready = vault.ErrVaultLocked }, "vault with your Beeper connection is locked", 0},
		{"nobody", func(f *contactsFixture) { f.contacts.found = beeper.Found{} }, "nobody called “Dana”", 1},
		{"too many", func(f *contactsFixture) { f.contacts.found.People = make([]beeper.Person, 9) }, "matches 9 people", 1},
		{"no tools", func(f *contactsFixture) {
			f.handler.LLMFactory.Register("scripted", &scriptedProvider{answers: []string{"Sent!"}})
		}, "Default model can’t use Ori’s tools", 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newContactsFixture(t)
			f.model.script = find
			c.setup(f)
			reply := f.say("tell Dana I'm late", "")
			if reply.WriteCard != nil || !strings.Contains(reply.Response, c.want) || strings.Contains(reply.Response, "\n") || len(f.model.requests) != c.steps {
				t.Fatalf("%q after %d model steps", reply.Response, len(f.model.requests))
			}
			if reply.Conversation == nil || !reply.Conversation.Stored || reply.Confirmation != nil {
				t.Fatalf("%+v", reply)
			}
		})
	}
}

// With another server connected and no Beeper, the request is that server's.
func TestMessageRequestLeavesOtherServersAlone(t *testing.T) {
	f := newContactsFixture(t)
	f.contacts.missing, f.broker.hq = true, true
	f.model.script = []llm.ChatResponse{{Content: "Using your server."}}
	if reply := f.say("tell Dana I'm late", ""); reply.Response != "Using your server." {
		t.Fatal(reply.Response)
	}
}

func TestLaterTurnsHearOnlyHowAMessageEnded(t *testing.T) {
	card := &session.WriteCard{Calls: []session.WriteCardCall{{Message: &session.MessageCard{Text: "secret words"}}}}
	window, _ := conversationHistoryWindow([]PersonalAssistantConversationMessage{
		{ID: "1", Role: "user", Content: "tell Dana hi"},
		{ID: "2", Role: "assistant", Content: "Ori's card: the message was sent.", WriteCard: card},
		{ID: "3", Role: "assistant", Content: "Connected tool request", WriteCard: &session.WriteCard{Calls: []session.WriteCardCall{{Tool: "add"}}}},
	})
	if len(window) != 2 || window[1].Content != "Ori's card: the message was sent." {
		t.Fatalf("%+v", window)
	}
}

func TestMessageRecipient(t *testing.T) {
	for prompt, want := range map[string]string{
		"tell Dana I'm running 10 minutes late":             "dana",
		"Tell Dana I’m running 10 minutes late":             "dana",
		"please can you text Dana that I'm late":            "dana",
		"message Dana: on my way":                           "dana",
		"send Dana a message saying I'm late":               "dana",
		"send Dana Kim a quick WhatsApp message: on my way": "dana",
		"send a message to Dana":                            "dana",
		"send a quick text to my mom":                       "mom",
		"let Dana know I'm late":                            "dana",
		"let Dana Kim know I'm late":                        "dana",
		"text José":                                         "josé",
		"send Dana the invoice":                             "",
		"send Dana an email saying I'm late":                "",
		"tell Dana by email that I'm late":                  "",
		"send a message to dana@example.com":                "",
		"tell me about Dana":                                "",
		"tell Ori to stop":                                  "",
		"text editor settings":                              "",
		"ask the team to start":                             "",
		"let me know when it's done":                        "",
		"write a message to Dana":                           "",
		"tell Dana I checked her mail":                      "dana",
		"message Dana: my inbox is full":                    "dana",
		"send Dana an email message saying I'm late":        "",
		"send a message to Dana from my gmail":              "",
		"ask Finance what the budget is":                    "",
		"ping google.com":                                   "",
	} {
		if got, _ := messageRecipient(prompt); got != want {
			t.Errorf("%q: %q, want %q", prompt, got, want)
		}
	}
}

func TestAsWritten(t *testing.T) {
	turn := &contactsTurn{said: []string{"tell Dana I'm meeting Kim at José's", "is Omar Reyes around?"}}
	for name, want := range map[string]string{
		"Dana": "Dana", "dana": "Dana", "Dana Kim": "Dana", "José": "José", "Omar Reyes": "", "Priya": "", "": "",
	} {
		if got := turn.asWritten(name); got != want {
			t.Errorf("%q: %q, want %q", name, got, want)
		}
	}
}

func TestRouteMessageRequests(t *testing.T) {
	h, st := newHiredRouteHandler(t, "active")
	addHomeRouteTestAgent(t, st, "Mail Pilot", nil, "Handles the email inbox", []string{"email", "mail"}, nil)
	h.HasHQConnections = func(string, string) bool { return true }
	f := newContactsFixture(t)
	h.MessageRequest = f.handler.MessageRequestOwned
	for _, prompt := range []string{"tell Dana I'm running 10 minutes late", "text Dana I'm late", "message Dana I'm late", "send Dana a message saying I'm late"} {
		route, err := h.RoutePrompt(t.Context(), prompt, homePanelRouteContext())
		if err != nil {
			t.Fatal(err)
		}
		requireConversationRoute(t, route)
	}
	for _, prompt := range []string{"send Dana the invoice", "send Dana an email saying I'm late"} {
		route, err := h.RoutePrompt(t.Context(), prompt, homePanelRouteContext())
		if err != nil || route.MatchedAgent != "Mail Pilot" {
			t.Fatalf("%q went to %+v, %v", prompt, route, err)
		}
	}
}

// Without a connection the person still hears where to make one.
func TestRouteMessageRequestsWithoutAConnection(t *testing.T) {
	h, _ := newHiredRouteHandler(t, "active")
	f := newContactsFixture(t)
	f.contacts.missing = true
	h.MessageRequest = f.handler.MessageRequestOwned
	for _, prompt := range []string{"tell Dana I'm running 10 minutes late", "text Dana I'm late", "message Dana I'm late", "send Dana a message saying I'm late"} {
		route, err := h.RoutePrompt(t.Context(), prompt, homePanelRouteContext())
		if err != nil {
			t.Fatal(err)
		}
		requireConversationRoute(t, route)
	}
}

// Ori's own agents and workspaces are asked, not messaged, whatever Beeper says.
func TestMessageRequestIsNotForOrisOwn(t *testing.T) {
	f := newContactsFixture(t)
	f.contacts.missing = true
	workspaces := workspace.NewInMemoryStore()
	if err := workspaces.Save(&workspace.Workspace{ID: "w1", Name: "Album Launch"}); err != nil {
		t.Fatal(err)
	}
	f.handler.Sources.Agents = stubAgentRoster{{Name: "Research Buddy"}}
	f.handler.Sources.Workspaces = workspaces
	for prompt, want := range map[string]bool{
		"tell Research Buddy to compare these laptops":     false,
		"tell Album Launch that the mix is done":           false,
		"ask Research Buddy to compare these laptops":      false,
		"ask Finance what the budget is":                   false,
		"tell Album I'm late":                              true,
		"tell Dana that Research Buddy compared the lists": true,
	} {
		if got := f.handler.asksForMessage(prompt, nil); got != want {
			t.Errorf("%q: %v", prompt, got)
		}
	}
	f.model.script = []llm.ChatResponse{{Content: "The budget is in the sheet."}}
	if reply := f.say("ask Finance what the budget is", ""); reply.Response != "The budget is in the sheet." {
		t.Fatal(reply.Response)
	}
}

// A message that names someone cannot be settled by an older one.
func TestAsWritten_AnOlderMessageSettlesNothing(t *testing.T) {
	older := "Dana Kim is my sister"
	for said, want := range map[string]string{
		"tell Dana I'm late":       "",
		"ask Dana if she is free":  "",
		"tell her I'm late":        "Kim",
		"tell my sister I'm late":  "Kim",
		"say that I am on the way": "Kim",
	} {
		turn := &contactsTurn{said: []string{said, older}}
		if got := turn.asWritten("Kim"); got != want {
			t.Errorf("%q: %q, want %q", said, got, want)
		}
	}
	turn := &contactsTurn{said: []string{"say I'm late", "tell Dana something", older}}
	if got := turn.asWritten("Kim"); got != "" {
		t.Error(got)
	}
}
