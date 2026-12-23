package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func missionAnswerWithMove(move string) string {
	return `{"assessment": "a", "items": [{"kind": "task", "title": "Sort the songs", "why": "The manager's words", "move": ` + move + `}, {"kind": "task", "title": "Another"}]}`
}

// A move in an answer is read strictly, and one Ori cannot run never rejects the
// item or fails the run: it says why.
func TestParseMissionMove(t *testing.T) {
	many := make([]string, MissionMoveMaxItems+1)
	for i := range many {
		many[i] = fmt.Sprintf("Item %d", i)
	}
	over, _ := json.Marshal(map[string]any{"moves": []MoveGroup{{Into: "All", Items: many}}})
	full, _ := json.Marshal(map[string]any{"moves": []MoveGroup{{Into: "All", Items: many[1:]}}})
	for name, c := range map[string]struct {
		move   string
		groups []MoveGroup
		cannot string // part of the reason; "" with no groups is no move at all
	}{
		"none":                        {move: `null`},
		"empty":                       {move: `{}`},
		"two folders":                 {move: `{"moves":[{"into":"Done","items":["A (live)","곡 하나"]},{"into":"Open/","items":["B [v2]/"]}]}`, groups: []MoveGroup{{"Done", []string{"A (live)", "곡 하나"}}, {"Open", []string{"B [v2]"}}}},
		"one folder twice":            {move: `{"moves":[{"into":"Done","items":["A","A"]},{"into":"Done","items":["B"]},{"into":"Empty","items":[]}]}`, groups: []MoveGroup{{"Done", []string{"A", "B"}}}},
		"at the bound":                {move: string(full), groups: []MoveGroup{{"All", many[1:]}}},
		"over the bound":              {move: string(over), cannot: "It names 501 items, and one move holds at most 500."},
		"not an object":               {move: `"put them away"`, cannot: "could not read"},
		"unknown field":               {move: `{"moves":[{"into":"Done","items":["A"]}],"overwrite":true}`, cannot: "could not read"},
		"no items":                    {move: `{"moves":[{"into":"Done","items":[]}]}`, cannot: "could not read"},
		"blank name":                  {move: `{"moves":[{"into":"Done","items":[" "]}]}`, cannot: "could not read"},
		"climbs out":                  {move: `{"moves":[{"into":"../Elsewhere","items":["A"]}]}`, cannot: "“../Elsewhere” is outside the work folder"},
		"absolute":                    {move: `{"moves":[{"into":"Done","items":["/etc/hosts"]}]}`, cannot: "“/etc/hosts” is outside the work folder"},
		"climbs back in":              {move: `{"moves":[{"into":"Done","items":["A/../../B"]}]}`, cannot: "outside the work folder"},
		"not plain":                   {move: `{"moves":[{"into":"Done","items":["./A"]}]}`, cannot: "not a name Ori can match exactly"},
		"deep item":                   {move: `{"moves":[{"into":"Done","items":["A/mix.wav"]}]}`, cannot: "“A/mix.wav” is not directly inside"},
		"deep folder":                 {move: `{"moves":[{"into":"Done/2026","items":["A"]}]}`, cannot: "“Done/2026” is not directly inside"},
		"hidden":                      {move: `{"moves":[{"into":"Done","items":[".git"]}]}`, cannot: "“.git” is hidden"},
		"Ori's own":                   {move: `{"moves":[{"into":"Done","items":["workspace.json"]}]}`, cannot: "one of Ori’s own"},
		"renames":                     {move: `{"moves":[{"into":"Done","items":[{"from":"A","to":"A final"}]}]}`, cannot: "without renaming"},
		"from and to":                 {move: `{"moves":[{"from":"A","to":"Done/A final"}]}`, cannot: "without renaming"},
		"to two folders":              {move: `{"moves":[{"into":"Done","items":["A"]},{"into":"Open","items":["A"]}]}`, cannot: "It sends “A” to two folders."},
		"one folder in two spellings": {move: `{"moves":[{"into":"Done","items":["A"]},{"into":"done","items":["B"]}]}`, cannot: "keeps as one folder"},
		"into itself":                 {move: `{"moves":[{"into":"A","items":["A"]}]}`, cannot: "It would move “A” and also move things into it."},
		"moves a folder it fills":     {move: `{"moves":[{"into":"A","items":["B"]},{"into":"C","items":["a"]}]}`, cannot: "It would move “a” and also move things into it."},
	} {
		t.Run(name, func(t *testing.T) {
			out, err := ParseMissionRunOutput("ws", "run", missionAnswerWithMove(c.move))
			if err != nil || out.Rejected != 0 || len(out.Tasks) != 2 {
				t.Fatalf("the answer did not survive its move: %v %+v", err, out)
			}
			if out.Tasks[0].Why != "The manager's words" || out.Tasks[1].Move != nil {
				t.Fatalf("tasks = %+v", out.Tasks)
			}
			move := out.Tasks[0].Move
			if c.groups == nil && c.cannot == "" {
				if move != nil {
					t.Fatalf("a move from nothing: %+v", move)
				}
				return
			}
			if move == nil || !reflect.DeepEqual(move.Groups, c.groups) || (move.Cannot == "") != (c.cannot == "") || !strings.Contains(move.Cannot, c.cannot) {
				t.Fatalf("move = %+v, want %+v / %q", move, c.groups, c.cannot)
			}
		})
	}
}

