package workspacedashboard

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// The user dashboard's vocabulary is unchanged: the same six operations, and
// no Home read among them.
func TestUserDashboardKeepsItsSixOperations(t *testing.T) {
	want := []string{OpWorkspaceSummary, OpTasksList, OpNotesList, OpAgentsList, OpSessionsList, OpFilesList}
	if got := operationIDs(); !slices.Equal(got, want) {
		t.Fatalf("user dashboard operations = %v", got)
	}
	if len(operations()) != 6 {
		t.Fatalf("user dashboard policies = %d", len(operations()))
	}
}

// Every group grants real, read-only operations, and every operation belongs
// to exactly one group or one screen, so the broker can always name what it
// refused.
func TestDataGroupsGrantReadOnlyOperations(t *testing.T) {
	all := allOperations()
	seen := map[string]string{}
	for _, group := range DataGroups() {
		if group.Label == "" || group.Detail == "" || len(group.Operations) == 0 {
			t.Fatalf("group %q is not described: %+v", group.ID, group)
		}
		for _, id := range group.Operations {
			operation, ok := all[id]
			if !ok || operation.Policy != workspacesurface.PolicyReadOnly {
				t.Fatalf("group %q grants %q = %+v (known %v)", group.ID, id, operation, ok)
			}
			if other, dup := seen[id]; dup {
				t.Fatalf("operation %q is in %q and %q", id, other, group.ID)
			}
			seen[id] = group.ID
			if owner, ok := GroupForOperation(id); !ok || owner != group.ID {
				t.Fatalf("GroupForOperation(%q) = %q, %v", id, owner, ok)
			}
		}
	}
	if len(seen)+len(Screens()) != len(all) {
		t.Fatalf("%d operations, %d in groups and %d screens", len(all), len(seen), len(Screens()))
	}
	if _, ok := GroupForOperation("workspace.secrets.read"); ok {
		t.Fatal("an unknown operation was given a group")
	}
	ids, policies := OperationsForGroups([]string{GroupHomeProjects, "nope", GroupTickets, GroupHomeProjects})
	if !slices.Equal(ids, []string{OpHomeProjectsList, OpTasksList}) || len(policies) != 2 {
		t.Fatalf("OperationsForGroups = %v %v", ids, policies)
	}
}

type fakeHomeReader struct {
	projects HomeProjectsPage
	sheet    HomeSheetPage
	labels   HomeLabelsPage
	err      error
	pages    []HomePage
	// has are the project ids the Home's list holds; asked records each lookup.
	has   map[string]bool
	asked []string
	// fill is how the Home's filling stands; fills counts the reads of it.
	fill  HomeFill
	fills int
}

func (f *fakeHomeReader) Fill(context.Context, *workspace.Workspace) (HomeFill, error) {
	f.fills++
	return f.fill, f.err
}

func (f *fakeHomeReader) HasProject(_ context.Context, _ *workspace.Workspace, id string) (bool, error) {
	f.asked = append(f.asked, id)
	return f.has[id], f.err
}

func (f *fakeHomeReader) Labels(_ context.Context, _ *workspace.Workspace, page HomePage) (HomeLabelsPage, error) {
	f.pages = append(f.pages, page)
	return f.labels, f.err
}

func (f *fakeHomeReader) Projects(_ context.Context, _ *workspace.Workspace, page HomePage) (HomeProjectsPage, error) {
	f.pages = append(f.pages, page)
	return f.projects, f.err
}

func (f *fakeHomeReader) SheetRows(_ context.Context, _ *workspace.Workspace, page HomePage) (HomeSheetPage, error) {
	f.pages = append(f.pages, page)
	return f.sheet, f.err
}

func homeFixture() stubWorkspaces {
	home := &workspace.Workspace{ID: "home-1", Name: "Demo Home", Kind: "group"}
	home.SetAssistantProgramState(&workspace.AssistantProgramState{
		Key:              workspace.AssistantProgramKey{OwnerUserID: "local", PluginID: "dashboard-demo", ProgramID: "demo-home"},
		LinkedProjectIDs: []string{"project-a", "gone", "project-b", "project-trashed"},
	})
	project := func(id, name string, status workspace.WorkspaceStatus) *workspace.Workspace {
		ws := &workspace.Workspace{ID: id, Name: name, Status: status}
		ws.SetAssistantProjectLink(&workspace.AssistantProjectLink{StationWorkspaceID: "home-1"})
		return ws
	}
	return stubWorkspaces{
		"home-1":          home,
		"project-a":       project("project-a", "First song", workspace.StatusActive),
		"project-b":       project("project-b", "Second song", workspace.StatusActive),
		"project-trashed": project("project-trashed", "Old song", workspace.StatusTrashed),
		"plain":           {ID: "plain", Name: "Plain workspace"},
	}
}

