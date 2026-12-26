package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func welcomeFixture(t *testing.T) (*Handler, string, welcomeReview) {
	t.Helper()
	return welcomeInterestFixture(t, "")
}

func welcomeInterestFixture(t *testing.T, interest string) (*Handler, string, welcomeReview) {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	id, digest := reviewCreationOperation(t, h, map[string]any{
		"name": "Album Release", "discovery_interest": interest, "entry_point": "new_workspace", "blank": true, "create_template_agents": false,
		"team_intent": map[string]any{"version": 1, "mode": "agentless", "plan_revision": h.buildTemplateAgentPlan(h.blankWorkspaceTemplate("Album Release")).Revision}, "role_staffing": []string{},
	})
	w, created := creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	h.SetJourneyModels(func(context.Context) []folderagent.HireModel {
		return []folderagent.HireModel{{Provider: "test", Model: "ready"}}
	})
	h.workspaceBuild = &WorkspaceBuildDeps{ModelAvailable: func(provider, model string) bool { return provider == "test" && model == "ready" }}
	return h, created["folder"].(map[string]any)["id"].(string), welcomeReview{RequestID: uuid.NewString(), Operation: id, Digest: digest, Choice: roleStaffingInput{Mode: "create", Name: "Milo", Provider: "test", Model: "ready"}}
}

func managerRequest(t *testing.T, h *Handler, id string, v welcomeReview, want int) {
	t.Helper()
	body, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/", bytes.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("workspaceID", id)
	w := httptest.NewRecorder()
	h.WelcomeManager(w, r)
	if w.Code != want {
		t.Fatalf("manager: %d want %d: %s", w.Code, want, w.Body)
	}
}

func TestWelcomeInviteRequiresTheSameOpenTicketAndKeepsItIdle(t *testing.T) {
	h, id, review := welcomeFixture(t)
	managerRequest(t, h, id, review, 200)
	service := workspace.NewTicketService(h.workspaceTaskStore)
	ticket := captureWelcomeTicket(t, h, id, review, "Pitch college radio stations", "promotion", 201)
	if replay := captureWelcomeTicket(t, h, id, review, ticket.Title, "promotion", 200); replay.ID != ticket.ID {
		t.Fatal("lost reply duplicated a ticket")
	}
	offer := specialistOffer{Manager: "Milo", Ticket: ticket.ID, Version: ticket.Version, Title: ticket.Title, Specialist: "promotion", welcomeSpecialty: welcomeSpecialists["promotion"]}
	review.Choice.Name = "June"
	invite := func(want int) {
		t.Helper()
		body, err := json.Marshal(map[string]any{"request_id": uuid.NewString(), "choice": review.Choice, "operation": review.Operation, "digest": review.Digest, "offer": offer})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/", bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.SetPathValue("workspaceID", id)
		w := httptest.NewRecorder()
		h.WelcomeSpecialist(w, r)
		if w.Code != want {
			t.Fatalf("invite: %d want %d %s", w.Code, want, w.Body)
		}
	}
	offer.Specialist = "design"
	invite(409)
	offer.Specialist = "promotion"
	offer.Version++
	invite(409)
	offer.Version--
	offer.Title = "Draft publicity"
	invite(409)
	if _, exists := h.agentStore.GetAgent("June"); exists {
		t.Fatal("stale offer created an agent")
	}
	offer.Title = ticket.Title
	invite(200)
	invite(409)
	saved, err := service.Get(id, ticket.ID)
	if err != nil || saved.Assignee != "June" || saved.Version != ticket.Version+1 || !saved.AwaitingExecutionIntent || saved.State != workspace.TicketStateReady || saved.ScheduleEnabled {
		t.Fatalf("unexpected ticket: %+v %v", saved, err)
	}
	current, err := h.workspaceTaskStore.Get(id)
	if err != nil || len(current.AgentInstances) != 2 || current.EntryAgentName() != "Milo" || len(current.Tasks) != 1 || len(current.ScheduledTasks) != 0 {
		t.Fatal("unexpected workspace changes")
	}
}