// Older shapes read as before, and a finding never carries a move.
func TestParseMissionMove_OlderAnswersReadAsBefore(t *testing.T) {
	out, err := ParseMissionRunOutput("ws", "run", `{"items":[{"kind":"task","title":"A"},{"kind":"finding","title":"B","move":{"moves":7}}]}`)
	if err != nil || out.Rejected != 0 || len(out.Tasks) != 1 || out.Tasks[0].Move != nil || len(out.Findings) != 1 {
		t.Fatalf("%v %+v", err, out)
	}
	out, err = ParseMissionRunOutput("ws", "run", `[{"title":"Old finding"}]`)
	if err != nil || len(out.Findings) != 1 {
		t.Fatalf("%v %+v", err, out)
	}
}

func TestMissionPromptOffersAMoveOnlyWithAWorkFolder(t *testing.T) {
	prompt := func(origin string, folders ...string) string {
		return BuildMissionSystemPrompt(MissionPromptInputs{Mission: "Tidy", CycleOrdinal: 2, Origin: origin, WorkFolders: folders})
	}
	one := prompt("", "Songs")
	for _, want := range []string{`own work folder is "Songs"`, WorkFolderListToolName, `"move": {"moves": [`, "at most 500 items", "You move nothing"} {
		if !strings.Contains(one, want) {
			t.Errorf("the prompt lacks %q", want)
		}
	}
	if two := prompt("", "Songs", "Old songs"); !strings.Contains(two, `["Songs" "Old songs"]`) || !strings.Contains(two, `"move": {"folder": string, "moves"`) {
		t.Error("two folders are not told apart")
	}
	for name, text := range map[string]string{"no folder": prompt(""), "a first look": prompt(MissionOriginHireFirstLook, "Songs")} {
		if strings.Contains(text, `"move"`) || strings.Contains(text, WorkFolderListToolName) {
			t.Errorf("%s is offered a move", name)
		}
	}
}

