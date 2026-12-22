package chathttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/orchestrationhttp"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The ticket and goal runs' half of workspace_directory_pictures_test.go.

type folderRun struct {
	*directoryToolFixture
	handler *workspace.LLMTaskHandler
	usage   *runUsage
}

type runUsage struct{ rows []string }

func (u *runUsage) TrackUsage(provider, model, agentName string, usage llm.Usage, _ string) error {
	u.rows = append(u.rows, fmt.Sprintf("%s/%s/%s/%d", provider, model, agentName, usage.TotalTokens))
	return nil
}

// newFolderRun wires the run as the server does: a new tool provider for every
// call, which knows a workspace, an agent name and a ticket.
func newFolderRun(t *testing.T, settings types.Settings, providers ...llm.Provider) *folderRun {
	t.Helper()
	r := &folderRun{directoryToolFixture: newPictureFolder(t), usage: &runUsage{}}
	h, _ := newCLIChatTestHandler(t, "claude", "claude-sonnet-4-5", &scriptedChatProvider{name: "claude"})
	ag, _ := h.store.GetAgent("cli-agent")
	ag.Settings = settings
	if err := h.store.SetAgent("cli-agent", ag); err != nil {
		t.Fatal(err)
	}
	factory := llm.NewFactory()
	for _, p := range providers {
		factory.Register(p.Name(), p)
	}
	r.handler = workspace.NewLLMTaskHandler(h.store, factory, r.store)
	r.handler.SetUsageRecorder(r.usage)
	r.handler.SetWorkspaceToolFactory(func(workspaceID, agentName, taskID string) []toolapi.Tool {
		p := NewWorkspaceToolProvider(nil, r.store, workspaceID)
		p.SetExecutingAgent(agentName)
		p.SetRunTaskID(taskID)
		return p.Tools()
	})
	return r
}

func (r *folderRun) run(t *testing.T, taskContext map[string]any) string {
	t.Helper()
	result, err := r.handler.ExecuteTask(t.Context(), "cli-agent", workspace.Task{
		ID: "ticket-1", WorkspaceID: r.ws.ID, To: "cli-agent", Context: taskContext,
		Description: "Look at the photos in the folder and write a note describing each.",
	})
	if err != nil {
		t.Fatalf("the run did not finish: %v", err)
	}
	return result
}

func toolAnswer(req llm.ChatRequest) string { return req.Messages[len(req.Messages)-1].Content }

func TestTicketAndGoalRunsLookAtFolderPictures(t *testing.T) {
	for name, taskContext := range map[string]map[string]any{
		"ticket": nil,
		// A workspace that chose no level: the goal run is under Watch.
		"goal": {workspace.MissionTaskContextOriginKey: workspace.MissionTaskContextOriginValue},
	} {
		t.Run(name, func(t *testing.T) {
			model := &scriptedChatProvider{name: "claude", supportsTools: true}
			r := newFolderRun(t, types.Settings{Provider: "claude", Model: "sonnet"}, model)
			model.responses = []llm.ChatResponse{
				{ToolCalls: toolCalls(r.lookArgs("Which code?", "a.jpg")), Usage: llm.Usage{TotalTokens: 1}},
				{Content: "QX-41", Usage: llm.Usage{TotalTokens: 2}},
				{Content: "It says QX-41.", Usage: llm.Usage{TotalTokens: 3}},
			}
			before := folderState(t, r.root)
			if got := r.run(t, taskContext); got != "It says QX-41." {
				t.Fatalf("result %q", got)
			}
			// The run turned the alias into a full model id; the look is on that.
			resolved := model.requests[0].Model
			if resolved == "sonnet" {
				t.Fatal("the fixture no longer shows which model the look took")
			}
			checkLookRequest(t, model.requests[1], resolved, "Which code?", "a.jpg")
			if !strings.Contains(toolAnswer(model.requests[2]), "QX-41") || sentPictures(model.requests) != 1 {
				t.Errorf("the run was handed %q", toolAnswer(model.requests[2]))
			}
			row := "claude/" + resolved + "/cli-agent/"
			if got, want := strings.Join(r.usage.rows, " "), row+"1 "+row+"2 "+row+"3"; got != want {
				t.Errorf("usage %s, want %s", got, want)
			}
			checkFolderUnchanged(t, r.root, before)
		})
	}
}

