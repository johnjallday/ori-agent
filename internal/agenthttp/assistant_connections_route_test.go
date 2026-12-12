package agenthttp

import (
	"context"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestUnservedHQActionOffersAnEditableHire(t *testing.T) {
	f, _, _, _ := newHireProposalFixture(t)
	f.handler.HQConnections = inventoryFunc(func(context.Context, string, string) HQInventory { return HQInventory{Servers: []string{"Notebook"}} })
	f.provider.script = []llm.ChatResponse{toolCall("home_workspaces", nil), {Content: "I can't run that, but can offer to help."}}
	response := askHire(f, "run the tests in my repo")
	if response.Confirmation == nil || response.Confirmation.ActionType != HomeActionHireAgent {
		t.Fatalf("no hire offer: %+v", response)
	}
}

func TestRouteHQServersReceiveOnlyUnmatchedPanelActions(t *testing.T) {
	for _, state := range []string{"active", "paused"} {
		h, st := newHiredRouteHandler(t, state)
		ctx := homePanelRouteContext()
		ctx.WorkspaceID = "page"
		enabled := false
		h.HasHQConnections = func(hq, hire string) bool {
			if hq == "page" || hq == "" || hire != "nova-profile" {
				t.Fatal("used page or entry agent grants")
			}
			return enabled
		}
		route := func(q string) *HomeAssistantRouteResponse {
			r, err := h.RoutePrompt(t.Context(), q, ctx)
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		for _, q := range []string{"add oat milk to Groceries", "run the tests in my repo"} {
			enabled = false
			if r := route(q); r.Intent == homeAssistantConversationIntent.Key {
				t.Fatal("changed empty-HQ routing", q)
			}
			enabled = true
			requireConversationRoute(t, route(q))
		}
		requireConversationRoute(t, route("send Dana the invoice"))
		addHomeRouteTestAgent(t, st, "Mail Pilot", nil, "Handles the email inbox", []string{"email", "mail"}, nil)
		if r := route("send Dana the invoice"); r.MatchedAgent != "Mail Pilot" {
			t.Fatal(r)
		}
		for _, q := range []string{"create a workspace for my album", "remember that I prefer mornings", "/clear"} {
			enabled = false
			before := route(q)
			enabled = true
			after := route(q)
			if before.Intent != after.Intent || before.RouteMode != after.RouteMode {
				t.Fatal("lost existing owner", q)
			}
		}
	}
}
