package chathttp

import (
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestRunNotes_LinkWritesNotChatOrInputs(t *testing.T) {
	f := newTurnNotesFixture(t)
	store := f.h.workspaceStore
	err := store.Update(f.ws, func(ws *workspace.Workspace) error {
		return ws.AddTask(workspace.Task{ID: "ticket", WorkspaceID: f.ws, CurrentRunID: "run", LinkedNoteIDs: []string{"input", "note-stock"}})
	})
	if err != nil {
		t.Fatal(err)
	}
	get := func() *workspace.Task {
		ws, err := store.Get(f.ws)
		if err != nil {
			t.Fatal(err)
		}
		task, err := ws.GetTask("ticket")
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	f.p = NewWorkspaceToolProvider(f.store, store, f.ws)
	f.p.SetTaskID("ticket")
	f.save(t, `{"name":"chat","content":"not an output"}`)
	if got := get(); got.RunNotes != nil || len(got.LinkedNoteIDs) != 2 {
		t.Fatalf("chat changed ticket: %+v", got)
	}
	f.p.SetTaskID("")
	f.p.SetRunTaskID("ticket")
	if unbound := f.save(t, `{"name":"copied payload","content":"unbound"}`); unbound["warning"] == nil || len(get().LinkedNoteIDs) != 2 {
		t.Fatal("unbound call linked to copied ticket")
	}
	f.ctx = workspace.WithTicketRun(f.ctx, f.ws, "ticket", "run")
	created := f.save(t, `{"name":"list","content":"tea"}`)
	id := created["id"].(string)
	f.save(t, `{"note_id":"`+id+`","content":"tea and coffee"}`)
	f.save(t, `{"note_id":"note-stock","content":"stock"}`)
	got := get()
	if !slices.Equal(got.LinkedNoteIDs, []string{"input", "note-stock", id}) || len(got.NoteOutputs()) != 2 || got.RunNotes[0].NoteID != id || got.RunNotes[1].NoteID != "note-stock" {
		t.Fatalf("links %v, outputs %+v", got.LinkedNoteIDs, got.RunNotes)
	}
	if _, err := f.p.saveNoteTool().Call(f.ctx, `{"note_id":"absent","content":"not saved"}`); err == nil || get().TicketVersion != got.TicketVersion {
		t.Fatal("failed save changed ticket")
	}
	f.ctx = workspace.WithTicketRun(f.ctx, f.ws, "ticket", "stale")
	result := f.save(t, `{"name":"late","content":"saved once"}`)
	if result["warning"] == nil || result["action"] != "created" || get().TicketVersion != got.TicketVersion {
		t.Fatalf("stale write = %v", result)
	}
	if note, err := f.store.GetNote(f.ctx, result["id"].(string)); err != nil || note.Content != "saved once" {
		t.Fatalf("saved note = %v, %v", note, err)
	}
	service := workspace.NewTicketService(store)
	service.SetNoteLookup(session.NewTicketNoteLookup(f.store))
	if _, err := service.UnlinkNote(f.ctx, f.ws, "ticket", id, got.TicketVersion); err != nil {
		t.Fatal(err)
	}
	if _, err := service.LinkNote(f.ctx, f.ws, "ticket", id, 0); err != nil {
		t.Fatal(err)
	}
	if writes := get().NoteOutputs(); len(writes) != 1 || writes[0].NoteID != "note-stock" {
		t.Fatalf("manual relink restored old attribution: %+v", writes)
	}
}