func TestRunOnAModelThatTakesNoPicturesFinishesAndSendsNone(t *testing.T) {
	model := &scriptedChatProvider{name: "lmstudio", supportsTools: true}
	r := newFolderRun(t, types.Settings{Provider: "lmstudio", Model: "local"}, model)
	model.responses = []llm.ChatResponse{{ToolCalls: toolCalls(r.lookArgs("What?", "a.jpg"))}, {Content: "a.jpg was not looked at."}}
	if got := r.run(t, nil); got != "a.jpg was not looked at." {
		t.Errorf("result %q", got)
	}
	if got := toolAnswer(model.requests[1]); got != "ERROR: This model cannot take pictures." || sentPictures(model.requests) != 0 {
		t.Errorf("the run was told %q and sent %d pictures", got, sentPictures(model.requests))
	}
	if len(r.usage.rows) != 0 {
		t.Errorf("usage was recorded: %v", r.usage.rows)
	}
}

func TestRunHasALimitOnPicturesAndTheNextRunStartsAgain(t *testing.T) {
	model := &scriptedChatProvider{name: "claude", supportsTools: true}
	r := newFolderRun(t, types.Settings{Provider: "claude", Model: "claude-sonnet-4-5"}, model)
	four, grey := r.lookArgs("What?", "c.jpg", "d.jpg", "c.jpg", "d.jpg"), llm.ChatResponse{Content: "Grey."}
	run := []llm.ChatResponse{{ToolCalls: toolCalls(four, four, four, four, four, r.lookArgs("What?", "e.jpg"))}, grey, grey, grey, grey, grey, {Content: "e.jpg was not looked at."}}
	model.responses = append(append(model.responses, run...), run...)
	for n := 1; n <= 2; n++ {
		if got := r.run(t, nil); got != "e.jpg was not looked at." {
			t.Fatalf("run %d: %q", n, got)
		}
		if got := toolAnswer(model.requests[len(model.requests)-1]); sentPictures(model.requests) != 20*n || !strings.Contains(got, "at most 20 pictures") {
			t.Fatalf("run %d: %d pictures, told %q", n, sentPictures(model.requests), got)
		}
	}
}

// offlineProvider is a local server that answers its first requests and then
// goes away.
type offlineProvider struct{ *scriptedChatProvider }

func (offlineProvider) Type() llm.ProviderType { return llm.ProviderTypeLocal }

func (p offlineProvider) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	if len(p.requests) == len(p.responses) {
		return nil, errors.New("dial tcp 127.0.0.1:1234: connect: connection refused")
	}
	return p.scriptedChatProvider.Chat(ctx, req)
}

func TestRunOnItsSecondProviderLooksWithThatOne(t *testing.T) {
	allow := true
	first := offlineProvider{&scriptedChatProvider{name: "lmstudio"}}
	second := &scriptedChatProvider{name: "claude", supportsTools: true}
	r := newFolderRun(t, types.Settings{Provider: "lmstudio", Model: "local", FallbackProvider: "claude",
		FallbackModel: "claude-sonnet-4-5", FallbackAllowCloud: &allow}, first, second)
	second.responses = []llm.ChatResponse{{ToolCalls: toolCalls(r.lookArgs("Which code?", "a.jpg"))}, {Content: "QX-41"}, {Content: "It says QX-41."}}
	if got := r.run(t, nil); got != "It says QX-41." {
		t.Fatalf("result %q", got)
	}
	checkLookRequest(t, second.requests[1], "claude-sonnet-4-5", "Which code?", "a.jpg")
}

func TestRunWithoutToolsHasNoLook(t *testing.T) {
	model := &scriptedChatProvider{name: "claude", supportsTools: true}
	r := newFolderRun(t, types.Settings{Provider: "claude", Model: "claude-sonnet-4-5"}, model)
	// A model that asks for a tool it was not offered.
	model.responses = []llm.ChatResponse{{ToolCalls: toolCalls(r.lookArgs("What?", "a.jpg"))}, {Content: "Done."}}
	_, _ = r.handler.ExecuteTask(t.Context(), "cli-agent", workspace.Task{ID: "t", WorkspaceID: r.ws.ID, To: "cli-agent", Description: "Sum up.", DisableTools: true})
	if sentPictures(model.requests) != 0 {
		t.Error("a run without tools sent a picture")
	}
}

