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

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type mockWorkspaceSnapshotSessionStore struct {
	notes       []session.WorkspaceNoteListItem
	notesErr    error
	sessions    []session.SessionListItem
	sessionsErr error
	lastFilter  *session.SessionFilter
	lastOpts    *session.ListOptions
}

func (m *mockWorkspaceSnapshotSessionStore) ListNotesByWorkspace(_ context.Context, _ string) ([]session.WorkspaceNoteListItem, error) {
	if m.notesErr != nil {
		return nil, m.notesErr
	}
	return append([]session.WorkspaceNoteListItem(nil), m.notes...), nil
}

func (m *mockWorkspaceSnapshotSessionStore) ListSessions(_ context.Context, filter *session.SessionFilter, opts *session.ListOptions) (*session.ListResult, error) {
	m.lastFilter = filter
	m.lastOpts = opts
	if m.sessionsErr != nil {
		return nil, m.sessionsErr
	}
	return &session.ListResult{
		Sessions: append([]session.SessionListItem(nil), m.sessions...),
		Total:    len(m.sessions),
	}, nil
}

type errWorkspaceSnapshotStore struct {
	err error
}

func (s errWorkspaceSnapshotStore) Get(string) (*workspace.Workspace, error) {
	return nil, s.err
}

type staticChatUserProfileStore struct {
	profiles map[string]*userprofile.UserProfile
}

func (s staticChatUserProfileStore) Get(_ context.Context, id string) (*userprofile.UserProfile, error) {
	if profile, ok := s.profiles[id]; ok {
		return profile, nil
	}
	return nil, userprofile.ErrNotFound
}

func (s staticChatUserProfileStore) Upsert(context.Context, *userprofile.UserProfile) error {
	return nil
}

func (s staticChatUserProfileStore) SetFields(context.Context, string, map[string]any) (*userprofile.UserProfile, error) {
	return nil, nil
}

func TestBuildWorkspaceSnapshotPrompt_PopulatedWorkspace(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	now := time.Date(2026, time.March, 8, 10, 0, 0, 0, time.UTC)
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{
		Name:        "Alpha Workspace",
		Description: "Workspace for release planning and execution",
		Agents:      []string{"Ori", "Reviewer"},
	})
	ws.Status = workspace.StatusActive
	ws.UpdatedAt = now
	ws.Tasks = []workspace.Task{
		{Description: "Prepare release brief", To: "Ori", Priority: 1, Status: workspace.TaskStatusPending},
		{Description: "Review launch risks", To: "Reviewer", Priority: 2, Status: workspace.TaskStatusInProgress},
		{Description: "Archive old notes", To: "Ori", Priority: 3, Status: workspace.TaskStatusCompleted},
	}
	ws.Attachments = []workspace.Attachment{
		{
			Title: "Internal note",
			Body:  "super secret file body",
			Type:  workspace.AttachmentTypeDoc,
		},
		{
			Title: "Spec",
			Type:  workspace.AttachmentTypeDoc,
			File: &workspace.AttachmentFileMeta{
				Name: "spec.md",
				Mime: "text/markdown",
			},
		},
	}
	ws.DirectoryReferences = []workspace.DirectoryReference{
		{Name: "repo", Path: "/tmp/repo"},
	}
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	sessionStore := &mockWorkspaceSnapshotSessionStore{
		notes: []session.WorkspaceNoteListItem{
			{ID: "note-1", Name: "Launch Plan", Preview: "Launch checklist and milestones"},
		},
		sessions: []session.SessionListItem{
			{Title: "Sprint sync", AgentName: "Ori", UpdatedAt: now},
		},
	}

	prompt := buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	}, wsStore, sessionStore)

	for _, want := range []string{
		"# Workspace Snapshot",
		`- Name: "Alpha Workspace"`,
		`- Description: "Workspace for release planning and execution"`,
		`- Agents (2): Ori, Reviewer`,
		"Counts: total=3, pending=1, in_progress=1, completed=1",
		`Open task: [pending] "Prepare release brief" -> "Ori"`,
		`Note: id="note-1" name="Launch Plan" preview="Launch checklist and milestones"`,
		`File: "spec.md" (type="doc", mime="text/markdown")`,
		`Directory: "repo" path="/tmp/repo"`,
		`Session: "Sprint sync" agent="Ori" updated_at="2026-03-08T10:00:00Z"`,
		"Treat this snapshot as current workspace state.",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("expected prompt to contain %q, got %q", want, prompt)
		}
	}

	if strings.Contains(prompt, "super secret file body") {
		t.Fatalf("expected file body to be excluded from snapshot, got %q", prompt)
	}
	if sessionStore.lastFilter == nil || sessionStore.lastFilter.FolderID == nil || *sessionStore.lastFilter.FolderID != ws.ID {
		t.Fatalf("expected session filter to target workspace %q", ws.ID)
	}
	if sessionStore.lastOpts == nil || sessionStore.lastOpts.Sort != session.SortByUpdatedDesc {
		t.Fatalf("expected session list to use updated-desc sort")
	}
}

