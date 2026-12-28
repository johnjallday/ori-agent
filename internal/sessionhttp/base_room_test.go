package sessionhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
)

func changeRoom(t *testing.T, h *Handler, id, data string, want int) {
	t.Helper()
	w := httptest.NewRecorder()
	h.UpdateBaseRoom(w, assistantProgramRequest(http.MethodPost, "/collected/room", id, data))
	if w.Code != want {
		t.Fatalf("room change %s: %d %s", data, w.Code, w.Body)
	}
}

func TestBaseRoomPrivateResourcesAndFocus(t *testing.T) {
	h, base := newInterestBase(t)
	read := func(look string, pinned, total int) {
		t.Helper()
		w := httptest.NewRecorder()
		h.ListMusicCollected(w, assistantProgramRequest(http.MethodGet, "/collected?room=1", base.ID, ""))
		var view struct {
			Appearance string
			Items      []roomItem
		}
		if json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Appearance != look || len(view.Items) != total || strings.Contains(w.Body.String(), "private content") {
			t.Fatalf("unexpected index %d %s", w.Code, w.Body)
		}
		count := 0
		for _, it := range view.Items {
			if it.Pinned {
				count++
			}
		}
		if count != pinned {
			t.Fatalf("pinned %d, want %d", count, pinned)
		}
	}
	read("study", 0, 0)
	var ids []string
	for i := 0; i < 28; i++ {
		id := uuid.NewString()
		ids = append(ids, id)
		draft := map[string]string{"id": id, "kind": "resource", "title": fmt.Sprint("Resource ", i), "text": "private content"}
		for range 2 {
			if code, item, _ := postCollected(t, h, base.ID, draft); code != 200 || item.Kind != "resource" || item.Version == "" {
				t.Fatalf("save %d %+v", code, item)
			}
		}
	}
	before := listCollected(t, h, base.ID, "offset=25")
	pin := func(id string, on bool) string { return fmt.Sprintf(`{"note_id":%q,"pinned":%t}`, id, on) }
	for _, id := range ids[:2] {
		for range 2 {
			changeRoom(t, h, base.ID, pin(id, true), 200)
		}
	}
	read("study", 2, 28)
	changeRoom(t, h, base.ID, `{"appearance":"travel"}`, 200)
	read("travel", 2, 28)
	if after := listCollected(t, h, base.ID, "offset=25"); len(before.Items) != 3 || after.Items[1].Version != before.Items[1].Version {
		t.Fatal("pinning rewrote a note")
	}
	for range 2 {
		changeRoom(t, h, base.ID, pin(ids[0], false), 200)
	}
	read("travel", 1, 28)
	notes, err := h.store.ListNotesByWorkspace(t.Context(), base.ID)
	if err != nil || len(session.NotesForAgents(notes)) != 0 {
		t.Fatal("resources were exposed to assistants")
	}
	if err := h.store.DeleteNote(t.Context(), ids[1]); err != nil {
		t.Fatal(err)
	}
	read("travel", 0, 27)
	changeRoom(t, h, base.ID, pin(ids[1], true), 404)
}

