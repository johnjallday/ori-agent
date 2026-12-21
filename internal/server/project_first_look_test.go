package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/types"
)

const firstLookReply = `{"summary":"Seven dishes.","questions":"When, how many and any dietary restrictions?","notes":["Recipes","Shopping list"]}`

type firstLookFixture struct {
	*workspaceReaderFixture
	id, note, pin string
	calls         atomic.Int32
	send          func(string, string) (string, error)
}

func newFirstLook(t *testing.T) *firstLookFixture {
	t.Helper()
	f := &firstLookFixture{workspaceReaderFixture: newWorkspaceReaderFixture(t), pin: "test-pin"}
	f.builder.sessionHandler.SetProjectPlanner(func(name string, s types.Settings, limit int) sessionhttp.WelcomePlanner {
		if name != "Duck Dinner Manager" || s.Model != "sonnet" || s.Provider != "claude_code" {
			return sessionhttp.WelcomePlanner{}
		}
		return sessionhttp.WelcomePlanner{Pin: f.pin, Provider: "test destination", Model: s.Model, Send: func(_ context.Context, system, payload string) (string, error) {
			f.calls.Add(1)
			return f.send(system, payload)
		}}
	})
	f.provider.script = []llm.ChatResponse{projectCall(false)}
	card := f.ask(t, "", projectPrompt)["project"].(map[string]any)
	status, saved := projectAction(t, f.workspaceReaderFixture, card, "setup", nil)
	if status != 200 || card["destination"] != "test destination" {
		t.Fatal(status, saved)
	}
	f.note = card["id"].(string)
	f.id = saved["result"].(map[string]any)["workspace_id"].(string)
	f.send = func(_, _ string) (string, error) { return firstLookReply, nil }
	return f
}

func (f *firstLookFixture) look(method, path, body string) (int, map[string]any) {
	r := httptest.NewRequest(method, "http://localhost/api/workspaces/"+f.id+"/first-look"+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	var view map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &view)
	return w.Code, view
}

func TestProjectFirstLookWaitsForSetup(t *testing.T) {
	f := newFirstLook(t)
	for _, saved := range []bool{false, true} {
		if _, err := f.builder.sessionStore.DB().ExecContext(t.Context(), `UPDATE assistant_project_offers SET note_saved=? WHERE id=?`, saved, f.note); err != nil {
			t.Fatal(err)
		}
		status, view := f.look("POST", "/open", "")
		if status != 200 || (!saved && (view["state"] != "setup" || f.calls.Load() != 0)) || (saved && (view["state"] != "offered" || f.calls.Load() != 1)) {
			t.Fatal(status, view, f.calls.Load())
		}
	}
}

func TestProjectFirstLookCompetingOpens(t *testing.T) {
	f := newFirstLook(t)
	if status, view := f.look("GET", "", ""); status != 200 || view["state"] != "" || f.calls.Load() != 0 {
		t.Fatal(status, view, f.calls.Load())
	}
	entered, release := make(chan string, 1), make(chan struct{})
	f.send = func(_, payload string) (string, error) {
		entered <- payload
		<-release
		return firstLookReply, nil
	}
	result := make(chan map[string]any, 1)
	go func() {
		_, view := f.look("POST", "/open", "")
		result <- view
	}()
	select {
	case payload := <-entered:
		var texts map[string]string
		if json.Unmarshal([]byte(payload), &texts) != nil || len(texts) != 2 || texts["project_description"] != projectPrompt || texts["goal"] != "Plan a dinner with recipes and a shopping list." {
			t.Error(payload)
		}
	case view := <-result:
		t.Fatal("opening failed", view)
	}
	status, competing := f.look("POST", "/open", "")
	close(release)
	first := <-result
	_, replay := f.look("POST", "/open", "")
	if status != 200 || competing["state"] != "reading" || first["state"] != "offered" || first["manager"] != "Duck Dinner Manager" || len(first["notes"].([]any)) != 2 || replay["revision"] != first["revision"] || f.calls.Load() != 1 {
		t.Fatal(status, competing, first, replay, f.calls.Load())
	}
	f.checkQuiet(t)
}

func (f *firstLookFixture) checkQuiet(t *testing.T) {
	t.Helper()
	ws, err := f.builder.workspaceStore.Get(f.id)
	notes, noteErr := f.builder.sessionStore.ListNotesByWorkspace(t.Context(), f.id)
	if err != nil || noteErr != nil || ws.GoalFirstRunPending || len(ws.Tasks) != 0 || len(notes) != 1 || notes[0].ID != f.note {
		t.Fatal("unexpected work", err, noteErr, notes)
	}
}

func TestProjectFirstLookFailsClosed(t *testing.T) {
	for _, mode := range []string{"destination", "note", "owner", "malformed", "foreign"} {
		t.Run(mode, func(t *testing.T) {
			f := newFirstLook(t)
			want := int32(0)
			switch mode {
			case "destination":
				f.pin = "changed"
			case "note":
				if _, err := f.builder.sessionStore.DB().ExecContext(t.Context(), `UPDATE workspace_notes SET content='substitute' WHERE id=?`, f.note); err != nil {
					t.Fatal(err)
				}
			case "owner":
				if _, err := f.builder.sessionStore.DB().ExecContext(t.Context(), `UPDATE personal_assistant_state SET state_version=state_version+1`); err != nil {
					t.Fatal(err)
				}
			case "malformed":
				want = 1
				f.send = func(_, _ string) (string, error) {
					return strings.Replace(firstLookReply, "Shopping list", " recipes ", 1), nil
				}
			case "foreign":
				if status, _ := f.call(t, http.MethodPost, "/api/workspaces/"+f.id+"/first-look/open", nil); status != 403 {
					t.Fatal(status)
				}
				return
			}
			for range 2 {
				status, view := f.look("POST", "/open", "")
				if status != 404 && (status != 200 || view["state"] != "unavailable") || view["notes"] != nil || f.calls.Load() != want {
					t.Fatal(status, view, f.calls.Load())
				}
				f.pin = "test-pin"
			}
			f.checkQuiet(t)
		})
	}
}