// SM1: the workspace chat prompt carries the goal, ahead of the description,
// and leaves the line out when there is no goal.
func TestBuildWorkspaceSnapshotPrompt_IncludesTheWorkspaceGoal(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Brand Desk", Description: "Brand assets and posts"})
	ws.Mission = "Keep the brand voice\nconsistent"
	if err := wsStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	route := normalizedChatRouteContext{Surface: "workspace_detail", PagePath: "/workspaces/" + ws.ID, WorkspaceID: ws.ID}

	prompt := buildWorkspaceSnapshotPrompt(context.Background(), route, wsStore, &mockWorkspaceSnapshotSessionStore{})
	goalAt := strings.Index(prompt, `- Goal: "Keep the brand voice consistent"`)
	if goalAt < 0 {
		t.Fatalf("expected the goal line, got %q", prompt)
	}
	if descriptionAt := strings.Index(prompt, `- Description: "Brand assets and posts"`); descriptionAt < goalAt {
		t.Fatalf("expected the goal before the description, got %q", prompt)
	}

	if err := wsStore.Update(ws.ID, func(w *workspace.Workspace) error {
		w.Mission = ""
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if prompt := buildWorkspaceSnapshotPrompt(context.Background(), route, wsStore, &mockWorkspaceSnapshotSessionStore{}); strings.Contains(prompt, "- Goal:") {
		t.Fatalf("a workspace without a goal must not carry a goal line: %q", prompt)
	}
}

// FR22: a plain goal of up to 500 runes gives the same snapshot goal line it
// gave before charters existed; a charter gives its Outcome line only.
func TestBuildWorkspaceSnapshotPrompt_GoalLineIsTheOutcomeLine(t *testing.T) {
	route := func(id string) normalizedChatRouteContext {
		return normalizedChatRouteContext{Surface: "workspace_detail", PagePath: "/workspaces/" + id, WorkspaceID: id}
	}
	words := strings.Repeat("Keep the brand voice consistent, é ü. ", 20)
	for _, goal := range []string{
		"a",
		strings.Repeat("Ship\n it. ", 12)[:120],
		string([]rune(words)[:500]),
	} {
		wsStore := workspace.NewInMemoryStore()
		ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Brand Desk"})
		ws.Mission = goal
		if err := wsStore.Save(ws); err != nil {
			t.Fatal(err)
		}
		// The line the snapshot wrote before charters existed.
		want := fmt.Sprintf("- Goal: %q", sanitizeWorkspaceSnapshotText(goal, workspace.WorkspaceGoalPromptLimit))
		prompt := buildWorkspaceSnapshotPrompt(context.Background(), route(ws.ID), wsStore, &mockWorkspaceSnapshotSessionStore{})
		if !strings.Contains(prompt, want+"\n") {
			t.Fatalf("goal of %d runes: want %q in %q", len([]rune(goal)), want, prompt)
		}
	}

	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Newsletter"})
	ws.Mission = "## Outcome\nA monthly newsletter.\n## Boundaries\nNever send anything."
	if err := wsStore.Save(ws); err != nil {
		t.Fatal(err)
	}
	prompt := buildWorkspaceSnapshotPrompt(context.Background(), route(ws.ID), wsStore, &mockWorkspaceSnapshotSessionStore{})
	if !strings.Contains(prompt, `- Goal: "A monthly newsletter."`+"\n") || strings.Contains(prompt, "Never send") || strings.Contains(prompt, "## Outcome") {
		t.Fatalf("a charter contributes its Outcome line only: %q", prompt)
	}
}

func TestBuildWorkspaceSnapshotPrompt_IncludesTrustedAssistantProjectAndStage(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	project := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Neon Song"})
	project.SetTemplateProvenance(&workspace.TemplateProvenance{
		PluginOwner: &workspace.PluginTemplateOwner{PluginID: "reaper-plugin", BlueprintID: "reaper-song", BlueprintVersion: 3},
		AssistantProgram: &workspace.AssistantProgramDeclaration{
			SchemaVersion: 1, ID: "music-producer-assistant", StationName: "Producer Home",
			Roles: []workspace.AssistantProgramRoleSpec{
				{ID: "producer", Label: "Producer", Primary: true, Description: "Coordinates the room", SystemPrompt: "Safe"},
				{ID: "engineer", Label: "Mix Engineer", Description: "Technical questions only", SystemPrompt: "Bounded"},
			},
			Stages: []workspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}, {ID: "collaborator", Label: "Collaborator", AcceptedCompletionThreshold: 5}},
		},
	})
	if err := wsStore.Save(project); err != nil {
		t.Fatal(err)
	}
	station, _, err := workspace.NewAssistantProgramStore(wsStore).EnsureProjectStation(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsStore.Update(station.ID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		state.Hired = true
		state.StageID = "helper"
		state.Level = 1
		state.AcceptedCompletions = 2
		current.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	prompt := buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{Surface: "workspace_chat", WorkspaceID: project.ID}, wsStore, nil)
	for _, want := range []string{
		"## Assistant Program Context",
		`Program ID: "music-producer-assistant"`,
		`Current workspace name: "Neon Song"`,
		`Stage: "helper" (level 1, accepted completions 2)`,
		"Mix Engineer (engineer): Technical questions only",
		"Project mutation from conversation is forbidden",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("assistant context missing %q:\n%s", want, prompt)
		}
	}
}

