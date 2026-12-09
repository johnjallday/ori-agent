package workspacedashboard

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// Every screen is described in plain words and grants exactly one read-only
// operation of its own: not a data group's, and not one a user dashboard has.
func TestScreensGrantOneReadOnlyOperationEach(t *testing.T) {
	all := allOperations()
	if len(Screens()) == 0 {
		t.Fatal("no screens")
	}
	for _, screen := range Screens() {
		if screen.Label == "" || screen.Detail == "" || screen.Operation == "" {
			t.Fatalf("screen %q is not described: %+v", screen.ID, screen)
		}
		operation, ok := all[screen.Operation]
		if !ok || operation.Policy != workspacesurface.PolicyReadOnly {
			t.Fatalf("screen %q grants %q = %+v (known %v)", screen.ID, screen.Operation, operation, ok)
		}
		if owner, ok := ScreenForOperation(screen.Operation); !ok || owner != screen.ID {
			t.Fatalf("ScreenForOperation(%q) = %q, %v", screen.Operation, owner, ok)
		}
		if group, ok := GroupForOperation(screen.Operation); ok {
			t.Fatalf("screen operation %q is also in data group %q", screen.Operation, group)
		}
		if slices.Contains(operationIDs(), screen.Operation) {
			t.Fatalf("a user dashboard was given %q", screen.Operation)
		}
		if found, ok := LookupScreen(screen.ID); !ok || found != screen {
			t.Fatalf("LookupScreen(%q) = %+v, %v", screen.ID, found, ok)
		}
	}
	if _, ok := ScreenForOperation(OpHomeProjectsList); ok {
		t.Fatal("a data read was given a screen")
	}
	if _, ok := LookupScreen("home.settings"); ok {
		t.Fatal("an unknown screen was found")
	}
	ids, policies := OperationsForScreens([]string{ScreenHomeProject, "nope", ScreenHomeProject})
	if !slices.Equal(ids, []string{OpHomeProjectShow}) || len(policies) != 1 || policies[OpHomeProjectShow].ID != OpHomeProjectShow {
		t.Fatalf("OperationsForScreens = %v %v", ids, policies)
	}
	// Each screen grants its own operation and no other screen's.
	ids, policies = OperationsForScreens([]string{ScreenHomeProjectList})
	if !slices.Equal(ids, []string{OpHomeProjectListShow}) || len(policies) != 1 || policies[OpHomeProjectListShow].ID != OpHomeProjectListShow {
		t.Fatalf("OperationsForScreens(list) = %v %v", ids, policies)
	}
	ids, _ = OperationsForScreens([]string{ScreenHomeProjectList, ScreenHomeProject})
	if !slices.Equal(ids, []string{OpHomeProjectListShow, OpHomeProjectShow}) {
		t.Fatalf("OperationsForScreens keeps declaration order: %v", ids)
	}
	if ids, policies := OperationsForScreens(nil); len(ids) != 0 || len(policies) != 0 {
		t.Fatalf("no screens granted %v", ids)
	}
}

// The ask's input is one project id and nothing else: no workspace, no Home,
// no empty or oversized id.
func TestShowingAProjectTakesOnlyAProjectID(t *testing.T) {
	operation := allOperations()[OpHomeProjectShow]
	for _, valid := range []string{`{"id":"song-1"}`, `{"id":"` + strings.Repeat("a", maxProjectIDBytes) + `"}`} {
		if err := workspacesurface.ValidateOperationInput(operation, json.RawMessage(valid)); err != nil {
			t.Fatalf("input %s refused: %v", valid, err)
		}
	}
	for _, invalid := range []string{
		`{}`, `{"id":""}`, `{"id":7}`, `{"id":"song-1","workspace_id":"other"}`, `{"id":"song-1","home":"other"}`,
		`{"id":"song-1","limit":5}`, `{"id":"` + strings.Repeat("a", maxProjectIDBytes+1) + `"}`,
	} {
		if err := workspacesurface.ValidateOperationInput(operation, json.RawMessage(invalid)); err == nil {
			t.Fatalf("input %s was accepted", invalid)
		}
	}
	if maxProjectIDText != "160" || maxProjectIDBytes != 160 {
		t.Fatalf("project id limit = %d, schema text %q", maxProjectIDBytes, maxProjectIDText)
	}
}

