package session

import (
	"slices"
	"testing"
)

func TestHQReadReceiptsSurviveRestartOnlyInConversationDisplay(t *testing.T) {
	db, hybrid, chat, owner := assistantContextFixture(t)
	reads := []ServerRead{{"Notebook", "lookup", `{"value":"<script>"}`}, {"Notebook", "list", "{}"}}
	_, err := hybrid.(*hybridStore).AppendHQTurn(t.Context(), chat.ID, owner, "Question", "Reply", nil, reads)
	if err != nil {
		t.Fatal(err)
	}
	restarted := NewHybridStoreWithDB(db, 10)
	display, _, err := restarted.(AssistantConversationDisplayStore).ReadAssistantConversationDisplay(t.Context(), chat.ID, owner)
	if err != nil {
		t.Fatal(err)
	}
	last := display.Messages[len(display.Messages)-1]
	if last.Content != "Reply" || !slices.Equal(last.ServerReads, reads) {
		t.Fatal("missing ordered display receipt")
	}
	snapshot, err := restarted.(AssistantConversationContextStore).ReadAssistantConversationContext(t.Context(), chat.ID, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range snapshot.Recent {
		if len(m.ServerReads) > 0 {
			t.Fatal("receipt replayed")
		}
	}
}