// The Home's profile reaches the Home's own agents and each linked song's.
func TestBuildWorkspaceSnapshotPrompt_IncludesTheHomeProfileForHomeAndLinkedProject(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	project := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Neon Song"})
	project.SetTemplateProvenance(&workspace.TemplateProvenance{
		PluginOwner: &workspace.PluginTemplateOwner{PluginID: "reaper-plugin", BlueprintID: "reaper-song", BlueprintVersion: 3},
		AssistantProgram: &workspace.AssistantProgramDeclaration{
			SchemaVersion: 1, ID: "music-producer-assistant", StationName: "Producer Home",
			Roles:  []workspace.AssistantProgramRoleSpec{{ID: "producer", Label: "Producer", Primary: true, SystemPrompt: "Safe"}},
			Stages: []workspace.AssistantProgramStageSpec{{ID: "helper", Label: "Helper"}},
		},
	})
	if err := wsStore.Save(project); err != nil {
		t.Fatal(err)
	}
	station, _, err := workspace.NewAssistantProgramStore(wsStore).EnsureProjectStation(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	prompts := func() (home, song string) {
		home = buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{Surface: "workspace_chat", WorkspaceID: station.ID}, wsStore, nil)
		song = buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{Surface: "workspace_chat", WorkspaceID: project.ID}, wsStore, nil)
		return home, song
	}
	// No profile yet: no section.
	if home, song := prompts(); strings.Contains(home, "Your studio") || strings.Contains(song, "Your studio") {
		t.Fatalf("a Home without a profile rendered one:\n%s\n%s", home, song)
	}

	at := time.Date(2026, 10, 7, 9, 0, 0, 0, time.UTC)
	if err := wsStore.Update(station.ID, func(current *workspace.Workspace) error {
		state := current.GetAssistantProgramState()
		state.HomeProfile = &workspace.HomeProfile{
			SchemaVersion: workspace.HomeProfileSchemaVersion, Revision: 2, DetectedAt: &at,
			DeclaredBy: workspace.HomeProfileDeclaredBy{PluginID: "music-project-management", Version: "0.2.0", Title: "Your studio",
				Labels: map[string]string{workspace.HomeProfileKindMainApp: "Main DAW", workspace.HomeProfileKindDefaults: "New-song defaults"}},
			Apps: []workspace.HomeProfileApp{
				{ID: "reaper", Name: "REAPER", Detected: true, DetectedAt: &at, ConfirmedAt: &at},
				{ID: "logic-pro", Name: "Logic Pro", Detected: true, DetectedAt: &at},
				{ID: "ableton-live", Name: "Ableton Live", Detected: true, DetectedAt: &at, Hidden: true},
			},
			MainApp:  &workspace.HomeProfileMainApp{ID: "reaper", Source: workspace.HomeProfileSourceOwner, ConfirmedAt: &at},
			Defaults: &workspace.HomeProfileDefaults{TempoBPM: 96, TimeSignature: "3 4", Source: workspace.HomeProfileSourceOwner, ConfirmedAt: &at},
		}
		current.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	home, song := prompts()
	for name, prompt := range map[string]string{"home": home, "song": song} {
		for _, want := range []string{
			"## Assistant Program Context",
			"\n## Your studio\n- Main DAW: REAPER (chosen by the owner)\n- Also found: Logic Pro (detected, not confirmed)\n",
			"- New-song defaults: 96 BPM, 3/4 (set by the owner)",
			`Do not ask the owner for "Main DAW" when it is confirmed.`,
		} {
			if !strings.Contains(prompt, want) {
				t.Fatalf("%s prompt missing %q:\n%s", name, want, prompt)
			}
		}
		if strings.Contains(prompt, "Ableton Live") {
			t.Fatalf("%s prompt names an app the owner hid:\n%s", name, prompt)
		}
	}
}

func TestBuildRuntimeSystemPrompt_IncludesUserProfile(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Alpha Workspace", Agents: []string{"Ori"}})
	ws.ID = "workspace-profile"
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	h := &Handler{
		workspaceStore: wsStore,
		userProfileStore: staticChatUserProfileStore{profiles: map[string]*userprofile.UserProfile{
			userprofile.LocalUserID: {
				ID:          userprofile.LocalUserID,
				DisplayName: "Jules",
				Timezone:    "America/New_York",
				Preferences: map[string]string{"language": "English"},
			},
		}},
		userProvider: userprofile.LocalUserProvider{},
	}

	prompt := h.buildRuntimeSystemPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	})
	for _, want := range []string{"## About You", "- Name: Jules", "- Timezone: America/New_York", "- Language: English"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("expected runtime prompt to contain %q, got:\n%s", want, prompt)
		}
	}
}