func TestNewTicketMove_NamesOneWorkFolderOrSaysWhy(t *testing.T) {
	songs, old := WorkFolder{WorkspaceID: "a", DirID: "1", Name: "Songs"}, WorkFolder{WorkspaceID: "b", DirID: "2", Name: "Old"}
	groups := []MoveGroup{{"Done", []string{"A"}}}
	for name, c := range map[string]struct {
		move    MissionMove
		folders []WorkFolder
		dir     string
		cannot  string
	}{
		"the only one": {move: MissionMove{Groups: groups}, folders: []WorkFolder{songs}, dir: "1"},
		"named":        {move: MissionMove{Folder: "Old", Groups: groups}, folders: []WorkFolder{songs, old}, dir: "2"},
		"not named":    {move: MissionMove{Groups: groups}, folders: []WorkFolder{songs, old}, cannot: "does not say which"},
		"another":      {move: MissionMove{Folder: "Desktop", Groups: groups}, folders: []WorkFolder{songs}, cannot: "“Desktop” is not a work folder"},
		"none":         {move: MissionMove{Groups: groups}, cannot: "no work folder of its own"},
		"already a no": {move: MissionMove{Cannot: "Because."}, folders: []WorkFolder{songs}, dir: "1", cannot: "Because."},
	} {
		t.Run(name, func(t *testing.T) {
			stored := NewTicketMove(&c.move, c.folders)
			if stored.Folder.DirID != c.dir || !strings.Contains(stored.Cannot, c.cannot) || (c.cannot == "") != (stored.Cannot == "") || (len(stored.Groups) == 0) != (c.cannot != "") {
				t.Fatalf("stored = %+v", stored)
			}
			// It reads back from a record that went through JSON, as a store's does.
			task := &Task{SourceType: TicketSourceGoalSuggestion, Context: map[string]any{TicketMoveContextKey: stored.Context()}}
			if got := ticketMoveOf(task); got == nil || got.Folder != stored.Folder || got.Cannot != stored.Cannot || !reflect.DeepEqual(got.Groups, stored.Groups) {
				t.Fatalf("read back %+v, want %+v", got, stored)
			}
		})
	}
	if ticketMoveOf(&Task{SourceType: "manual", Context: map[string]any{TicketMoveContextKey: map[string]any{}}}) != nil {
		t.Fatal("a ticket no goal run suggested reads as a move ticket")
	}
	if got := ticketMoveOf(&Task{SourceType: TicketSourceGoalSuggestion, Context: map[string]any{TicketMoveContextKey: "broken"}}); got == nil || got.Cannot == "" {
		t.Fatalf("a broken record = %+v", got)
	}
}

// A move is kept beside the reason, so a ticket with one and a ticket stored
// before moves existed both read as unedited, and editing keeps the move.
func TestMoveTicketDetailsReadAsUnedited(t *testing.T) {
	s := MissionTaskSuggestion{Title: "T", Why: "w", Move: &MissionMove{Groups: []MoveGroup{{"Done", []string{"A"}}}}}
	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	details := MissionSuggestionDetails(s, "run", at)
	if s.Move = nil; details != MissionSuggestionDetails(s, "run", at) || !SuggestionDetailsUnchanged(details, MissionSuggestionContext(s, "run")) {
		t.Fatalf("details = %q", details)
	}
}