func invokeHome(t *testing.T, runtime *Runtime, workspaceID, operation, input string) (json.RawMessage, error) {
	t.Helper()
	result, err := runtime.Invoke(context.Background(), workspacesurface.Invocation{
		Workspace: workspacesurface.WorkspaceContext{WorkspaceID: workspaceID},
		Operation: operation, Input: json.RawMessage(input),
	})
	if err != nil {
		return nil, err
	}
	policy := allOperations()[operation]
	if err := workspacesurface.ValidateOperationOutput(policy, result.Output); err != nil {
		t.Fatalf("%s output breaks its own schema: %v\n%s", operation, err, result.Output)
	}
	return result.Output, nil
}

// A Home read on an ordinary workspace, or on a project inside a Home, is
// refused with the fixed not_a_home code and reads nothing.
func TestHomeReadsRefuseAWorkspaceThatIsNotAHome(t *testing.T) {
	reader := &fakeHomeReader{}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	for _, workspaceID := range []string{"plain", "project-a"} {
		for _, operation := range []string{OpHomeProjectsList, OpHomeSheetRows, OpHomeLabelsRows, OpHomeFillStatus} {
			_, err := invokeHome(t, runtime, workspaceID, operation, `{}`)
			var refusal *workspacesurface.OperationRefusal
			if !errors.As(err, &refusal) || refusal.Code != CodeNotAHome {
				t.Fatalf("%s on %s error = %v", operation, workspaceID, err)
			}
			if code, _, ok := refusal.Public(); !ok || code != CodeNotAHome {
				t.Fatalf("refusal is not publishable: %+v", refusal)
			}
		}
	}
	if len(reader.pages) != 0 || reader.fills != 0 {
		t.Fatalf("the library was read for a workspace that is not a Home: %+v, %d fills", reader.pages, reader.fills)
	}
}

// Before a Home's library is set up, its projects are the project workspaces
// linked into it; a missing or trashed link is skipped, and paging works.
func TestHomeProjectsFallBackToLinkedProjects(t *testing.T) {
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(&fakeHomeReader{}) // library not initialized
	output, err := invokeHome(t, runtime, "home-1", OpHomeProjectsList, `{"limit":1}`)
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Projects    []homeProjectEntry `json:"projects"`
		Initialized bool               `json:"initialized"`
		NextCursor  string             `json:"next_cursor"`
	}
	if err := json.Unmarshal(output, &page); err != nil {
		t.Fatal(err)
	}
	if page.Initialized || len(page.Projects) != 1 || page.Projects[0].Name != "First song" ||
		page.Projects[0].Connection != "connected" || !strings.HasPrefix(page.NextCursor, linkedProjectCursor) {
		t.Fatalf("first page = %s", output)
	}
	output, err = invokeHome(t, runtime, "home-1", OpHomeProjectsList, `{"limit":50,"cursor":"`+page.NextCursor+`"}`)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(output), `"Second song"`) || strings.Contains(string(output), "Old song") ||
		strings.Contains(string(output), "next_cursor") {
		t.Fatalf("second page = %s", output)
	}

	// With no Home reader at all, the same fallback answers.
	bare := NewRuntime(homeFixture(), nil, nil)
	output, err = invokeHome(t, bare, "home-1", OpHomeProjectsList, `{}`)
	if err != nil || !strings.Contains(string(output), "First song") {
		t.Fatalf("no reader = %s, %v", output, err)
	}
}