func TestBuildRuntimeSystemPrompt_IncludesAgentRefinement(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Content", Agents: []string{"Copywriter"}})
	ws.ID = "workspace-refine"
	ws.AgentInstances = []workspace.AgentInstance{
		{ID: "i1", Name: "Copywriter", InstanceNumber: 1, EntryPoint: true,
			Role: "Voice keeper", CustomInstructions: "Favor short-form social copy."},
	}
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	h := &Handler{workspaceStore: wsStore}

	// With the responding agent set, its per-workspace refinement is layered in.
	prompt := h.buildRuntimeSystemPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
		AgentName:   "Copywriter",
	})
	for _, want := range []string{"Voice keeper", "Favor short-form social copy.", "only in this workspace"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("expected refinement %q in runtime prompt, got:\n%s", want, prompt)
		}
	}

	// Without a resolved agent, no refinement section is added.
	noAgent := h.buildRuntimeSystemPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	})
	if strings.Contains(noAgent, "Favor short-form social copy.") {
		t.Fatalf("expected no refinement without a resolved agent, got:\n%s", noAgent)
	}
}

func TestResolveAgentBasePromptVars(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Acme Campaign", Agents: []string{"Copywriter"}})
	ws.ID = "workspace-vars"
	ws.Description = "Q3 launch"
	ws.AgentInstances = []workspace.AgentInstance{
		{ID: "i1", Name: "Copywriter", InstanceNumber: 1, EntryPoint: true, CustomInstructions: "Be concise."},
	}
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("save: %v", err)
	}
	h := &Handler{workspaceStore: wsStore}
	routeCtx := normalizedChatRouteContext{
		Surface: "workspace_detail", PagePath: "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID, AgentName: "Copywriter",
	}

	// Variable-bearing base prompt: resolved in place, reports hadVars=true.
	ag := &resolvedChatAgent{Agent: &agent.Agent{Settings: types.Settings{
		SystemPrompt: "You serve {{workspace.name}} ({{workspace.description}}). {{workspace.custom_instructions}}",
	}}}
	if !h.resolveAgentBasePromptVars(context.Background(), routeCtx, ag) {
		t.Fatal("expected hadVars=true for variable-bearing prompt")
	}
	got := ag.Agent.Settings.SystemPrompt
	for _, want := range []string{"Acme Campaign", "Q3 launch", "Be concise."} {
		if !strings.Contains(got, want) {
			t.Errorf("resolved base prompt missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "{{") {
		t.Errorf("no token should survive: %s", got)
	}

	// Plain base prompt: unchanged, hadVars=false.
	plain := &resolvedChatAgent{Agent: &agent.Agent{Settings: types.Settings{SystemPrompt: "Plain prompt."}}}
	if h.resolveAgentBasePromptVars(context.Background(), routeCtx, plain) {
		t.Error("expected hadVars=false for plain prompt")
	}
	if plain.Agent.Settings.SystemPrompt != "Plain prompt." {
		t.Errorf("plain prompt should be unchanged, got %q", plain.Agent.Settings.SystemPrompt)
	}
}

func TestBaseGuideLookupExceptionOnlyInBaseChat(t *testing.T) {
	store := workspace.NewInMemoryStore()
	for _, kind := range []string{"group", "workspace"} {
		ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Example " + kind})
		ws.Kind = kind
		if err := store.Save(ws); err != nil {
			t.Fatal(err)
		}
		prompt := buildWorkspaceSnapshotPrompt(t.Context(), normalizedChatRouteContext{Surface: "workspace_chat", WorkspaceID: ws.ID}, store, nil)
		if strings.Contains(prompt, "use the guide directly without tools") != (kind == "group") || !strings.Contains(prompt, "check workspace_notes and workspace_sessions first") {
			t.Fatal(prompt)
		}
	}
}

func TestBuildWorkspaceSnapshotPrompt_EmptyWorkspace(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Empty"})
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	prompt := buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	}, wsStore, nil)

	if !strings.Contains(prompt, "Counts: total=0") {
		t.Fatalf("expected empty task counts, got %q", prompt)
	}
	if strings.Contains(prompt, "Notes (") || strings.Contains(prompt, "Files (") || strings.Contains(prompt, "Recent sessions (") {
		t.Fatalf("expected empty sections to be omitted, got %q", prompt)
	}
}

func TestBuildWorkspaceSnapshotPrompt_NonToolProviderOmitsToolCallInstructions(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Codex Workspace"})
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	prompt := buildWorkspaceSnapshotPromptForToolCapability(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	}, wsStore, nil, false)

	if !strings.Contains(prompt, "This route includes workspace snapshot context only.") {
		t.Fatalf("expected non-tool provider warning, got %q", prompt)
	}
	if strings.Contains(prompt, "workspace_save_note") {
		t.Fatalf("expected tool list to be omitted for non-tool providers, got %q", prompt)
	}
	if strings.Contains(prompt, "tool_call") {
		t.Fatalf("expected tool-call instructions to be omitted for non-tool providers, got %q", prompt)
	}
}

