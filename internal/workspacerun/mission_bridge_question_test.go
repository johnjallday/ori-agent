package workspacerun

import (
	"context"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

const twoQuestions = `{"items": [
	{"kind": "task", "title": "Sort by year or by artist?", "why": "w", "choices": ["By year", "By artist"], "move": {"moves": [{"into": "2024", "items": ["A"]}]}},
	{"kind": "task", "title": "Which songs are done?", "why": "w", "choices": ["All", "Some", "None", "Ask me later"]},
	{"kind": "task", "title": "List the songs", "why": "w", "choices": ["Only one"]}]}`

func questionTickets(ws *workspace.Workspace) map[string]workspace.Ticket {
	out := map[string]workspace.Ticket{}
	for i := range ws.Tasks {
		ticket := workspace.NewTicket(&ws.Tasks[i], ws.ID, ws.Name)
		out[ticket.Title] = ticket
	}
	return out
}

// A suggestion with choices is stored as a question, without its move. It waits
// like any suggestion, and the same answer again adds nothing.
func TestMissionBridge_StoresAQuestion(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := makeMissionWorkspace(t, wsStore)
	evidence := workspace.BackupEvidence{}
	bridge, _ := bridgeWithRunner(t, wsStore, twoQuestions, &evidence)
	for run := 0; run < 2; run++ {
		if _, err := bridge.TriggerMissionRun(context.Background(), ws.ID, 2+run); err != nil {
			t.Fatal(err)
		}
		fresh, _ := wsStore.Get(ws.ID)
		tickets := questionTickets(fresh)
		sort, done, list := tickets["Sort by year or by artist?"], tickets["Which songs are done?"], tickets["List the songs"]
		if len(fresh.Tasks) != 3 || fresh.WaitingSuggestions() != 3 {
			t.Fatalf("tickets = %d, waiting = %d", len(fresh.Tasks), fresh.WaitingSuggestions())
		}
		if sort.Question == nil || len(sort.Question.Choices) != 2 || sort.Kind != workspace.TicketKindList || sort.Move != nil || sort.Suggestion.DetailsEdited {
			t.Fatalf("question = %+v", sort)
		}
		if done.Question == nil || len(done.Question.Choices) != 4 || list.Question != nil || list.Kind != workspace.TicketKindList {
			t.Fatalf("tickets = %+v", tickets)
		}
	}
}