// The ask answers the id of a project the Home's own list holds and nothing
// else. Anything the list does not hold, or that was never an id of Ori's, is
// the fixed project_not_found refusal; a made-up id is not even looked up.
func TestShowingAProjectAnswersOnlyAProjectTheHomeLists(t *testing.T) {
	reader := &fakeHomeReader{has: map[string]bool{"song-1": true, "Song_2": true}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)

	for _, id := range []string{"song-1", "Song_2"} {
		output, err := invokeHome(t, runtime, "home-1", OpHomeProjectShow, `{"id":"`+id+`"}`)
		if err != nil || string(output) != `{"id":"`+id+`"}` {
			t.Fatalf("show %q = %s, %v", id, output, err)
		}
	}
	// Space around a real id is dropped, as for every other text input.
	if output, err := invokeHome(t, runtime, "home-1", OpHomeProjectShow, `{"id":" song-1 "}`); err != nil || string(output) != `{"id":"song-1"}` {
		t.Fatalf("show with spaces = %s, %v", output, err)
	}
	if !slices.Equal(reader.asked, []string{"song-1", "Song_2", "song-1"}) {
		t.Fatalf("the list was asked for %v", reader.asked)
	}

	notFound := func(runtime *Runtime, id string) {
		t.Helper()
		input, _ := json.Marshal(map[string]string{"id": id})
		_, err := invokeHome(t, runtime, "home-1", OpHomeProjectShow, string(input))
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeProjectNotFound {
			t.Fatalf("show %q error = %v", id, err)
		}
		if code, message, ok := refusal.Public(); !ok || code != CodeProjectNotFound || message == "" {
			t.Fatalf("refusal is not publishable: %+v", refusal)
		}
	}
	reader.asked = nil
	notFound(runtime, "forgotten")
	if !slices.Equal(reader.asked, []string{"forgotten"}) {
		t.Fatalf("the list was asked for %v", reader.asked)
	}
	// Never an id of Ori's: refused without a lookup.
	reader.asked = nil
	for _, id := range []string{"-lead", "_lead", "a b", "../song-1", "song-1?panel=x", "sóng", "a/b", " ", strings.Repeat("a", maxProjectIDBytes+1)} {
		notFound(runtime, id)
	}
	if len(reader.asked) != 0 {
		t.Fatalf("a made-up id was looked up: %v", reader.asked)
	}
	// A Home with nothing to ask holds no project.
	bare := NewRuntime(homeFixture(), nil, nil)
	notFound(bare, "song-1")
}