func TestBuildWorkspaceRuntimeSystemPrompt_RouteOnlyWhenWorkspaceMissing(t *testing.T) {
	routeCtx := normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/ws-missing",
		WorkspaceID: "ws-missing",
		Origin:      "ask_ori",
	}

	got := buildWorkspaceRuntimeSystemPrompt(context.Background(), routeCtx, errWorkspaceSnapshotStore{err: errors.New("missing")}, nil)
	want := buildRouteContextSystemPrompt(routeCtx)
	if got != want {
		t.Fatalf("expected route-only prompt when workspace is missing, got %q want %q", got, want)
	}
}

func TestBuildWorkspaceRuntimeSystemPrompt_RouteOnlyWithoutWorkspaceContext(t *testing.T) {
	routeCtx := normalizedChatRouteContext{
		Surface:  "dashboard",
		PagePath: "/dashboard",
		Origin:   "chat",
	}

	got := buildWorkspaceRuntimeSystemPrompt(context.Background(), routeCtx, nil, nil)
	want := buildRouteContextSystemPrompt(routeCtx)
	if got != want {
		t.Fatalf("expected route-only prompt, got %q want %q", got, want)
	}
}

func TestBuildWorkspaceSnapshotPrompt_TruncatesAndCapsItems(t *testing.T) {
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{
		Name:   strings.Repeat("A", workspaceSnapshotTextLimit+20),
		Agents: []string{"Ori"},
	})

	for i := 1; i <= 6; i++ {
		ws.Tasks = append(ws.Tasks, workspace.Task{
			Description: "Task " + string(rune('0'+i)),
			To:          "Ori",
			Priority:    i,
			Status:      workspace.TaskStatusPending,
		})
		ws.Attachments = append(ws.Attachments, workspace.Attachment{
			Title: "File " + string(rune('0'+i)),
			Type:  workspace.AttachmentTypeOther,
			File: &workspace.AttachmentFileMeta{
				Name: "file-" + string(rune('0'+i)) + ".txt",
				Mime: "text/plain",
			},
		})
		ws.DirectoryReferences = append(ws.DirectoryReferences, workspace.DirectoryReference{
			Name: "Dir " + string(rune('0'+i)),
			Path: "/tmp/dir-" + string(rune('0'+i)),
		})
	}

	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	sessionStore := &mockWorkspaceSnapshotSessionStore{}
	for i := 1; i <= 6; i++ {
		sessionStore.notes = append(sessionStore.notes, session.WorkspaceNoteListItem{
			ID:      "note-" + string(rune('0'+i)),
			Name:    "Note " + string(rune('0'+i)),
			Preview: strings.Repeat("B", workspaceSnapshotPreviewLimit+10),
		})
		sessionStore.sessions = append(sessionStore.sessions, session.SessionListItem{
			Title:     "Session " + string(rune('0'+i)),
			AgentName: "Ori",
			UpdatedAt: time.Date(2026, time.March, i, 9, 0, 0, 0, time.UTC),
		})
	}

	prompt := buildWorkspaceSnapshotPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	}, wsStore, sessionStore)

	if !strings.Contains(prompt, strings.Repeat("A", workspaceSnapshotTextLimit-3)+"...") {
		t.Fatalf("expected workspace name truncation, got %q", prompt)
	}
	for _, unexpected := range []string{"Task 6", "Note 6", "file-6.txt", `Directory: "Dir 6"`, `Session: "Session 6"`} {
		if strings.Contains(prompt, unexpected) {
			t.Fatalf("expected capped snapshot to omit %q, got %q", unexpected, prompt)
		}
	}
	if !strings.Contains(prompt, strings.Repeat("B", workspaceSnapshotPreviewLimit-3)+"...") {
		t.Fatalf("expected note preview truncation, got %q", prompt)
	}
}

