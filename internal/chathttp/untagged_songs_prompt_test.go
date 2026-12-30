package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The lead brings up tagging (lead-brings-up-tags 2.0): only the Base's own
// bound lead, in the owner's own Base chat, is told how many songs have no
// tags: with the conversation's first message, and again only when a later
// message asks about tags. In every other case nothing is added.

type untaggedSessions struct {
	session.HybridStore
	sessions map[string]*session.Session
	messages map[string][]session.Message
	broken   bool
}

func (s *untaggedSessions) GetSession(_ context.Context, id string) (*session.Session, error) {
	if item := s.sessions[id]; item != nil {
		return item, nil
	}
	return nil, session.ErrSessionNotFound
}

func (s *untaggedSessions) GetMessages(_ context.Context, id string) ([]session.Message, error) {
	if s.broken {
		return nil, errors.New("unreadable")
	}
	return s.messages[id], nil
}

type untaggedFixture struct {
	h        *Handler
	file     *workspace.FileStore
	home     *workspace.Workspace
	scope    projectlibrary.Scope
	library  *projectlibrary.Store
	sessions *untaggedSessions
	writable bool
	field    string
}

func newUntaggedFixture(t *testing.T) *untaggedFixture {
	t.Helper()
	file, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Music Base"})
	home.OwnerUserID = "local"
	key := workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "music-project-management", ProgramID: "music-producer-assistant"}
	home.AgentInstances = []workspace.AgentInstance{{ID: "lead-instance", Name: "Lead", RoleID: "portfolio_manager"},
		{ID: "sample-instance", Name: "Sample", RoleID: "sample_library_manager"}}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		SchemaVersion: workspace.AssistantProgramStateSchemaVersion, PluginAvailable: true, Key: key,
		Declaration: &workspace.AssistantProgramDeclaration{Roles: []workspace.AssistantProgramRoleSpec{
			{ID: "portfolio_manager", Label: "Lead", Scope: workspace.AssistantRoleScopeHome, Required: true, Primary: true},
			{ID: "sample_library_manager", Scope: workspace.AssistantRoleScopeHome}}},
		HomeBindings: workspace.AssistantRoleBindingSet{StateRevision: 1, Bindings: []workspace.AssistantRoleBinding{
			{RoleID: "portfolio_manager", AgentInstanceID: "lead-instance", AgentName: "Lead"},
			{RoleID: "sample_library_manager", AgentInstanceID: "sample-instance", AgentName: "Sample"}}},
		ProjectCardWords: &workspace.ProjectCardWords{PluginID: key.PluginID, Version: "0.13.0", Noun: "Song",
			NounPlural: "Songs", RosterTitle: "Songs and assistants",
			Fields: []workspace.ProjectCardWordsField{{ID: "tags", Label: "Tags", Kind: "tags"}}},
	})
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Lead", "Sample"} {
		if err := file.SaveWorkspaceAgent(home.ID, name, &agent.Agent{}); err != nil {
			t.Fatal(err)
		}
	}
	f := &untaggedFixture{file: file, home: home, writable: true, field: "tags",
		scope: projectlibrary.Scope{OwnerUserID: "local", HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}}
	evidence := func(projectlibrary.Scope, *workspace.Workspace) bool { return f.writable }
	f.library = projectlibrary.NewStore(file).WithProviderEvidence(evidence)
	review, err := f.library.ReviewInitialize(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.library.CommitInitialize(f.scope, review.Token, "untagged-init"); err != nil {
		t.Fatal(err)
	}
	// Three songs in one connected folder, as a scan lists them.
	doc, err := f.library.Read(f.scope)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	doc.Roots = append(doc.Roots, projectlibrary.Root{ID: "songs", Path: t.TempDir(), FileIdentity: "songs", Revision: 1, ApprovedAt: now})
	doc.Scans = append(doc.Scans, projectlibrary.Scan{ID: "listed", RootID: "songs", RootRevision: 1,
		RootDigest: strings.Repeat("0", 64), ResultDigest: strings.Repeat("0", 64), Status: "complete", StartedAt: now, FinishedAt: &now})
	for _, id := range []string{"midnight-drive", "glass-harbor", "slow-river"} {
		doc.Entries = append(doc.Entries, projectlibrary.Entry{ID: id, Revision: 1, Fields: projectlibrary.Fields{DisplayName: id},
			Observations: []projectlibrary.Observation{{RootID: "songs", RelativeFolder: id, FileIdentity: "folder:" + id,
				Format: "reaper", Alternates: []string{id + ".rpp"}, Availability: "available", ScanID: "listed",
				ScannedAt: now, FileModifiedAt: now}}})
	}
	doc.Revision++
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Update(home.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		state.ProjectLibrary = encoded
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// One tagged, one passed in a round (still untagged), one never asked.
	yes := true
	if _, err := f.library.CommitBulkFields(f.scope, []projectlibrary.BulkFieldsEntry{
		{EntryID: "midnight-drive", Tags: &projectlibrary.TagsPatch{ID: "tags", Add: []string{"darkwave"}}},
		{EntryID: "glass-harbor", Pass: &yes},
	}, projectlibrary.FieldsPatch{}, "untagged-fixture", "local"); err != nil {
		t.Fatal(err)
	}
	f.sessions = &untaggedSessions{
		sessions: map[string]*session.Session{
			"first": {ID: "first", FolderID: home.ID, AgentName: "Lead"},
			"later": {ID: "later", FolderID: home.ID, AgentName: "Lead"},
		},
		messages: map[string][]session.Message{
			"first": {{Role: session.RoleUser, Content: "What should I work on?"}},
			"later": {{Role: session.RoleUser, Content: "hi"}, {Role: session.RoleAssistant, Content: "Hello"},
				{Role: session.RoleUser, Content: "and now?"}},
		},
	}
	f.h = &Handler{workspaceStore: file, sessionStore: f.sessions, userProvider: userprofile.LocalUserProvider{},
		projectLibraryEvidence: evidence, homeTagsField: func(projectlibrary.Scope) string { return f.field }}
	return f
}

// turn is one chat turn's inputs, as ChatHandler resolves them for the lead.
type untaggedTurn struct {
	r         *http.Request
	requested *chatRouteContext
	route     normalizedChatRouteContext
	who       executionAgentResolution
	ag        *resolvedChatAgent
	session   string
	question  string
}

func (f *untaggedFixture) turn(sessionID, question string) *untaggedTurn {
	r := httptest.NewRequest(http.MethodPost, "http://localhost:9941/api/chat", nil)
	r.RemoteAddr = "127.0.0.1:1200"
	r.Header.Set("Origin", "http://localhost:9941")
	requested := &chatRouteContext{WorkspaceID: f.home.ID, Surface: "workspace_chat"}
	route := normalizeChatRouteContext(requested)
	route.AgentName = "Lead"
	tools := NewWorkspaceToolProvider(nil, f.file, f.home.ID)
	tools.SetExecutingAgent("Lead")
	tools.SetExecutingInstanceID("lead-instance")
	tools.ownerHomeChat = true
	return &untaggedTurn{r: r, requested: requested, route: route,
		who: executionAgentResolution{Name: "Lead", Source: executionAgentSourceWorkspaceEntry},
		ag:  &resolvedChatAgent{Agent: &agent.Agent{}, WorkspaceCopy: true, WorkspaceTools: tools}, session: sessionID, question: question}
}

func (f *untaggedFixture) line(turn *untaggedTurn) string {
	return f.h.baseManagerPrompt(context.Background(), turn.r, turn.requested, turn.route, turn.who, turn.ag, turn.session, turn.question)
}

func TestUntaggedSongsPrompt_FirstMessageOnlyAndAFreshCountWhenAsked(t *testing.T) {
	f := newUntaggedFixture(t)
	first := f.line(f.turn("first", "What should I work on?"))
	for _, want := range []string{"Right now, 2 songs in this Base have no tags.",
		"mention this once", "song list's Add tags", "You cannot set, suggest or remove tags in chat",
		"only their Save applies them", "You cannot see an individual song's tags in chat"} {
		if !strings.Contains(first, want) {
			t.Fatalf("first message line lacks %q:\n%s", want, first)
		}
	}
	// A count and the Base's words: no song, no tag, no kind, no path.
	for _, never := range []string{"midnight", "glass", "slow-river", "darkwave", "Genre", "/", ".rpp"} {
		if strings.Contains(first, never) {
			t.Fatalf("the line names %q:\n%s", never, first)
		}
	}
	// A later message of the same conversation that does not ask: nothing.
	if got := f.line(f.turn("later", "Can you summarize my week?")); got != "" {
		t.Fatalf("said again on a later message:\n%s", got)
	}
	// A later message that asks about tags: the count read now.
	for _, question := range []string{"How many songs are still untagged?", "Which ones need tags?", "tagging: done yet?"} {
		got := f.line(f.turn("later", question))
		if !strings.Contains(got, "2 songs in this Base have no tags") || !strings.Contains(got, "newer than any number said earlier") {
			t.Fatalf("%q: %s", question, got)
		}
	}
	for _, question := range []string{"What about the stage?", "Play the heartbeat one", "Give me the tagline"} {
		if got := f.line(f.turn("later", question)); got != "" {
			t.Fatalf("%q is not about tags: %s", question, got)
		}
	}
	if got := f.line(f.turn("later", "What tags are on Midnight Drive?")); !strings.Contains(got, "tools omit them even when saved") || strings.Contains(got, "darkwave") {
		t.Fatalf("chat should explain its limit without naming any saved tags: %s", got)
	}
	// One song left (a passed song still counts).
	if _, err := f.library.CommitBulkFields(f.scope, []projectlibrary.BulkFieldsEntry{
		{EntryID: "slow-river", Tags: &projectlibrary.TagsPatch{ID: "tags", Add: []string{"ambient"}}},
	}, projectlibrary.FieldsPatch{}, "untagged-one-left", "local"); err != nil {
		t.Fatal(err)
	}
	if got := f.line(f.turn("first", "hello")); !strings.Contains(got, "1 song in this Base has no tags.") {
		t.Fatalf("one song: %s", got)
	}
	// Every song tagged: a new conversation hears nothing; a question later in
	// a conversation that heard a number gets the new one, none.
	if _, err := f.library.CommitBulkFields(f.scope, []projectlibrary.BulkFieldsEntry{
		{EntryID: "glass-harbor", Tags: &projectlibrary.TagsPatch{ID: "tags", Add: []string{"ambient"}}},
	}, projectlibrary.FieldsPatch{}, "untagged-none-left", "local"); err != nil {
		t.Fatal(err)
	}
	if got := f.line(f.turn("first", "Which songs need tags?")); got != "" {
		t.Fatalf("nothing untagged changed a first message:\n%s", got)
	}
	if got := f.line(f.turn("later", "hello again")); got != "" {
		t.Fatalf("nothing untagged changed a later message:\n%s", got)
	}
	if got := f.line(f.turn("later", "Any songs left without tags?")); !strings.Contains(got, "every song in this Base has tags now") ||
		strings.Contains(got, "cannot set") {
		t.Fatalf("a stale number must not stand: %s", got)
	}
}

func TestUntaggedSongsPrompt_OnlyTheBasesOwnLeadInTheOwnersBaseChat(t *testing.T) {
	for name, change := range map[string]func(*untaggedFixture, *untaggedTurn){
		"another agent of the Base": func(_ *untaggedFixture, turn *untaggedTurn) {
			turn.who.Name = "Sample"
			turn.ag.WorkspaceTools.SetExecutingAgent("Sample")
			turn.ag.WorkspaceTools.SetExecutingInstanceID("sample-instance")
			turn.route.AgentName = "Sample"
		},
		"a global agent of the same name": func(_ *untaggedFixture, turn *untaggedTurn) { turn.ag.WorkspaceCopy = false },
		"a compatibility fallback": func(_ *untaggedFixture, turn *untaggedTurn) {
			turn.who.Source = executionAgentSourceFallbackFirst
		},
		"a ticket":                  func(_ *untaggedFixture, turn *untaggedTurn) { turn.ag.WorkspaceTools.SetTaskID("ticket") },
		"a task route":              func(_ *untaggedFixture, turn *untaggedTurn) { turn.route.TaskID = "ticket" },
		"a task run":                func(_ *untaggedFixture, turn *untaggedTurn) { turn.ag.WorkspaceTools.runTaskID = "run" },
		"a background turn":         func(_ *untaggedFixture, turn *untaggedTurn) { turn.ag.WorkspaceTools.ownerHomeChat = false },
		"a mission or task surface": func(_ *untaggedFixture, turn *untaggedTurn) { turn.route.Surface = "workspace_task" },
		"a scan review": func(_ *untaggedFixture, turn *untaggedTurn) {
			turn.ag.WorkspaceTools.SetManagerRun(projectlibrary.ManagerRunContext{ScanID: "scan", Model: "m"})
		},
		"another origin":           func(_ *untaggedFixture, turn *untaggedTurn) { turn.r.Header.Set("Origin", "http://foreign.test") },
		"a rerouted chat":          func(_ *untaggedFixture, turn *untaggedTurn) { turn.requested.WorkspaceID = "elsewhere" },
		"another agent's session":  func(f *untaggedFixture, _ *untaggedTurn) { f.sessions.sessions["first"].AgentName = "Sample" },
		"a song workspace session": func(f *untaggedFixture, _ *untaggedTurn) { f.sessions.sessions["first"].FolderID = "song" },
		"no conversation":          func(_ *untaggedFixture, turn *untaggedTurn) { turn.session = "" },
		"no tags field":            func(f *untaggedFixture, _ *untaggedTurn) { f.field = "" },
		"a read-only Base":         func(f *untaggedFixture, _ *untaggedTurn) { f.writable = false },
		"unreadable messages":      func(f *untaggedFixture, _ *untaggedTurn) { f.sessions.broken = true },
		"the lead unbound": func(f *untaggedFixture, _ *untaggedTurn) {
			if err := f.file.Update(f.home.ID, func(ws *workspace.Workspace) error {
				state := ws.GetAssistantProgramState()
				state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: 2}
				ws.SetAssistantProgramState(state)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newUntaggedFixture(t)
			if baseline := f.line(f.turn("first", "hello")); !strings.Contains(baseline, "2 songs") {
				t.Fatalf("baseline: %q", baseline)
			}
			turn := f.turn("first", "How many songs have no tags?")
			change(f, turn)
			if got := f.line(turn); got != "" {
				t.Fatalf("%s was told:\n%s", name, got)
			}
		})
	}
}

func TestAsksAboutTags_WholeWordsOfTheFieldAndTag(t *testing.T) {
	for _, tc := range []struct {
		question, label string
		want            bool
	}{
		{"How many songs have no tags?", "tags", true},
		{"untagged songs?", "tags", true},
		{"Tag them for me", "tags", true},
		{"Are they tagged yet", "tags", true},
		{"Which songs have no labels?", "labels", true},
		{"anything unlabeled?", "labels", true},
		{"My heartbeat track", "tags", false},
		{"Write a tagline", "tags", false},
		{"Fix the stage", "tags", false},
	} {
		if got := asksAboutTags(tc.question, tc.label); got != tc.want {
			t.Errorf("%q (%s) = %v", tc.question, tc.label, got)
		}
	}
}

func TestBaseGuideOnlyInLocalManagerConversation(t *testing.T) {
	for _, kind := range []string{"group", "workspace"} {
		t.Run(kind, func(t *testing.T) { checkGuideConversation(t, kind) })
	}
}

func checkGuideConversation(t *testing.T, kind string) {
	file, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Garden"})
	home.OwnerUserID, home.Kind = "local", kind
	if kind == "workspace" {
		home.SharedData = map[string]any{workspace.AnchorDirectoryReferenceIDKey: "ref", workspace.EverydayRootKey: "identity"}
	}
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	f := &untaggedFixture{file: file, home: home, h: &Handler{workspaceStore: file, userProvider: userprofile.LocalUserProvider{},
		sessionStore: &untaggedSessions{sessions: map[string]*session.Session{"first": {ID: "first", FolderID: home.ID, AgentName: "Lead"}}}}}
	f.h.SetBaseGuideContext(func(_ context.Context, owner, id, name, instance string) string {
		if owner != "local" || id != f.home.ID || name != "Lead" || instance != "lead-instance" {
			t.Fatal("wrong binding")
		}
		return "reviewed purpose"
	})
	read := func(turn *untaggedTurn) string {
		return f.h.baseManagerPrompt(t.Context(), turn.r, turn.requested, turn.route, turn.who, turn.ag, turn.session, turn.question)
	}
	if got := read(f.turn("first", "help")); got != "reviewed purpose" {
		t.Fatalf("missing context: %q", got)
	}
	for name, change := range map[string]func(*untaggedTurn){
		"global":       func(turn *untaggedTurn) { turn.ag.WorkspaceCopy = false },
		"other origin": func(turn *untaggedTurn) { turn.r.Header.Set("Origin", "https://example.com") },
		"ticket":       func(turn *untaggedTurn) { turn.route.TaskID = "other" },
		"session":      func(turn *untaggedTurn) { turn.session = "other" },
		"unbound":      func(turn *untaggedTurn) { turn.ag.WorkspaceTools.SetExecutingInstanceID("") },
	} {
		turn := f.turn("first", "help")
		change(turn)
		if read(turn) != "" {
			t.Errorf("leaked to %s", name)
		}
	}
}
