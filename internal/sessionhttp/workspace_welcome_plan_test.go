package sessionhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func welcomePost(t *testing.T, id string, handler http.HandlerFunc, input any, status int, output any) {
	t.Helper()
	data, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/", bytes.NewReader(data))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Content-Type", "application/json")
	r.SetPathValue("workspaceID", id)
	w := httptest.NewRecorder()
	handler(w, r)
	if w.Code != status {
		t.Fatalf("got %d want %d: %s", w.Code, status, w.Body)
	}
	if output != nil {
		// A reused struct would keep what this response leaves out.
		reflect.ValueOf(output).Elem().SetZero()
		if err := json.Unmarshal(w.Body.Bytes(), output); err != nil {
			t.Fatal(err)
		}
	}
}

func captureWelcomeTicket(t *testing.T, h *Handler, id string, review welcomeReview, title, specialist string, want int) workspace.Ticket {
	t.Helper()
	var ticket workspace.Ticket
	welcomePost(t, id, h.CreateWelcomeTicket, map[string]any{"operation": review.Operation, "request_id": review.RequestID, "digest": review.Digest, "manager": "Milo", "title": title, "slot": 2, "specialist": specialist}, want, &ticket)
	return ticket
}

func TestWelcomeManualChecklistNeedsNoManagerOrModel(t *testing.T) {
	h, id, review := welcomeFixture(t)
	h.journeyModels = func(context.Context) []folderagent.HireModel { return nil }
	ticket := captureWelcomeTicket(t, h, id, review, "Plan promotion", "", 201)
	if ticket.Assignee != "" || !ticket.AwaitingExecutionIntent || ticket.State != workspace.TicketStateReady {
		t.Fatalf("unexpected solo ticket: %+v", ticket)
	}
	captureWelcomeTicket(t, h, id, review, "A different title", "", 409)
	captureWelcomeTicket(t, h, id, review, "Plan promotion", "promotion", 409)
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || len(ws.Tasks) != 1 || len(ws.AgentInstances) != 0 || len(ws.Tasks[0].Context) != 0 {
		t.Fatal("a manual checklist should have no staffing or recommendation")
	}
}