// WorkFolders is the backup check's folder as Files lists it, never another link.
func TestWorkFolders(t *testing.T) {
	f := newMoveFixture(t)
	tool := t.TempDir()
	if err := f.store.Update(f.id, func(w *Workspace) error {
		for _, ref := range []DirectoryReference{{ID: "tool", Name: "Tool", Path: tool, Purpose: "capability"}, {ID: "other", Name: "Other", Path: t.TempDir()}} {
			if err := w.AddDirectoryReference(ref); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ws, err := f.store.Get(f.id)
	if err != nil {
		t.Fatal(err)
	}
	folders := WorkFolders(f.store, ws)
	if len(folders) != 1 || folders[0].DirID != "project" || folders[0].WorkspaceID != f.id || folders[0].Name != "Original" {
		t.Fatalf("folders = %+v", folders)
	}

	// A project folder inside Ori's own workspace folder is not one.
	own, err := f.store.GetFolderPath(f.id)
	if err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(own, "project")
	if err := os.MkdirAll(inside, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Update(f.id, func(w *Workspace) error {
		ref, err := w.GetDirectoryReference("project")
		if err != nil {
			return err
		}
		next := *ref
		next.Path = inside
		return w.UpdateDirectoryReference(next)
	}); err != nil {
		t.Fatal(err)
	}
	ws, _ = f.store.Get(f.id)
	if folders := WorkFolders(f.store, ws); len(folders) != 0 {
		t.Fatalf("Ori's own folder is a work folder: %+v", folders)
	}
}

// baseFixture is a Base with one library root that its station links.
func baseFixture(t *testing.T) (*FileStore, string) {
	t.Helper()
	store, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	root := filepath.Join(t.TempDir(), "Songs")
	for _, name := range []string{"Song A", "Song B/stems", ".hidden"} {
		if err := os.MkdirAll(filepath.Join(root, name), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "notes.txt"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	base := homeLibraryFixture(t, []map[string]any{{"id": "r", "path": root}}, nil)
	base.Kind = "group"
	station := NewWorkspace(CreateWorkspaceParams{Name: "Songs"})
	station.ID, station.ParentID = "station", base.ID
	if err := station.AddDirectoryReference(DirectoryReference{ID: "anchor", WorkspaceID: "station", Name: "Songs", Path: root}); err != nil {
		t.Fatal(err)
	}
	for _, ws := range []*Workspace{base, station} {
		if err := store.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	return store, root
}

// A Base's own folder is linked by its station. The ordinary directory tools do
// not reach it, so a goal run lists it with its own read, by name only.
func TestWorkFolderList_ListsABasesOwnFolder(t *testing.T) {
	store, root := baseFixture(t)
	base, err := store.Get("home")
	if err != nil {
		t.Fatal(err)
	}
	folders := WorkFolders(store, base)
	if len(folders) != 1 || folders[0].WorkspaceID != "station" || folders[0].DirID != "anchor" {
		t.Fatalf("folders = %+v", folders)
	}
	goalRun := func(origin string) Task {
		return Task{WorkspaceID: "home", Context: map[string]any{MissionTaskContextOriginKey: MissionTaskContextOriginValue, MissionTaskContextRunOriginKey: origin}}
	}
	if len(goalRunTools(store, Task{WorkspaceID: "home"})) != 0 || len(goalRunTools(store, goalRun(MissionOriginHireFirstLook))) != 0 {
		t.Fatal("only a goal run that has a folder gets the tool")
	}
	tools := goalRunTools(store, goalRun(MissionOriginManual))
	if len(tools) != 1 {
		t.Fatalf("tools = %d", len(tools))
	}
	name := tools[0].Definition().Name
	if effect, ok := NativeToolSideEffect(name); !ok || effect != SideEffectRead {
		t.Fatalf("%s is %q", name, effect)
	}
	got, err := tools[0].Call(context.Background(), `{}`)
	if err != nil || got != `{"folder":"Songs","count":3,"entries":[{"name":"Song A","kind":"folder"},{"name":"Song B","kind":"folder"},{"name":"notes.txt","kind":"file"}]}` {
		t.Fatalf("list: %v %s", err, got)
	}
	if got, err = tools[0].Call(context.Background(), `{"folder":"Songs","path":"Song B/"}`); err != nil || !strings.Contains(got, `"stems"`) {
		t.Fatalf("inside: %v %s", err, got)
	}
	for _, args := range []string{`{"path":"../"}`, `{"path":"/etc"}`, `{"path":".hidden"}`, `{"path":"notes.txt"}`, `{"folder":"Desktop"}`} {
		if got, err := tools[0].Call(context.Background(), args); err == nil || strings.Contains(err.Error(), root) {
			t.Errorf("%s: %v %s", args, err, got)
		}
	}
}

// Every start path refuses a move ticket, in Backlog and in Ready alike, whether
// or not Ori can run the move.
func TestMoveTicketIsNeverRun(t *testing.T) {
	for _, state := range []TicketState{TicketStateBacklog, TicketStateReady, TicketStateInProgress, TicketStateReview} {
		task := &Task{SourceType: TicketSourceGoalSuggestion, TicketState: state, Context: map[string]any{TicketMoveContextKey: (&TicketMove{Cannot: "No."}).Context()}}
		for name, err := range map[string]error{"not backlog": RequireTaskNotBacklog(task, "run"), "runnable": RequireTicketRunnable(task, "run"), "schedule": scheduledFiringRefusal(task)} {
			if !errors.Is(err, ErrBacklogTaskNotRunnable) || !strings.Contains(err.Error(), "review its move in Files") {
				t.Errorf("%s in %s: %v", name, state, err)
			}
		}
	}
	if err := RequireTaskNotBacklog(&Task{SourceType: TicketSourceGoalSuggestion, TicketState: TicketStateReady}, "run"); err != nil {
		t.Errorf("an ordinary suggestion is refused: %v", err)
	}
}
