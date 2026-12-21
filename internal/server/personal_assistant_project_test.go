package server

import (
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/llm"
)

const projectPrompt = "Help me plan Duck Dinner. I'd like to serve duck breast with cherry sauce, roast potatoes, glazed carrots, braised cabbage, a green salad, homemade rolls and a pear tart. I need recipes and a shopping list that covers all seven dishes. I haven't settled the date, how many people are coming or whether anyone has dietary restrictions."

func projectCall(continuation bool) llm.ChatResponse {
	return readerCall("assistant_propose_project", map[string]any{"workspace_name": "Duck Dinner", "brief": "Plan a dinner with recipes and a shopping list.", "recap": "Seven dishes, with the date and headcount still open.", "continuation": continuation})
}

func projectAction(t *testing.T, f *workspaceReaderFixture, card map[string]any, action string, changes map[string]any) (int, map[string]any) {
	t.Helper()
	input := map[string]any{"conversation_id": card["conversation_id"], "revision": card["revision"]}
	for k, v := range changes {
		input[k] = v
	}
	return f.call(t, http.MethodPost, "/api/personal-assistant/projects/"+card["id"].(string)+"/"+action, input)
}

func TestAssistantProjectReview(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	before := len(f.builder.workspaceFileStore.CachedWorkspaces())
	f.provider.script = []llm.ChatResponse{projectCall(false), {Content: "Rest it for about five minutes."}}
	reply := f.ask(t, "", projectPrompt)
	card, ok := reply["project"].(map[string]any)
	if !ok || card["name"] != "Duck Dinner" || card["manager"] != "Duck Dinner Manager" || card["model"] != "sonnet" || card["provider"] != "claude_code" || reply["confirmation"] != nil || !strings.Contains(reply["response"].(string), "Seven dishes") {
		t.Fatal(reply)
	}
	assertNoPanelExecutionAuthority(t, f.provider.requests[0])
	id := card["conversation_id"].(string)
	changes := map[string]any{"name": "Harvest Supper", "brief": "Only the shopping list.\nKeep it seasonal."}
	status, edited := projectAction(t, f, card, "change", changes)
	if status != 200 || edited["revision"] == card["revision"] || edited["manager"] != "Harvest Supper Manager" || edited["brief"] != "Only the shopping list. Keep it seasonal." {
		t.Fatal(status, edited)
	}
	if status, _ := projectAction(t, f, card, "change", changes); status != 409 {
		t.Fatal("stale revision accepted", status)
	}
	stored := reloadedConversation(t, f.draftServerFixture, id)["projects"].([]any)
	if len(stored) != 1 || stored[0].(map[string]any)["revision"] != edited["revision"] {
		t.Fatal(stored)
	}
	ordinary := f.ask(t, id, "How long do I rest duck breast?")
	if ordinary["project"] != nil || ordinary["confirmation"] != nil || !strings.Contains(ordinary["response"].(string), "five minutes") {
		t.Fatal(ordinary)
	}
	for _, tool := range f.provider.requests[1].Tools {
		if tool.Name == "assistant_propose_project" {
			t.Fatal("offered a project on a standalone question")
		}
	}
	if status, _ := projectAction(t, f, edited, "change", changes); status != 409 {
		t.Fatal("old message accepted", status)
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before {
		t.Fatal("review created a workspace")
	}
}

func TestAssistantProjectClarification(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{readerCall("assistant_propose_project", map[string]any{"question": "What would you like to plan?"}), projectCall(true)}
	question := f.ask(t, "", "Help me plan a project.")
	if question["project"] != nil || question["response"] != "What would you like to plan?" {
		t.Fatal(question)
	}
	id := question["conversation"].(map[string]any)["id"].(string)
	reply := f.ask(t, id, projectPrompt)
	if reply["project"] == nil {
		t.Fatal(reply)
	}
}

func TestAssistantProjectDoesNotRequireOptionalDetails(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	f.provider.script = []llm.ChatResponse{{Content: "How many guests?"}, readerCall("assistant_propose_project", map[string]any{"question": "What date?"})}
	for range f.provider.script {
		reply := f.ask(t, "", projectPrompt)
		card, ok := reply["project"].(map[string]any)
		if !ok || card["name"] != "Duck Dinner" || strings.Contains(reply["response"].(string), "?") {
			t.Fatal(reply)
		}
	}
}

func TestAssistantProjectWithoutModel(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	if err := f.builder.configManager.SetSystemModel("", ""); err != nil {
		t.Fatal(err)
	}
	reply := f.ask(t, "", projectPrompt)
	card, ok := reply["project"].(map[string]any)
	if !ok || card["model"] != "" || card["provider"] != "" || card["name"] != "Duck Dinner" || utf8.RuneCountInString(card["brief"].(string)) > 300 || len(f.provider.requests) != 0 {
		t.Fatal(reply)
	}
}