func TestWelcomeInterviewUsesOnlyReviewedInputAndCreatesNothing(t *testing.T) {
	h, id, review := welcomeFixture(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	var calls int
	pin := "api"
	var reply, payload string
	h.SetWelcomePlanner(func(workspaceID, manager string) WelcomePlanner {
		if workspaceID != id || manager != "Milo" {
			t.Fatal("wrong manager")
		}
		return WelcomePlanner{Provider: "test", Model: "ready", Pin: pin, Send: func(_ context.Context, system, input string) (string, error) {
			calls++
			payload = input
			if !strings.Contains(system, "workspace manager") {
				t.Fatal("missing role")
			}
			return reply, nil
		}}
	})
	turn := welcomeTurn{welcomeReview: review, Action: "preview"}
	var preview map[string]string
	welcomePost(t, id, h.WelcomePlan, turn, 503, nil)
	managerRequest(t, h, id, review, 200)
	if err := h.workspaceTaskStore.Update(id, func(ws *workspace.Workspace) error {
		ws.Mission = "Finish the EP"
		ws.SetSharedData("private", "never share")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, id, h.WelcomePlan, turn, 200, &preview)
	if calls != 0 || preview["goal"] != "Finish the EP" || preview["review"] == "" || preview["manager"] != "Milo" {
		t.Fatalf("unexpected preview: %v", preview)
	}
	turn.Review = preview["review"]
	turn.Action = "interview"
	pin = "different"
	welcomePost(t, id, h.WelcomePlan, turn, 409, nil)
	pin = "api"
	h.SetHireLookCheck(func(*http.Request) bool { return false })
	welcomePost(t, id, h.WelcomePlan, turn, 403, nil)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	if calls != 0 {
		t.Fatal("unreviewed transmission")
	}
	reply = `{"question":"Where are you now?","options":["Writing","Mixing"]}`
	var question welcomeProposal
	welcomePost(t, id, h.WelcomePlan, turn, 200, &question)
	turn.Answers = []welcomeAnswer{{Question: question.Question, Answer: "We need a cellist"}}
	reply = `{"question":"Is there a session budget?","options":["Yes","No"]}`
	var next welcomeProposal
	welcomePost(t, id, h.WelcomePlan, turn, 200, &next)
	if !strings.Contains(payload, "cellist") || strings.Contains(payload, "never share") || strings.Contains(payload, review.Digest) || !strings.Contains(payload, "Finish the EP") {
		t.Fatalf("unexpected context %s", payload)
	}
	turn.Answers = append(turn.Answers, welcomeAnswer{Question: next.Question, Answer: "No"})
	reply = `{"items":[{"title":"Find volunteer cellists","specialist":"research"},{"title":"Arrange a rehearsal"}]}`
	var draft welcomeProposal
	welcomePost(t, id, h.WelcomePlan, turn, 200, &draft)
	if len(draft.Items) != 2 || draft.Items[0].Specialist != "research" || calls != 3 {
		t.Fatal("did not get the personalized draft")
	}
	turn.Action = "draft"
	turn.Draft = []string{draft.Items[0].Title}
	turn.Feedback = "Remote only"
	welcomePost(t, id, h.WelcomePlan, turn, 200, nil)
	if !strings.Contains(payload, "Remote only") || !strings.Contains(payload, "volunteer") {
		t.Fatal("revision ignored")
	}
	turn.Draft, turn.Feedback, turn.Answers = nil, "", nil
	welcomePost(t, id, h.WelcomePlan, turn, 200, nil)
	if strings.Contains(payload, "cellist") {
		t.Fatal("leaked previous interview")
	}
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || len(ws.Tasks) != 0 || len(ws.AgentInstances) != 1 || ws.MissionEnabled {
		t.Fatal("planning changed the workspace")
	}
	if err := h.workspaceTaskStore.Update(id, func(ws *workspace.Workspace) error { ws.Mission = "New goal"; return nil }); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, id, h.WelcomePlan, turn, 409, nil)
	if calls != 5 {
		t.Fatal("sent changed goal")
	}
}

func TestWelcomeCodexRequiresTheDisclosedCLIForEveryTurn(t *testing.T) {
	h, id, review := welcomeFixture(t)
	managerRequest(t, h, id, review, 200)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	turn := welcomeTurn{welcomeReview: review, Action: "preview"}
	planner := WelcomePlanner{Reason: "Check your Codex sign-in."}
	h.SetWelcomePlanner(func(string, string) WelcomePlanner { return planner })
	var refusal map[string]string
	welcomePost(t, id, h.WelcomePlan, turn, 503, &refusal)
	if refusal["message"] != planner.Reason {
		t.Fatal("lost the setup reason")
	}
	calls := 0
	planner = WelcomePlanner{Provider: "Codex CLI (OpenAI)", Model: "test-model", Pin: "login", CodexCLI: true, Send: func(context.Context, string, string) (string, error) {
		calls++
		return `{"question":"What matters?","options":["Time","Cost"]}`, nil
	}}
	var preview struct {
		Review   string `json:"review"`
		CodexCLI bool   `json:"codex_cli"`
	}
	welcomePost(t, id, h.WelcomePlan, turn, 200, &preview)
	if !preview.CodexCLI || preview.Review == "" || calls != 0 {
		t.Fatal("expected a CLI disclosure, not a model call")
	}
	turn.Action, turn.Review = "interview", preview.Review
	welcomePost(t, id, h.WelcomePlan, turn, 409, nil)
	turn.CodexCLI = true
	planner.Pin = "other login"
	welcomePost(t, id, h.WelcomePlan, turn, 409, nil)
	planner.Pin = "login"
	welcomePost(t, id, h.WelcomePlan, turn, 200, nil)
	if calls != 1 {
		t.Fatal("sent unreviewed data")
	}
}

func TestWelcomeRejectsMalformedRepliesAndCapsInterview(t *testing.T) {
	q := `{"question":"Where?","options":["Here","There"]}`
	items := `{"items":[{"title":"First"},{"title":"Second"}]}`
	turn := welcomeTurn{Action: "interview"}
	_, ask, draft := turn.instructions()
	if _, ok := parseWelcomeProposal(items, turn, ask, draft); ok {
		t.Fatal("interview skipped")
	}
	turn.Answers = []welcomeAnswer{{Question: "Where?", Answer: "There"}}
	for _, raw := range []string{
		q, items + items, "not JSON", `{"items":[]}`,
		`{"items":[{"title":"First","start":true},{"title":"Second"}]}`,
		`{"items":[{"title":"One"},{"title":" one "}]}`,
		`{"question":"Why?","options":["a","a"]}`,
	} {
		if _, ok := parseWelcomeProposal(raw, turn, true, true); ok {
			t.Errorf("accepted %s", raw)
		}
	}
	turn.Answers = make([]welcomeAnswer, maxWelcomeAnswers)
	_, ask, draft = turn.instructions()
	if ask || !draft {
		t.Fatal("did not stop after four questions")
	}
	turn.Answers = append(turn.Answers, welcomeAnswer{})
	if turn.valid() {
		t.Fatal("accepted a fifth answer")
	}
}

func TestWelcomeKeepsTheChecklistAndOnlyTheFirstSupportedSpecialist(t *testing.T) {
	raw := `{"items":[{"title":"Reserve tables","specialist":"admin"},{"title":"Recruit volunteers","specialist":"promotion"},{"title":"Write labels","specialist":"editorial"}]}`
	p, ok := parseWelcomeProposal(raw, welcomeTurn{Action: "draft"}, false, true)
	if !ok || len(p.Items) != 3 || p.Items[0].Specialist != "" || p.Items[1].Specialist != "promotion" || p.Items[2].Specialist != "" {
		t.Fatalf("expected one optional suggestion and three tickets, got %+v", p)
	}
}

func TestWelcomeSpecialistIsChosenByNeedNotTicketKeywords(t *testing.T) {
	h, id, review := welcomeFixture(t)
	managerRequest(t, h, id, review, 200)
	captureWelcomeTicket(t, h, id, review, "Plan promotion", "admin", 409)
	ticket := captureWelcomeTicket(t, h, id, review, "Compare budgets", "research", 201)
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	task, err := ws.GetTask(ticket.ID)
	if err != nil {
		t.Fatal(err)
	}
	if offer := ticketOffer(task, "Milo", review.Operation); offer == nil || offer.Name != "Sage" {
		t.Fatalf("wrong proposal %+v", offer)
	}
	if ticketOffer(task, "Robin", review.Operation) != nil {
		t.Fatal("different manager")
	}
	task.Description = "Plan promotion"
	if ticketOffer(task, "Milo", review.Operation) != nil {
		t.Fatal("changed ticket offered a specialist")
	}
	task.Context = nil
	if ticketOffer(task, "Milo", review.Operation) != nil {
		t.Fatal("promotion keyword triggered an invite")
	}
}
