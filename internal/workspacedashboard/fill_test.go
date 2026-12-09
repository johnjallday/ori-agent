package workspacedashboard

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// The read answers each state in counts and fixed codes, and its own schema
// holds every answer.
func TestHomeFillAnswersAStateAndCounts(t *testing.T) {
	for name, test := range map[string]struct {
		fill HomeFill
		want string
	}{
		"quiet":   {HomeFill{State: FillStateNone}, `{"state":"none"}`},
		"offer":   {HomeFill{State: FillStateOffer, Rows: 7}, `{"state":"offer","rows":7}`},
		"waiting": {HomeFill{State: FillStateWaiting, Rows: 1, Last: &HomeFillLast{Rows: 8, Filled: 6, Empty: 1, Unread: 1}}, `{"state":"waiting","rows":1,"last":{"rows":8,"filled":6,"empty":1,"unread":1}}`},
		"running": {HomeFill{State: FillStateRunning, Rows: 7}, `{"state":"running","rows":7}`},
		"needs the owner": {HomeFill{State: FillStateNeedsOwner, Rows: 3, Reason: "no_model"},
			`{"state":"needs_owner","rows":3,"reason":"no_model"}`},
		"a package to update": {HomeFill{State: FillStateNeedsOwner, Reason: "package_update"},
			`{"state":"needs_owner","reason":"package_update"}`},
		"filled in, nothing waits": {HomeFill{State: FillStateNone, Last: &HomeFillLast{Rows: 7, Filled: 7}},
			`{"state":"none","last":{"rows":7,"filled":7,"empty":0,"unread":0}}`},
		"more than a thousand": {HomeFill{State: FillStateWaiting, Rows: 1200}, `{"state":"waiting","rows":1200}`},
	} {
		runtime := NewRuntime(homeFixture(), nil, nil)
		reader := &fakeHomeReader{fill: test.fill}
		runtime.SetHomeReader(reader)
		output, err := invokeHome(t, runtime, "home-1", OpHomeFillStatus, `{}`)
		if err != nil || string(output) != test.want || reader.fills != 1 {
			t.Errorf("%s: %s, %v (%d reads), want %s", name, output, err, reader.fills, test.want)
		}
	}
}

// Whatever the server hands over, only the contract leaves: an unknown state
// is the quiet one, a count is never negative, a reason goes only with
// needs_owner and only a known one, and a last fill must add up.
func TestHomeFillSendsOnlyTheContract(t *testing.T) {
	for name, test := range map[string]struct {
		fill HomeFill
		want homeFillResponse
	}{
		"unknown state":         {HomeFill{State: "done", Rows: 3, Reason: "no_model"}, homeFillResponse{State: FillStateNone}},
		"negative rows":         {HomeFill{State: FillStateWaiting, Rows: -4}, homeFillResponse{State: FillStateWaiting}},
		"rows with none":        {HomeFill{State: FillStateNone, Rows: 4}, homeFillResponse{State: FillStateNone}},
		"a reason when waiting": {HomeFill{State: FillStateWaiting, Rows: 2, Reason: "no_model"}, homeFillResponse{State: FillStateWaiting, Rows: 2}},
		"an unknown reason": {HomeFill{State: FillStateNeedsOwner, Rows: 2, Reason: "the owner's key is in /Users/x"},
			homeFillResponse{State: FillStateNeedsOwner, Rows: 2}},
		"last while running": {HomeFill{State: FillStateRunning, Rows: 2, Last: &HomeFillLast{Rows: 2, Filled: 2}},
			homeFillResponse{State: FillStateRunning, Rows: 2}},
		"last that does not add up": {HomeFill{State: FillStateNone, Last: &HomeFillLast{Rows: 5, Filled: 2}},
			homeFillResponse{State: FillStateNone}},
		"last with no rows": {HomeFill{State: FillStateNone, Last: &HomeFillLast{}}, homeFillResponse{State: FillStateNone}},
	} {
		got := homeFillAnswer(test.fill)
		if got.State != test.want.State || got.Rows != test.want.Rows || got.Reason != test.want.Reason || (got.Last == nil) != (test.want.Last == nil) {
			t.Errorf("%s: %+v, want %+v", name, got, test.want)
		}
	}
	// The schema refuses what the runtime would never send.
	policy := allOperations()[OpHomeFillStatus]
	for _, output := range []string{
		`{"state":"done"}`, `{"state":"none","rows":-1}`, `{"state":"needs_owner","reason":"anything"}`,
		`{"state":"none","name":"First song"}`, `{"state":"none","last":{"rows":1,"filled":1}}`, `{}`,
	} {
		if workspacesurface.ValidateOperationOutput(policy, json.RawMessage(output)) == nil {
			t.Errorf("the schema takes %s", output)
		}
	}
	// Each reason the server may send is one the schema takes.
	for _, reason := range FillReasons() {
		if err := workspacesurface.ValidateOperationOutput(policy, json.RawMessage(`{"state":"needs_owner","reason":"`+reason+`"}`)); err != nil {
			t.Errorf("the schema refuses %q", reason)
		}
	}
}