func TestWelcomeRejectsPrivateUnavailableAndCollidingProfiles(t *testing.T) {
	h, id, v := welcomeFixture(t)
	v.Choice.Name = "Milo James"
	managerRequest(t, h, id, v, 200)
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || availableSpecialistName(ws, "Milo-James") {
		t.Fatal("allowed a snapshot collision")
	}
	for _, name := range []string{"Offline", "Private"} {
		if err := h.agentStore.CreateAgent(name, &store.CreateAgentConfig{LLMProvider: "test", Model: "ready"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := h.agentStore.UpdateAgent("Private", func(a *agent.Agent) error { a.Settings.APIKey = "synthetic"; return nil }); err != nil {
		t.Fatal(err)
	}
	snapshot := store.ReadStaffingSnapshot(t.Context(), h.agentStore)
	choices, _ := h.welcomeAgents(t.Context(), snapshot.Profiles)
	if len(choices) != 1 || choices[0].Name != "Offline" {
		t.Fatalf("unexpected choices: %v", choices)
	}
	h.workspaceBuild.ModelAvailable = func(string, string) bool { return false }
	if h.welcomeSelection(snapshot, "Offline", choices[0].Revision) {
		t.Fatal("unavailable saved model passed confirmation")
	}
}

func TestWelcomeInterruptedHireCanOnlyResumeItsUnchangedProfile(t *testing.T) {
	h, id, v := welcomeFixture(t)
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	config := func() *store.CreateAgentConfig {
		return &store.CreateAgentConfig{LLMProvider: "test", Model: "ready", WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: id}}
	}
	prepare := func(ticket string) error {
		_, err := h.prepareWelcomeProfile(t.Context(), ws, v.Choice.Name, ticket, config())
		return err
	}
	if err := prepare(""); err != nil {
		t.Fatal(err)
	}
	if err := prepare(""); err != nil {
		t.Fatalf("resume: %v", err)
	}
	if prepare("unrelated") == nil {
		t.Fatal("adopted another hire")
	}
	if err := h.agentStore.UpdateAgent(v.Choice.Name, func(a *agent.Agent) error { a.Settings.SystemPrompt = "User edit"; return nil }); err != nil {
		t.Fatal(err)
	}
	if prepare("") == nil {
		t.Fatal("adopted an edited profile")
	}
	if a, ok := h.agentStore.GetAgent(v.Choice.Name); !ok || a.Settings.SystemPrompt != "User edit" {
		t.Fatal("deleted or changed edited profile")
	}
}

func TestWelcomeManagerRechecksReceiptModelAndVacancy(t *testing.T) {
	h, id, v := welcomeFixture(t)
	managerRequest(t, h, "another", v, 409)
	stale := v
	stale.Choice.Model = "gone"
	managerRequest(t, h, id, stale, 409)
	if len(h.agentStore.ListAgents()) != 0 {
		t.Fatal("created an unreviewed manager")
	}
	managerRequest(t, h, id, v, 200)
	managerRequest(t, h, id, v, 409)
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws.EntryAgentName() != "Milo" || len(ws.AgentInstances) != 1 || len(ws.Tasks) != 0 || ws.MissionEnabled {
		t.Fatal("unexpected team or work")
	}
}

func TestWelcomeManagerRechecksSavedProfileAndPreservesIt(t *testing.T) {
	h, id, v := welcomeFixture(t)
	if err := h.agentStore.CreateAgent("Saved", &store.CreateAgentConfig{LLMProvider: "test", Model: "ready", SystemPrompt: "Keep this"}); err != nil {
		t.Fatal(err)
	}
	snapshot := store.ReadStaffingSnapshot(t.Context(), h.agentStore)
	if len(snapshot.Profiles) != 1 {
		t.Fatal("missing saved agent")
	}
	options, complete := h.welcomeAgents(t.Context(), snapshot.Profiles)
	if !complete || len(options) != 1 {
		t.Fatal("saved profile unavailable")
	}
	a := options[0]
	v.Choice = roleStaffingInput{Mode: "assign", Name: a.Name}
	v.Revision = "stale"
	managerRequest(t, h, id, v, 409)
	v.Revision = a.Revision
	managerRequest(t, h, id, v, 200)
	if !h.welcomeSelection(store.ReadStaffingSnapshot(t.Context(), h.agentStore), a.Name, a.Revision) {
		t.Fatal("assign changed the saved profile")
	}
}

func TestWelcomeDiscoveryFocusAndSeparateInvitation(t *testing.T) {
	h, id, v := welcomeInterestFixture(t, "audio")
	v.Choice.Name = "Luna"
	managerRequest(t, h, id, v, 200)
	v.Choice.Name = "Extra"
	managerRequest(t, h, id, v, 409)
	if _, ok := h.agentStore.GetAgent("Extra"); ok {
		t.Fatal("second hire created an agent")
	}
	ws, _ := h.workspaceTaskStore.Get(id)
	if len(ws.GetAgentInstances()) != 1 || ws.GetAgentInstances()[0].Role != "Music Production Manager" {
		t.Fatalf("manager: %+v", ws.GetAgentInstances())
	}
	data := map[string]any{"operation": v.Operation, "digest": v.Digest, "manager": "Luna", "interest": "audio"}
	submit := func(invite bool, want int) string {
		t.Helper()
		rid := uuid.NewString()
		data["request_id"] = rid
		b, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/", bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
		r.SetPathValue("workspaceID", id)
		w := httptest.NewRecorder()
		if invite {
			h.WelcomeFocusSpecialist(w, r)
		} else {
			h.WelcomeFocus(w, r)
		}
		if w.Code != want {
			t.Fatalf("invite %v: %d want %d: %s", invite, w.Code, want, w.Body)
		}
		return rid
	}
	for _, bad := range [][]string{nil, {"Tracking bugs"}, {"Recording", "Recording"}, {"use a different prompt"}} {
		data["focus"] = bad
		submit(false, 400)
	}
	data["focus"] = []string{"Recording", "Songwriting"}
	data["manager"] = "Wrong"
	submit(false, 409)
	data["manager"] = "Luna"
	rev := submit(false, 200)
	submit(false, 409)
	ws, _ = h.workspaceTaskStore.Get(id)
	initial := focusSuggestion(ws)
	if initial == nil || initial.Name != "Ben" || len(ws.Tasks) != 0 || len(ws.GetAgentInstances()) != 1 {
		t.Fatalf("suggestion: %+v", initial)
	}
	data["revision"] = rev
	data["focus"] = []string{"Mixing and mastering"}
	revision := submit(false, 200)
	v.Choice.Name = "Kai"
	data["choice"] = v.Choice
	data["offer"] = initial
	submit(true, 409)
	data["revision"] = revision
	submit(true, 409)
	if _, ok := h.agentStore.GetAgent("Kai"); ok {
		t.Fatal("stale invite created agent")
	}
	ws, _ = h.workspaceTaskStore.Get(id)
	data["offer"] = focusSuggestion(ws)
	// Pause the invitation after it reads the focus. A second tab must not
	// change that revision while the new profile is being prepared.
	h.SetJourneyModels(func(context.Context) []folderagent.HireModel {
		submit(false, 409)
		return []folderagent.HireModel{{Provider: "test", Model: "ready"}}
	})
	receipt := submit(true, 200)
	submit(true, 409)
	ws, _ = h.workspaceTaskStore.Get(id)
	if got, _ := ws.GetSharedData(focusSpecialistReceipt); got != receipt || focusSuggestion(ws) != nil || ws.EntryAgentName() != "Luna" || len(ws.Tasks) != 0 || len(ws.GetAgentInstances()) != 2 || ws.GetAgentInstances()[1].Role != "Mix Engineer" {
		t.Fatalf("team: %+v", ws.GetAgentInstances())
	}
}
