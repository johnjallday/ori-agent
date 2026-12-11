package server

import "testing"

func TestUnattendedFactoryDoesNotOfferChatSetup(t *testing.T) {
	b, _ := newDailyBriefTestServer(t)
	factory := b.buildWorkspaceToolFactory()
	if factory == nil {
		t.Fatal("missing workspace tool factory")
	}
	for _, tool := range factory("example", "Ava", "ticket-1") {
		if tool.Definition().Name == "workspace_manage_mcp" {
			t.Fatal("background runs cannot show approval cards")
		}
	}
}