// A screen that exists only on a Home is refused anywhere else with the fixed
// not_a_home code, and nothing is looked up.
func TestShowingAProjectIsRefusedOffAHome(t *testing.T) {
	reader := &fakeHomeReader{has: map[string]bool{"song-1": true}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	for _, workspaceID := range []string{"plain", "project-a"} {
		_, err := invokeHome(t, runtime, workspaceID, OpHomeProjectShow, `{"id":"song-1"}`)
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeNotAHome {
			t.Fatalf("show on %s error = %v", workspaceID, err)
		}
	}
	if len(reader.asked) != 0 {
		t.Fatalf("a project was looked up off a Home: %v", reader.asked)
	}
}

// The ask for Ori's own list takes nothing at all: no project, no workspace,
// no Home, no paging.
func TestShowingTheProjectListTakesNoInput(t *testing.T) {
	operation := allOperations()[OpHomeProjectListShow]
	if err := workspacesurface.ValidateOperationInput(operation, json.RawMessage(`{}`)); err != nil {
		t.Fatalf("empty input refused: %v", err)
	}
	for _, invalid := range []string{
		`{"id":"song-1"}`, `{"workspace_id":"other"}`, `{"home":"other"}`, `{"limit":5}`, `{"tab":"sessions"}`, `[]`, `"list"`,
	} {
		if err := workspacesurface.ValidateOperationInput(operation, json.RawMessage(invalid)); err == nil {
			t.Fatalf("input %s was accepted", invalid)
		}
	}
}

// The ask answers nothing but that it was taken, and only on a Home that has a
// project list of Ori's to show. It reads one row at most, whatever the list
// holds, and tells the page nothing of it.
func TestShowingTheProjectListAnswersOnlyThatTheHomeHasOne(t *testing.T) {
	reader := &fakeHomeReader{projects: HomeProjectsPage{
		Initialized: true,
		Projects:    []HomeProject{{ID: "song-1", Name: "Kept quiet"}},
		NextCursor:  "more",
	}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	output, err := invokeHome(t, runtime, "home-1", OpHomeProjectListShow, `{}`)
	if err != nil || string(output) != `{}` {
		t.Fatalf("show list = %s, %v", output, err)
	}
	if !slices.Equal(reader.pages, []HomePage{{Limit: 1}}) || len(reader.asked) != 0 {
		t.Fatalf("the list was read as %+v, projects asked %v", reader.pages, reader.asked)
	}
	// A started list with nothing in it is still a list.
	reader.projects = HomeProjectsPage{Initialized: true}
	if output, err := invokeHome(t, runtime, "home-1", OpHomeProjectListShow, `{}`); err != nil || string(output) != `{}` {
		t.Fatalf("show empty list = %s, %v", output, err)
	}

	notStarted := func(runtime *Runtime) {
		t.Helper()
		_, err := invokeHome(t, runtime, "home-1", OpHomeProjectListShow, `{}`)
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeListNotStarted {
			t.Fatalf("show list error = %v", err)
		}
		if code, message, ok := refusal.Public(); !ok || code != CodeListNotStarted || message == "" {
			t.Fatalf("refusal is not publishable: %+v", refusal)
		}
	}
	reader.projects = HomeProjectsPage{}
	notStarted(runtime)
	// A Home with nothing to ask has no list either.
	notStarted(NewRuntime(homeFixture(), nil, nil))
}

// Off a Home the list ask is the fixed not_a_home refusal, with nothing read;
// and a list that cannot be read is a failure, not "no list yet".
func TestShowingTheProjectListIsRefusedOffAHomeAndFailsWhenUnreadable(t *testing.T) {
	reader := &fakeHomeReader{projects: HomeProjectsPage{Initialized: true}}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	for _, workspaceID := range []string{"plain", "project-a"} {
		_, err := invokeHome(t, runtime, workspaceID, OpHomeProjectListShow, `{}`)
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeNotAHome {
			t.Fatalf("show list on %s error = %v", workspaceID, err)
		}
	}
	if len(reader.pages) != 0 {
		t.Fatalf("a list was read off a Home: %+v", reader.pages)
	}
	reader.err = errors.New("mirror diverged")
	_, err := invokeHome(t, runtime, "home-1", OpHomeProjectListShow, `{}`)
	var refusal *workspacesurface.OperationRefusal
	if err == nil || errors.As(err, &refusal) {
		t.Fatalf("show list with an unreadable list = %v", err)
	}
}

// Ori's question about filling in is asked for with nothing and answers
// nothing: whatever the Base's filling stands at, the page is told only that
// Ori showed it. A Base with nothing to say is the fixed nothing_to_fill
// refusal; off a Base it is not_a_home, and a failed read is a failure.
func TestShowingTheFillQuestionAnswersNothingButThatItWasShown(t *testing.T) {
	operation := allOperations()[OpHomeFillShow]
	for _, input := range []string{`{"id":"song-1"}`, `{"workspace_id":"other"}`, `{"allow":true}`} {
		if workspacesurface.ValidateOperationInput(operation, json.RawMessage(input)) == nil {
			t.Fatalf("input %s was accepted", input)
		}
	}
	reader := &fakeHomeReader{}
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(reader)
	for _, fill := range []HomeFill{
		{State: FillStateOffer, Rows: 7},
		{State: FillStateWaiting, Rows: 2, Last: &HomeFillLast{Rows: 5, Filled: 3, Unread: 2}},
		{State: FillStateRunning, Rows: 7},
		{State: FillStateNeedsOwner, Reason: "no_model"},
	} {
		reader.fill = fill
		if output, err := invokeHome(t, runtime, "home-1", OpHomeFillShow, `{}`); err != nil || string(output) != `{}` {
			t.Fatalf("%+v: %s, %v", fill, output, err)
		}
	}
	nothing := func(runtime *Runtime) {
		t.Helper()
		_, err := invokeHome(t, runtime, "home-1", OpHomeFillShow, `{}`)
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeNothingToFill {
			t.Fatalf("nothing to fill: %v", err)
		}
		if code, message, ok := refusal.Public(); !ok || code != CodeNothingToFill || message == "" {
			t.Fatalf("refusal is not publishable: %+v", refusal)
		}
	}
	// Quiet, filled in with nothing waiting, or a state Ori never sends.
	for _, fill := range []HomeFill{{State: FillStateNone}, {State: FillStateNone, Last: &HomeFillLast{Rows: 7, Filled: 7}}, {State: "done"}} {
		reader.fill = fill
		nothing(runtime)
	}
	nothing(NewRuntime(homeFixture(), nil, nil))
	reads := reader.fills
	for _, workspaceID := range []string{"plain", "project-a"} {
		_, err := invokeHome(t, runtime, workspaceID, OpHomeFillShow, `{}`)
		var refusal *workspacesurface.OperationRefusal
		if !errors.As(err, &refusal) || refusal.Code != CodeNotAHome {
			t.Fatalf("on %s: %v", workspaceID, err)
		}
	}
	if reader.fills != reads {
		t.Fatal("the filling was read off a Base")
	}
	reader.err = errors.New("mirror diverged")
	_, err := invokeHome(t, runtime, "home-1", OpHomeFillShow, `{}`)
	var refusal *workspacesurface.OperationRefusal
	if err == nil || errors.As(err, &refusal) {
		t.Fatalf("an unreadable Base = %v", err)
	}
	screen, ok := LookupScreen(ScreenHomeFill)
	if !ok || screen.Label != "Filling in" || !screen.HomeOnly || !strings.Contains(screen.Detail, "Ori's own question about filling in its projects") {
		t.Fatalf("screen = %+v", screen)
	}
}

// A lookup that fails is a failure, not "not found": the page must not be told
// a project is gone because the list could not be read.
func TestShowingAProjectFailsWhenTheListCannotBeRead(t *testing.T) {
	runtime := NewRuntime(homeFixture(), nil, nil)
	runtime.SetHomeReader(&fakeHomeReader{has: map[string]bool{"song-1": true}, err: errors.New("mirror diverged")})
	_, err := invokeHome(t, runtime, "home-1", OpHomeProjectShow, `{"id":"song-1"}`)
	var refusal *workspacesurface.OperationRefusal
	if err == nil || errors.As(err, &refusal) {
		t.Fatalf("show with an unreadable list = %v", err)
	}
}
