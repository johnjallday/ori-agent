package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestMusicAdviceOnlySendsApprovedEvidenceToCurrentManager(t *testing.T) {
	h, store, home := collectedBase(t)
	scope := musicScope(home)
	const manager = "My manager"
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		ws.AgentInstances = []workspace.AgentInstance{{ID: "one", Name: manager, RoleID: "manager"}}
		s := ws.GetAssistantProgramState()
		s.Declaration = &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{{ID: "manager", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true}}}
		s.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{{AgentInstanceID: "one", AgentName: manager, RoleID: "manager"}}}
		ws.SetAssistantProgramState(s)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveWorkspaceAgent(home.ID, manager, &agent.Agent{}); err != nil {
		t.Fatal(err)
	}
	star := func(value bool) {
		t.Helper()
		if err := h.assistantLibraryStore().SetStar(scope, "alpha", value); err != nil {
			t.Fatal(err)
		}
	}
	star(true)
	_, item, _ := postCollected(t, h, home.ID, map[string]string{"id": uuid.NewString(), "title": "Bus", "kind": "idea", "text": "Quiet opening"})
	if code, _, _ := postCollected(t, h, home.ID, map[string]string{"id": uuid.NewString(), "title": "Secret", "kind": "reference", "address": "https://example.org/secret"}); code != 200 {
		t.Fatal(code)
	}
	home, _ = store.Get(home.ID)
	without, _ := h.adviceOptions(scope, home)
	if len(without.Songs) != 1 || without.Version != "" {
		t.Fatal("manual option lost")
	}
	calls := 0
	pin := "endpoint"
	reply := `{"song":1,"reason":"Try alpha with the quiet opening."}`
	var during func()
	h.SetMusicAdviceModel(func(a projectlibrary.ManagerAuthority) (MusicAdviceModel, bool) {
		if a.AgentName != manager || a.AgentInstanceID != "one" || a.HomeID != home.ID {
			t.Fatal(a)
		}
		return MusicAdviceModel{Provider: "local", Model: "selected", Pin: pin, Ask: func(_ context.Context, system, payload string, _ int) (string, error) {
			calls++
			if system != advicePrompt || payload != `{"direction":"finish","songs":["alpha"],"material":[{"title":"Bus","text":"Quiet opening"}]}` {
				t.Fatalf("unexpected disclosure %q", payload)
			}
			if during != nil {
				during()
			}
			return reply, nil
		}}, true
	})
	offer, _ := h.adviceOptions(scope, home)
	if offer.Version == "" || offer.Manager != manager || calls != 0 {
		t.Fatalf("offer %+v", offer)
	}
	in := adviceRequest{Version: offer.Version, Direction: "finish", Songs: []musicItemRef{offer.Songs[0].musicItemRef}, Material: []musicItemRef{{item.ID, item.Version}}}
	ask := func(input adviceRequest, status int, expected int) {
		t.Helper()
		data, _ := json.Marshal(input)
		w := httptest.NewRecorder()
		h.AskMusicAdvice(w, assistantProgramRequest(http.MethodPost, "/project/advise", home.ID, string(data)))
		if w.Code != status || calls != expected || (status == 200 && !strings.Contains(w.Body.String(), `"id":"alpha"`)) {
			t.Fatalf("%d (%d sends) %s", w.Code, calls, w.Body)
		}
	}
	before, _ := store.List()
	ask(in, 200, 1)
	pin = "changed"
	ask(in, 409, 1)
	pin = "endpoint"
	bad := in
	bad.Material = []musicItemRef{{item.ID, "old"}}
	ask(bad, 409, 1)
	bad = in
	bad.Songs = []musicItemRef{{"gone", in.Songs[0].Version}}
	ask(bad, 409, 1)
	bad = in
	bad.Direction = "run a tool"
	ask(bad, 409, 1)
	reply = `{"song":2,"reason":"unoffered"}`
	ask(in, 502, 2)
	during = func() { star(false) }
	reply = `{"song":1,"reason":"Now stale"}`
	ask(in, 409, 3)
	ask(in, 409, 3)
	star(true)
	ask(in, 409, 3)
	offer, _ = h.adviceOptions(scope, home)
	in.Songs[0] = offer.Songs[0].musicItemRef
	if err := store.Update(home.ID, func(ws *workspace.Workspace) error {
		ws.AgentInstances = nil
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ask(in, 409, 3)
	after, _ := store.List()
	if len(before) != len(after) {
		t.Fatal("advice created a workspace")
	}
}

func TestMusicAdviceRejectsInvalidAndActionableAnswers(t *testing.T) {
	if index, _, ok := parseAdvice("```json\n{\"song\":2,\"reason\":\"Try this opening.\"}\n```", 2); !ok || index != 1 {
		t.Fatal("one fenced JSON answer")
	}
	for _, text := range []string{`{}`, `{"song":1,"reason":" "}`, `{"song":1,"reason":"ok","create":true}`, `{"song":1,"reason":"Go to https://example.org"}`, `{"song":1,"reason":"okay"} {}`, `{"song":0,"reason":"ok"}`, `{"song":1,"reason":"` + strings.Repeat("x", 281) + `"}`} {
		if _, _, ok := parseAdvice(text, 2); ok {
			t.Fatal(text)
		}
	}
}
