package sessionhttp

import (
	"net/http"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
)

// defaultModelSaves records what a role Create asked to save as Ori's default
// model, and can refuse it.
type defaultModelSaves struct {
	saved  []string
	refuse error
}

func (d *defaultModelSaves) save(provider, model, effort string) error {
	if d.refuse != nil {
		return d.refuse
	}
	d.saved = append(d.saved, provider+"/"+model+"/"+effort)
	return nil
}

func newRoleDefaultModelEnv(t *testing.T) (*hireLookEnv, *defaultModelSaves) {
	t.Helper()
	env := newHireLookEnv(t)
	saves := &defaultModelSaves{}
	env.h.SetHireDefaultModel(saves.save)
	return env, saves
}

// hire-asks-for-model: the dialog asked for the model because Ori had none,
// so the one chosen becomes the default, then the agent is hired on it and
// its look starts.
func TestPutWorkspaceRole_AModelChosenWithNoDefaultIsSavedBeforeTheHire(t *testing.T) {
	env, saves := newRoleDefaultModelEnv(t)
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","provider":"claude","model":"claude-sonnet-5-5","look":true,"save_default_model":true}`, true)
	if code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	if len(saves.saved) != 1 || saves.saved[0] != "claude/claude-sonnet-5-5/" {
		t.Fatalf("saved = %v", saves.saved)
	}
	agent, ok := env.h.agentStore.GetAgent("Album Manager")
	if !ok || agent.Settings.Model != "claude-sonnet-5-5" || agent.Settings.Provider != "claude" {
		t.Fatalf("agent = %+v", agent)
	}
	if out["looks_started"] != float64(2) {
		t.Fatalf("response = %v", out)
	}
}

// A model that cannot be saved as the default hires nothing: no agent, no
// role, no look.
func TestPutWorkspaceRole_ADefaultThatCannotBeSavedHiresNothing(t *testing.T) {
	env, saves := newRoleDefaultModelEnv(t)
	saves.refuse = &HireDefaultModelRefusal{Status: http.StatusBadRequest, Code: "agent_model_unavailable",
		Message: "Gemini is not available here, so nothing was hired. Choose another model, or connect it in Settings."}
	code, out := env.hire(t, `{"mode":"create","name":"Album Manager","provider":"gemini","model":"gemini-x","look":true,"save_default_model":true}`, true)
	if code != http.StatusBadRequest || out["code"] != "agent_model_unavailable" ||
		!strings.HasPrefix(out["message"].(string), "Gemini is not available here") {
		t.Fatalf("hire = %d %v", code, out)
	}
	if _, ok := env.h.agentStore.GetAgent("Album Manager"); ok {
		t.Fatal("an agent was created after the default could not be saved")
	}
	ws, _ := env.h.workspaceTaskStore.Get("album")
	if ws.EntryAgentName() != "" || len(env.records()) != 0 {
		t.Fatalf("lead %q, looks %v", ws.EntryAgentName(), env.records())
	}
	// Any other failure is still a refusal that hires nothing.
	saves.refuse = errFake("disk full")
	if code, _ := env.hire(t, `{"mode":"create","name":"Album Manager","provider":"claude","model":"claude-sonnet-5-5","save_default_model":true}`, true); code != http.StatusInternalServerError {
		t.Fatalf("hire = %d", code)
	}
	if _, ok := env.h.agentStore.GetAgent("Album Manager"); ok {
		t.Fatal("an agent was created after the default could not be saved")
	}
}

// Only a Create that says the dialog asked saves anything; an assigned agent
// keeps its own model; a name the fill would refuse saves nothing first.
func TestPutWorkspaceRole_OnlyAnAskingCreateSavesTheDefault(t *testing.T) {
	env, saves := newRoleDefaultModelEnv(t)
	if code, out := env.hire(t, `{"mode":"create","name":"Album Manager","provider":"claude","model":"claude-sonnet-5-5"}`, true); code != http.StatusOK {
		t.Fatalf("hire = %d %v", code, out)
	}
	if len(saves.saved) != 0 {
		t.Fatalf("a hire that did not ask saved %v", saves.saved)
	}

	other, otherSaves := newRoleDefaultModelEnv(t)
	if err := other.h.agentStore.CreateAgent("Atlas", &store.CreateAgentConfig{Role: types.RoleOrchestrator}); err != nil {
		t.Fatal(err)
	}
	code, out := other.hire(t, `{"mode":"create","name":"Atlas","provider":"claude","model":"claude-sonnet-5-5","save_default_model":true}`, true)
	if code != http.StatusConflict || !strings.Contains(out["message"].(string), `you already have an agent named "Atlas"`) {
		t.Fatalf("name clash = %d %v", code, out)
	}
	if code, out := other.hire(t, `{"mode":"assign","name":"Atlas","save_default_model":true}`, true); code != http.StatusOK {
		t.Fatalf("assign = %d %v", code, out)
	}
	if len(otherSaves.saved) != 0 {
		t.Fatalf("saved %v for a name clash or an assigned agent", otherSaves.saved)
	}
}

type errFake string

func (e errFake) Error() string { return string(e) }