func TestBaseRoomRejectsUnrelatedAndAmbiguousChanges(t *testing.T) {
	h, base := newInterestBase(t)
	ordinary, err := h.createFromTemplate(t.Context(), createWorkspaceRequest{Name: "Photo", Kind: "group", UnstaffedGroup: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, data := range []string{`{}`, `{"appearance":"studio"}`, `{"appearance":"study","note_id":"x","pinned":false}`, `{"appearance":"study","appearance":"travel"}`, `{"note_id":"x"}`, `{"pinned":true,"note_id":"x","owner":"local"}`} {
		changeRoom(t, h, base.ID, data, 400)
	}
	_, idea, _ := postCollected(t, h, base.ID, map[string]string{"id": uuid.NewString(), "kind": "idea", "title": "Private"})
	changeRoom(t, h, base.ID, fmt.Sprintf(`{"note_id":%q,"pinned":true}`, idea.ID), 404)
	other := &session.WorkspaceNote{ID: uuid.NewString(), WorkspaceID: ordinary, Name: "Other", Tags: []string{session.NoteTagBaseResource}}
	if err := h.store.CreateNote(t.Context(), other); err != nil {
		t.Fatal(err)
	}
	changeRoom(t, h, base.ID, fmt.Sprintf(`{"note_id":%q,"pinned":true}`, other.ID), 404)
	look := `{"appearance":"travel"}`
	changeRoom(t, h, ordinary, look, 404)
	h.currentUserID = func(context.Context) (string, error) { return "other", nil }
	changeRoom(t, h, base.ID, look, 404)
	w := httptest.NewRecorder()
	h.ListMusicCollected(w, assistantProgramRequest(http.MethodGet, "/collected?room=1", base.ID, ""))
	if w.Code != 404 || strings.Contains(w.Body.String(), "Private") {
		t.Fatal("foreign index read")
	}
	music, _, station := collectedBase(t)
	changeRoom(t, music, station.ID, look, 404)
	if code, _, _ := postCollected(t, music, station.ID, map[string]string{"id": uuid.NewString(), "title": "Other", "kind": "resource"}); code != 400 {
		t.Fatal("Music saved study resource")
	}
}

func TestBaseRoomSectionTotalsAndOffsets(t *testing.T) {
	h, base := newInterestBase(t)
	for i := 0; i < 28; i++ {
		kind := "resource"
		if i == 0 {
			kind = "idea"
		}
		code, _, _ := postCollected(t, h, base.ID, map[string]string{
			"id": uuid.NewString(), "kind": kind, "title": fmt.Sprintf("%s %d", kind, i),
		})
		if code != 200 {
			t.Fatalf("save %d returned %d", i, code)
		}
	}
	board := listCollected(t, h, base.ID, "section=board")
	shelf := listCollected(t, h, base.ID, "section=shelf&offset=25")
	if board.Total != 1 || len(board.Items) != 1 || board.Items[0].Kind != "idea" || board.NextOffset != 0 {
		t.Fatalf("wrong board %+v", board)
	}
	if shelf.Total != 27 || len(shelf.Items) != 2 || shelf.Items[1].Kind != "resource" {
		t.Fatalf("wrong shelf %+v", shelf)
	}
	if all := listCollected(t, h, base.ID, ""); all.Total != 28 {
		t.Fatalf("project review lost material %+v", all)
	}
}

func TestBaseRoomDeleteChecksTheReviewedNote(t *testing.T) {
	h, base := newInterestBase(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	id := uuid.NewString()
	if code, _, _ := postCollected(t, h, base.ID, map[string]string{"id": id, "kind": "idea", "title": "Read", "text": "First"}); code != 200 {
		t.Fatal(code)
	}
	review := func() string {
		w := httptest.NewRecorder()
		h.ListMusicCollected(w, assistantProgramRequest(http.MethodGet, "/collected?room=1", base.ID, ""))
		var data struct{ Items []roomItem }
		if json.Unmarshal(w.Body.Bytes(), &data) != nil || len(data.Items) != 1 || data.Items[0].DeleteReview == "" {
			t.Fatalf("review: %s", w.Body.String())
		}
		return data.Items[0].DeleteReview
	}
	remove := func(proof string, want int) {
		w := httptest.NewRecorder()
		r := assistantProgramRequest(http.MethodPost, "/collected/room", base.ID, fmt.Sprintf(`{"note_id":%q,"delete_review":%q}`, id, proof))
		r.RemoteAddr = "127.0.0.1:2222"
		h.UpdateBaseRoom(w, r)
		if w.Code != want {
			t.Fatalf("delete: %d %s", w.Code, w.Body.String())
		}
	}
	old := review()
	n, err := h.store.GetNote(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	n.Content = "Edited"
	n.UpdatedAt = n.UpdatedAt.Add(time.Second)
	if err = h.store.UpdateNote(t.Context(), n); err != nil {
		t.Fatal(err)
	}
	remove(old, 409)
	fresh := review()
	other, err := h.createFromTemplate(t.Context(), createWorkspaceRequest{Name: "Elsewhere", Kind: "group", UnstaffedGroup: true})
	if err != nil {
		t.Fatal(err)
	}
	n.WorkspaceID = other
	if err = h.store.UpdateNote(t.Context(), n); err != nil {
		t.Fatal(err)
	}
	remove(fresh, 409)
	moved, err := h.store.GetNote(t.Context(), id)
	if err != nil || moved.WorkspaceID != other || moved.Content != "Edited" {
		t.Fatal("lost moved note")
	}
	n.WorkspaceID = base.ID
	if err = h.store.UpdateNote(t.Context(), n); err != nil {
		t.Fatal(err)
	}
	remove(review(), 200)
	remove(fresh, 409)
}