func TestSetWorkspaceStore_SetsHandlerAndKeepsWorkspaceCommandsWorking(t *testing.T) {
	st := newPreflightStore("Ori", &agent.Agent{})
	h := NewHandler(st, nil)
	wsStore := workspace.NewInMemoryStore()
	ws := workspace.NewWorkspace(workspace.CreateWorkspaceParams{
		Name:   "Command Workspace",
		Agents: []string{"Ori"},
	})
	if err := wsStore.Save(ws); err != nil {
		t.Fatalf("failed to save workspace: %v", err)
	}

	h.SetWorkspaceStore(wsStore)
	if h.workspaceStore != wsStore {
		t.Fatalf("expected handler workspace store to be set")
	}
	if h.commandHandler.workspaceStore != wsStore {
		t.Fatalf("expected command handler workspace store to be set")
	}

	runtimePrompt := h.buildRuntimeSystemPrompt(context.Background(), normalizedChatRouteContext{
		Surface:     "workspace_detail",
		PagePath:    "/workspaces/" + ws.ID,
		WorkspaceID: ws.ID,
	})
	if !strings.Contains(runtimePrompt, "Command Workspace") {
		t.Fatalf("expected runtime prompt to include workspace name, got %q", runtimePrompt)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/chat", nil)
	rec := httptest.NewRecorder()
	h.commandHandler.HandleWorkspace(rec, req, "")

	if body := rec.Body.String(); !strings.Contains(body, "Command Workspace") {
		t.Fatalf("expected /workspace command response to include workspace name, got %q", body)
	}
}