func TestHomeProjectsFromTheLibraryAreClippedAndBounded(t *testing.T) {
	priority, wild := 3, 5000
	saved := time.Date(2026, 11, 30, 9, 0, 0, 0, time.FixedZone("x", 3600))
	reader := &fakeHomeReader{projects: HomeProjectsPage{
		Initialized: true, NextCursor: strings.Repeat("c", 600),
		Projects: []HomeProject{
			{ID: "e1", Name: strings.Repeat("n", 900), Stage: "mix", Status: "active", NextAction: "Bounce", Priority: &priority, Connection: "catalog", LastSavedAt: saved},
			{ID: "e2", Name: "Wild priority", Priority: &wild},
			{ID: "", Name: "No id"},
		},
	}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	// The broker validates input before the runtime; a page over 50 never
	// gets that far.
	if err := workspacesurface.ValidateOperationInput(allOperations()[OpHomeProjectsList], json.RawMessage(`{"limit":51}`)); err == nil {
		t.Fatal("a Home page over 50 passed the input schema")
	}
	output, err := invokeHome(t, runtime, "home-1", OpHomeProjectsList, `{"limit":50}`)
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Projects    []homeProjectEntry `json:"projects"`
		Initialized bool               `json:"initialized"`
		NextCursor  string             `json:"next_cursor"`
	}
	if err := json.Unmarshal(output, &page); err != nil {
		t.Fatal(err)
	}
	if !page.Initialized || page.NextCursor != "" || len(page.Projects) != 2 {
		t.Fatalf("page = %s", output)
	}
	first := page.Projects[0]
	if len(first.Name) != maxTextBytes || first.LastSavedAt != "2026-11-30T08:00:00Z" || first.Priority == nil || *first.Priority != 3 {
		t.Fatalf("first project = %+v", first)
	}
	if page.Projects[1].Priority != nil {
		t.Fatalf("an out-of-range priority was passed through: %+v", page.Projects[1])
	}
	if reader.pages[len(reader.pages)-1].Limit != 50 {
		t.Fatalf("library page = %+v", reader.pages)
	}
}

