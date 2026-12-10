package chathttp

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

type changingHints struct {
	mockPluginTool
	read, destructive bool
	err               error
}

func (t *changingHints) CurrentReadHints(context.Context) (bool, bool, error) {
	return t.read, t.destructive, t.err
}
func TestChatReadAuthorityUsesCurrentEvidence(t *testing.T) {
	tool := &changingHints{mockPluginTool: mockPluginTool{name: "list_notes"}}
	b := &workspace.MCPBinding{Enabled: true}
	check := func(d, m bool) {
		t.Helper()
		direct, mark := classifyChatTool(t.Context(), b, tool)
		if direct != d || mark != m {
			t.Fatalf("direct=%v mark=%v want %v,%v", direct, mark, d, m)
		}
	}
	check(false, true)
	tool.read = true
	check(true, false)
	tool.read = false
	check(false, true)
	b.DefaultSideEffect = workspace.SideEffectExternal
	check(false, false)
	tool.read = true
	check(true, false)
	tool.destructive = true
	check(false, false)
	b.ToolOverrides = map[string]workspace.SideEffect{"list_notes": workspace.SideEffectRead}
	check(true, false)
	tool.destructive = false
	b.ToolOverrides["list_notes"] = workspace.SideEffectWrite
	check(false, false)
	delete(b.ToolOverrides, "list_notes")
	tool.err = errors.New("unavailable")
	check(false, false)
}

func TestMarkOnlyRunsMatchingCallsAndCanBeAnsweredOnce(t *testing.T) {
	f := newCardFixture(t, "codex", notebookCall(1, "search_notes", `{"title":"a"}`), notebookCall(2, "change_note", `{"title":"b"}`), notebookCall(3, "search_notes", `{"title":"c"}`))
	card := f.ask(t).Card
	if card == nil || card.Calls[0].ReadChoice == "" || card.Calls[0].ReadChoice != card.Calls[2].ReadChoice {
		t.Fatal(card)
	}
	if err := f.h.workspaceStore.Update(f.ws, func(ws *workspace.Workspace) error { ws.Description = "another edit"; return nil }); err != nil {
		t.Fatal(err)
	}
	partial := f.answer(t, card.ID, card.Calls[0].ReadChoice).Card
	if partial == nil || partial.State != "Waiting" || partial.Calls[1].State != "Waiting" || partial.Calls[0].State != "Ran" || partial.Calls[2].State != "Ran" || len(f.log) != 2 {
		t.Fatal(partial, f.log)
	}
	f.answer(t, card.ID, card.Calls[0].ReadChoice)
	f.answer(t, card.ID, "decline")
	if len(f.log) != 2 {
		t.Fatal(f.log)
	}
	ws, err := f.h.workspaceStore.Get(f.ws)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := ws.GetMCPBinding("b1")
	if b.ToolOverrides["search_notes"] != workspace.SideEffectRead || ws.Description != "another edit" || len(b.ChatReadMarks) != 1 {
		t.Fatal("mark did not preserve the workspace")
	}
}
