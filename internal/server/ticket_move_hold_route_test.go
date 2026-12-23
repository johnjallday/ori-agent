package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The hold is only as real as its wiring: a handler with no evidence reader
// holds nothing and would pass every handler test. This asks the built server's
// own routes about a work folder that is in no backup.
func TestTicketMoveHold_BuiltServerHoldsThePress(t *testing.T) {
	builder := newBuiltTestBuilder(t, "")
	handler := builder.server.Handler()
	store := builder.workspaceStore

	root := filepath.Join(t.TempDir(), "Songs")
	for _, name := range []string{"Song A", "Song B"} {
		if err := os.MkdirAll(filepath.Join(root, name), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music"})
	ws.DirectoryReferences = []workspace.DirectoryReference{{ID: "songs", WorkspaceID: ws.ID, Name: "Songs", Path: root, CreatedAt: time.Now()}}
	ws.SharedData = map[string]any{"primary_directory_id": "songs"}
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	ws, err := store.Get(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	folders := workspace.WorkFolders(store, ws)
	if len(folders) != 1 {
		t.Fatalf("work folders = %+v", folders)
	}
	suggestion := workspace.MissionTaskSuggestion{Title: "Sort the songs", Why: "So they are easy to find."}
	move := workspace.NewTicketMove(&workspace.MissionMove{Groups: []workspace.MoveGroup{{Into: "Done", Items: []string{"Song A", "Song B"}}}}, folders)
	tickets := workspace.NewTicketService(store)
	created, err := tickets.Create(workspace.TicketCreateInput{WorkspaceID: ws.ID, State: workspace.TicketStateBacklog, Title: suggestion.Title,
		Source: workspace.TicketSourceGoalSuggestion, SourceID: "run", Actor: workspace.TicketActorSystem,
		Context: map[string]any{
			workspace.MissionSuggestionContextKey: workspace.MissionSuggestionContext(suggestion, "run"),
			workspace.TicketMoveContextKey:        move.Context(),
		}})
	if err != nil {
		t.Fatal(err)
	}

	ask := func(method, path, body string) (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:1234"
		req.Header.Set("Origin", "http://localhost")
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if strings.Contains(rec.Body.String(), root) {
			t.Fatalf("%s %s carries the folder's path", method, path)
		}
		var answer map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &answer)
		return rec.Code, answer
	}
	moveRoute := "/api/workspaces/" + ws.ID + "/tickets/" + created.ID + "/move"
	held := func(answer map[string]any) bool {
		hold, _ := answer["hold"].(map[string]any)
		sentence, _ := hold["sentence"].(string)
		return hold["held"] == true && strings.HasSuffix(sentence, ".")
	}

	code, view := ask(http.MethodGet, moveRoute+"?review=1", "")
	if code != http.StatusOK || !held(view) {
		t.Fatalf("the move's own read = %d %v", code, view)
	}
	code, list := ask(http.MethodGet, "/api/workspaces/"+ws.ID+"/tickets", "")
	rows, _ := list["tickets"].([]any)
	if code != http.StatusOK || len(rows) != 1 || !held(rows[0].(map[string]any)) {
		t.Fatalf("the list = %d %v", code, list)
	}
	code, one := ask(http.MethodGet, "/api/workspaces/"+ws.ID+"/tickets/"+created.ID, "")
	if code != http.StatusOK || !held(one) {
		t.Fatalf("the ticket = %d %v", code, one)
	}

	review, _ := view["review"].(string)
	if view["runnable"] != true || review == "" {
		// This server cannot run the move for a reason of its own (it is not a
		// Mac), and that reason comes first at the press.
		t.Skipf("the move is not runnable here: %v", view["reason"])
	}
	code, refusal := ask(http.MethodPost, moveRoute, `{"review":"`+review+`"}`)
	if code != http.StatusConflict || refusal["code"] != "move_held" {
		t.Fatalf("the press = %d %v", code, refusal)
	}
	for _, name := range []string{"Song A", "Song B"} {
		if _, err := os.Stat(filepath.Join(root, name)); err != nil {
			t.Fatalf("%s moved: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "Done")); err == nil {
		t.Fatal("a held press made a folder")
	}

	// Going on without a backup, said by a person on the check's own route,
	// lets the same review run.
	check, err := workspace.NewBacklogService(store).AddBackupCheck(ws.ID, "run", workspace.BackupEvidence{OwnFolder: true, Folder: "Songs"}, time.Now())
	if err != nil || check == nil {
		t.Fatalf("AddBackupCheck = %v, %v", check, err)
	}
	if code, _ := ask(http.MethodPost, "/api/workspaces/"+ws.ID+"/tickets/"+check.ID+"/backup-check", `{"how":"own_word"}`); code != http.StatusOK {
		t.Fatalf("own word = %d", code)
	}
	if code, answer := ask(http.MethodPost, moveRoute, `{"review":"`+review+`"}`); code != http.StatusOK || answer["moved"] != float64(2) {
		t.Fatalf("the press after your word = %d %v", code, answer)
	}
}