func TestHomeSheetRowsKeepOnlyDeclaredColumnsAndFiniteValues(t *testing.T) {
	tempo, nan, length := 120.0, math.NaN(), 200.0
	varies := true
	reader := &fakeHomeReader{sheet: HomeSheetPage{
		Initialized: true,
		Columns:     []SheetColumn{{ID: "tempo_bpm", Type: "number"}, {ID: "tempo_varies", Type: "flag"}, {ID: "tempo_bpm", Type: "number"}},
		Rows: []SheetRow{{
			ID: "e1", Name: "First song",
			Cells: []SheetCell{
				{Column: "tempo_bpm", Number: &tempo},
				{Column: "tempo_varies", Flag: &varies},
				{Column: "length_seconds", Number: &length}, // not declared
				{Column: "tempo_bpm", Number: &nan},         // not finite
				{Column: "tempo_bpm"},                       // no value
			},
		}},
	}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	output, err := invokeHome(t, runtime, "home-1", OpHomeSheetRows, `{}`)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"columns":[{"id":"tempo_bpm","type":"number"},{"id":"tempo_varies","type":"flag"}],` +
		`"rows":[{"id":"e1","name":"First song","cells":[{"column":"tempo_bpm","number":120},{"column":"tempo_varies","flag":true}]}],` +
		`"initialized":true}`
	if string(output) != want {
		t.Fatalf("sheet =\n%s\nwant\n%s", output, want)
	}

	// An uninitialized Home has an empty, honest sheet.
	reader.sheet = HomeSheetPage{}
	output, err = invokeHome(t, runtime, "home-1", OpHomeSheetRows, `{}`)
	if err != nil || string(output) != `{"columns":[],"rows":[],"initialized":false}` {
		t.Fatalf("uninitialized sheet = %s, %v", output, err)
	}
}

// The tags and group are the owner's own words. Each row carries them clipped
// and bounded: at most eight tags, none empty or twice, and one group name. A
// row with no id or name is dropped; a row with neither tags nor a group still
// answers, so a page can tell "no tags" from "no such project".
func TestHomeLabelsCarryBoundedTagsAndOneGroup(t *testing.T) {
	many := []string{"demo", " demo ", "", "live", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"}
	reader := &fakeHomeReader{labels: HomeLabelsPage{
		Initialized: true, NextCursor: "next",
		Rows: []HomeLabelRow{
			{ID: "e1", Name: "First song", Tags: many, Group: "  Albums  "},
			{ID: "e2", Name: "Second song"},
			{ID: "e3", Name: "Long", Tags: []string{strings.Repeat("t", 900)}, Group: strings.Repeat("g", 900)},
			{ID: "", Name: "No id", Tags: []string{"lost"}},
		},
	}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	output, err := invokeHome(t, runtime, "home-1", OpHomeLabelsRows, `{"limit":20,"cursor":"abc"}`)
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Rows        []labelRowEntry `json:"rows"`
		Initialized bool            `json:"initialized"`
		NextCursor  string          `json:"next_cursor"`
	}
	if err := json.Unmarshal(output, &page); err != nil {
		t.Fatal(err)
	}
	if !page.Initialized || page.NextCursor != "next" || len(page.Rows) != 3 {
		t.Fatalf("page = %s", output)
	}
	first := page.Rows[0]
	if first.Group != "Albums" || strings.Join(first.Tags, ",") != "demo,live,t3,t4,t5,t6,t7,t8" {
		t.Fatalf("first row = %+v", first)
	}
	// The limit the rows are cut to is the one the output schema declares.
	if len(first.Tags) != MaxLabelTags || strconv.Itoa(MaxLabelTags) != maxLabelTagsText ||
		!strings.Contains(labelRowSchema, `"tags":{"type":"array","maxItems":`+maxLabelTagsText+`,`) {
		t.Fatalf("tag limit: rows carry %d, MaxLabelTags = %d, schema text = %q", len(first.Tags), MaxLabelTags, maxLabelTagsText)
	}
	if second := page.Rows[1]; second.Tags == nil || len(second.Tags) != 0 || second.Group != "" {
		t.Fatalf("second row = %+v", second)
	}
	if long := page.Rows[2]; len(long.Tags) != 1 || len(long.Tags[0]) != maxTextBytes || len(long.Group) != maxTextBytes {
		t.Fatalf("long row was not clipped: %d %d", len(long.Tags[0]), len(long.Group))
	}
	if !strings.Contains(string(output), `{"id":"e2","name":"Second song","tags":[]}`) {
		t.Fatalf("a row without tags or a group = %s", output)
	}
	if len(reader.pages) != 1 || reader.pages[0] != (HomePage{Limit: 20, Cursor: "abc"}) {
		t.Fatalf("library page = %+v", reader.pages)
	}
	// What was sent passes the operation's own closed output schema.
	if err := workspacesurface.ValidateOperationOutput(allOperations()[OpHomeLabelsRows], output); err != nil {
		t.Fatalf("output does not match its schema: %v", err)
	}

	// An uninitialized Home, or no reader at all, has an empty, honest answer.
	reader.labels = HomeLabelsPage{}
	for _, home := range []HomeReader{reader, nil} {
		runtime.SetHomeReader(home)
		output, err = invokeHome(t, runtime, "home-1", OpHomeLabelsRows, `{}`)
		if err != nil || string(output) != `{"rows":[],"initialized":false}` {
			t.Fatalf("uninitialized labels = %s, %v", output, err)
		}
	}
}

// The workspace comes from the trusted context only; a Home id in the input
// is refused by the closed schema before any runtime sees it.
func TestHomeReadInputCannotNameAWorkspace(t *testing.T) {
	policy := allOperations()[OpHomeProjectsList]
	if err := workspacesurface.ValidateOperationInput(policy, json.RawMessage(`{"workspace_id":"other"}`)); err == nil {
		t.Fatal("a Home read accepted a workspace id")
	}
	if err := workspacesurface.ValidateOperationInput(policy, json.RawMessage(`{"limit":10,"cursor":"links:3"}`)); err != nil {
		t.Fatalf("a valid page request was refused: %v", err)
	}
}

func TestHomeReadFailureIsAnErrorNotAnEmptyList(t *testing.T) {
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(&fakeHomeReader{err: errors.New("mirror diverged")})
	if _, err := invokeHome(t, runtime, "home-1", OpHomeSheetRows, `{}`); err == nil {
		t.Fatal("a failed sheet read answered as data")
	}
	if _, err := invokeHome(t, runtime, "home-1", OpHomeLabelsRows, `{}`); err == nil {
		t.Fatal("a failed tags read answered as data")
	}
}