// The read takes nothing: a workspace, Home or project id in the input is
// refused before anything is read.
func TestHomeFillTakesNoInput(t *testing.T) {
	policy := allOperations()[OpHomeFillStatus]
	if policy.Policy != workspacesurface.PolicyReadOnly || policy.Timeout != workspacesurface.TimeoutFast {
		t.Fatalf("policy = %+v", policy)
	}
	for _, input := range []string{`{"workspace_id":"other"}`, `{"id":"x"}`, `{"limit":1}`} {
		if workspacesurface.ValidateOperationInput(policy, json.RawMessage(input)) == nil {
			t.Errorf("input %s was taken", input)
		}
	}
	if err := workspacesurface.ValidateOperationInput(policy, json.RawMessage(`{}`)); err != nil {
		t.Fatalf("{} was refused: %v", err)
	}
}

// With no reader the Base is quiet, and a reader that fails is a failed read,
// not a guess.
func TestHomeFillWithoutAReaderIsQuietAndAFailureIsAnError(t *testing.T) {
	runtime := NewRuntime(homeFixture(), nil, nil)
	if output, err := invokeHome(t, runtime, "home-1", OpHomeFillStatus, `{}`); err != nil || string(output) != `{"state":"none"}` {
		t.Fatalf("no reader: %s, %v", output, err)
	}
	runtime.SetHomeReader(&fakeHomeReader{err: errors.New("library unavailable"), fill: HomeFill{State: FillStateOffer, Rows: 2}})
	_, err := invokeHome(t, runtime, "home-1", OpHomeFillStatus, `{}`)
	var refusal *workspacesurface.OperationRefusal
	if err == nil || errors.As(err, &refusal) {
		t.Fatalf("a failing reader = %v", err)
	}
}

// The group is its own, Base-only, in the install prompt's words, and grants
// exactly the one read.
func TestHomeFillIsAGroupOfItsOwn(t *testing.T) {
	group, ok := LookupDataGroup(GroupHomeFill)
	if !ok || !group.HomeOnly || group.Label != "Filling in" || !slices.Equal(group.Operations, []string{OpHomeFillStatus}) {
		t.Fatalf("group = %+v", group)
	}
	for _, words := range []string{"how many projects are not filled in yet", "being filled in now", "needs you first"} {
		if !strings.Contains(group.Detail, words) {
			t.Errorf("the prompt does not say %q: %q", words, group.Detail)
		}
	}
	if sheet, _ := LookupDataGroup(GroupHomeSheet); slices.Contains(sheet.Operations, OpHomeFillStatus) {
		t.Fatal("the sheet's group grants the read")
	}
	ids, _ := OperationsForGroups([]string{GroupHomeSheet})
	if slices.Contains(ids, OpHomeFillStatus) {
		t.Fatal("reading the sheet grants the filling's read")
	}
}