// giveWork starts a ticket on the route the Start button uses, which repeats an
// attempt by itself, and waits for the ticket to end.
func (r *folderRun) giveWork(t *testing.T, description string) workspace.Task {
	t.Helper()
	events := workspace.DefaultEventBus()
	r.handler.SetEventBus(events)
	r.ws.AgentInstances = []workspace.AgentInstance{{ID: "manager", Name: "cli-agent", EntryPoint: true}}
	if err := r.ws.AddTask(workspace.Task{ID: "ticket-1", WorkspaceID: r.ws.ID, From: "user", To: "cli-agent", Description: description, Status: workspace.TaskStatusPending}); err != nil {
		t.Fatal(err)
	}
	if err := r.store.Save(r.ws); err != nil {
		t.Fatal(err)
	}
	tasks := orchestrationhttp.NewTaskHandler(r.store, nil, r.handler, events)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/orchestration/tasks/execute", strings.NewReader(`{"task_id":"ticket-1"}`))
	req.Header.Set("Content-Type", "application/json")
	tasks.ExecuteTaskHandler(w, req)
	if w.Code >= 300 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	for end := time.Now().Add(60 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		ws, err := r.store.Get(r.ws.ID)
		if err != nil {
			t.Fatal(err)
		}
		task, err := ws.GetTask("ticket-1")
		if err != nil {
			t.Fatal(err)
		}
		if task.Status != workspace.TaskStatusPending && task.Status != workspace.TaskStatusInProgress && task.Status != workspace.TaskStatusAssigned {
			return *task
		}
	}
	t.Fatal("the ticket did not end")
	return workspace.Task{}
}

func TestATicketThatReadsLikeAFolderListingEndsWithItsFirstLook(t *testing.T) {
	for name, provider := range map[string]string{"looked": "claude", "refused": "lmstudio"} {
		t.Run(name, func(t *testing.T) {
			model := &scriptedChatProvider{name: provider, supportsTools: true}
			r := newFolderRun(t, types.Settings{Provider: provider, Model: "claude-sonnet-4-5"}, model)
			model.responses = []llm.ChatResponse{{ToolCalls: toolCalls(r.lookArgs("What is it?", "a.jpg"))}}
			if name == "looked" {
				model.responses = append(model.responses, llm.ChatResponse{Content: "A dog."})
			}
			model.responses = append(model.responses, llm.ChatResponse{Content: "The photo: see above."})
			task := r.giveWork(t, "What is in the photo of the garden?")
			if task.Status != workspace.TaskStatusCompleted || task.Result != "The photo: see above." {
				t.Errorf("the ticket ended %s with %q, %s", task.Status, task.Result, task.Error)
			}
			if len(model.requests) != len(model.responses) {
				t.Errorf("%d requests, want one attempt of %d", len(model.requests), len(model.responses))
			}
		})
	}
}

func TestAutomaticAttemptsOfOneTicketShareTheLimit(t *testing.T) {
	model := &scriptedChatProvider{name: "claude", supportsTools: true}
	r := newFolderRun(t, types.Settings{Provider: "claude", Model: "claude-sonnet-4-5"}, model)
	four, grey := r.lookArgs("What?", "c.jpg", "d.jpg", "c.jpg", "d.jpg"), llm.ChatResponse{Content: "Grey."}
	model.responses = []llm.ChatResponse{
		{ToolCalls: toolCalls(four, four, four, four, four)}, grey, grey, grey, grey, grey,
		{Content: "Tell me how you'd like to proceed."}, // the loop tries again by itself
		{ToolCalls: toolCalls(four)},
		{Content: "Five looks are described."},
	}
	task := r.giveWork(t, "Describe my photos.")
	if task.Status != workspace.TaskStatusCompleted || len(model.requests) != 9 {
		t.Fatalf("the ticket ended %s after %d requests: %s", task.Status, len(model.requests), task.Error)
	}
	if sent := sentPictures(model.requests); sent != 20 || !strings.Contains(toolAnswer(model.requests[8]), "at most 20 pictures") {
		t.Errorf("%d pictures were sent, then %q", sent, toolAnswer(model.requests[8]))
	}
}
