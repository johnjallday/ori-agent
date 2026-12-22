package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestGetMission_OpenFindingsCount(t *testing.T) {
	store := NewInMemoryStore()
	handler := NewHTTPHandler(store, nil, nil)

	ws := &Workspace{
		ID:     "ws-find",
		Name:   "Findings",
		Status: StatusActive,
		Opportunities: []Opportunity{
			{ID: "o1", WorkspaceID: "ws-find", Status: OpportunityNew},
			{ID: "o2", WorkspaceID: "ws-find", Status: OpportunitySnoozed},
			{ID: "o3", WorkspaceID: "ws-find", Status: OpportunityResolved},
			{ID: "o4", WorkspaceID: "ws-find", Status: OpportunityDismissed},
		},
		Tasks: []Task{
			{ID: "t1", TicketState: TicketStateBacklog, SourceType: TicketSourceGoalSuggestion},
			{ID: "t2", TicketState: TicketStateReady, SourceType: TicketSourceGoalSuggestion},
			{ID: "t3", TicketState: TicketStateBacklog, SourceType: "manual"},
		},
	}
	if err := store.Save(ws); err != nil {
		t.Fatalf("save: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/workspaces/ws-find/mission", nil)
	req.SetPathValue("workspaceID", "ws-find")
	rec := httptest.NewRecorder()
	handler.GetMission(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OpenFindingsCount  int  `json:"open_findings_count"`
		WaitingSuggestions *int `json:"waiting_suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.WaitingSuggestions == nil || *resp.WaitingSuggestions != 1 {
		t.Fatalf("waiting_suggestions=%v; want 1", resp.WaitingSuggestions)
	}
	// Only new + snoozed are open; resolved + dismissed are archived.
	if resp.OpenFindingsCount != 2 {
		t.Fatalf("open_findings_count=%d; want 2", resp.OpenFindingsCount)
	}
}

func TestUpdateMissionRequest_CadenceNullClearsSchedule(t *testing.T) {
	var req UpdateMissionRequest
	if err := json.Unmarshal([]byte(`{"cadence": null}`), &req); err != nil {
		t.Fatalf("unmarshal request: %v", err)
	}
	if !req.CadenceSet {
		t.Fatal("expected cadence presence to be tracked")
	}
	if req.Cadence != nil {
		t.Fatalf("expected nil cadence for explicit null, got %#v", req.Cadence)
	}
}

func TestUpdateMissionRequest_CadenceOmittedLeavesScheduleUntouched(t *testing.T) {
	var req UpdateMissionRequest
	if err := json.Unmarshal([]byte(`{"mission": "Keep quality high"}`), &req); err != nil {
		t.Fatalf("unmarshal request: %v", err)
	}
	if req.CadenceSet {
		t.Fatal("expected omitted cadence to leave cadence unset")
	}
}

func TestBuildMissionSystemPrompt_BaselineFraming(t *testing.T) {
	got := BuildMissionSystemPrompt(MissionPromptInputs{
		WorkspaceManagerPrompt: "You are the brand manager.",
		Mission:                "Keep brand voice consistent.",
		CycleOrdinal:           1,
	})
	if !strings.Contains(got, "You are the brand manager.") {
		t.Error("missing base manager prompt")
	}
	if !strings.Contains(got, "Keep brand voice consistent.") {
		t.Error("missing mission text")
	}
	if !strings.Contains(got, "BASELINE run") {
		t.Error("first cycle must be framed as baseline")
	}
	if strings.Contains(got, "goal run #") {
		t.Error("baseline must not use the recurring framing")
	}
	if !strings.Contains(got, `{"assessment": string, "items": [ ... ]`) || !strings.Contains(got, `"kind": "task"`) || !strings.Contains(got, `"kind": "finding"`) {
		t.Error("structured-output contract missing")
	}
}

// FR14: the contract names both kinds, each in one sentence, with the caps,
// and no longer asks for findings-only output.
func TestBuildMissionSystemPrompt_ItemsContract(t *testing.T) {
	got := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "Keep brand voice consistent.", CycleOrdinal: 1})
	for _, want := range []string{
		"## Goal\nKeep brand voice consistent.\n",
		"Answer with ONE JSON object and nothing else",
		`- "task": work that moves the goal forward and that an agent in this workspace could do.`,
		`- "finding": something the user should know that is not itself a task`,
		`"effort": "small"|"medium"|"large"`,
		`"suggested_agent": string`,
		`"first_step": string`,
		`"recommended_action": string`,
		"Suggest at most 5 tasks and 5 findings.",
		"Always write the assessment; `items` may be empty when the assessment finds nothing to do.",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("prompt lacks %q", want)
		}
	}
	if strings.Contains(got, `{"findings": [`) {
		t.Error("the findings-only contract must be gone")
	}
	if strings.Contains(got, `If nothing is worth suggesting`) {
		t.Error("the empty-answer sentence must ask for the assessment instead")
	}
}

// goal-charter FR8: the goal is a "## Goal" section. A charter lists only the
// parts it has, in canonical order, each with what it means; a plain goal is
// written as it is and said to have no parts yet.
func TestBuildMissionSystemPrompt_GoalSection(t *testing.T) {
	charter := BuildMissionSystemPrompt(MissionPromptInputs{
		Mission:      "## Boundaries\nNever send anything.\n\n## Outcome\nA monthly newsletter.\n## Build\nA reusable issue template.",
		CycleOrdinal: 2,
	})
	section := "## Goal\n" +
		"The user wrote this goal as a charter. Each part below says what the part means, then what the user wrote for it.\n\n" +
		"### Outcome — What this workspace exists to produce or keep true.\nA monthly newsletter.\n\n" +
		"### Build — What the agent should work towards that does not exist yet.\nA reusable issue template.\n\n" +
		"### Boundaries — What the agent must not do or touch, and what needs the user's say.\nNever send anything.\n\n"
	if !strings.Contains(charter, "--- MISSION CONTEXT ---\n\n"+section+"This is goal run #2.") {
		t.Fatalf("charter goal section:\n%s", charter)
	}
	for _, absent := range []string{"### Maintain", "### Watch", "Goal: ", "no parts yet"} {
		if strings.Contains(charter, absent) {
			t.Errorf("charter prompt has %q", absent)
		}
	}

	plain := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "  Keep brand voice consistent.  ", CycleOrdinal: 2})
	if !strings.Contains(plain, "## Goal\nKeep brand voice consistent.\nThis goal is one plain statement; it has no parts yet.\n\nThis is goal run #2.") {
		t.Fatalf("plain goal section:\n%s", plain)
	}
	if none := BuildMissionSystemPrompt(MissionPromptInputs{CycleOrdinal: 2}); strings.Contains(none, "## Goal") {
		t.Fatalf("no goal, no section:\n%s", none)
	}
}

// goal-charter FR17: a plain goal's first look and any run with CycleOrdinal
// ≤ 1 ask for an optional suggested charter with the five parts; a charter
// goal and run #2 onwards never do.
func TestBuildMissionSystemPrompt_AsksForACharterOnlyForAPlainGoalsFirstRuns(t *testing.T) {
	const plain = "help me write a newsletter"
	const charter = "## Outcome\nA newsletter."
	for name, tc := range map[string]struct {
		in   MissionPromptInputs
		want bool
	}{
		"first look, plain":        {MissionPromptInputs{Mission: plain, CycleOrdinal: 1, Origin: MissionOriginHireFirstLook}, true},
		"first look run #2, plain": {MissionPromptInputs{Mission: plain, CycleOrdinal: 2, Origin: MissionOriginHireFirstLook}, false},
		"baseline, plain":          {MissionPromptInputs{Mission: plain, CycleOrdinal: 1, Origin: MissionOriginFirstGoal}, true},
		"manual run #1, plain":     {MissionPromptInputs{Mission: plain, CycleOrdinal: 1, Origin: MissionOriginManual}, true},
		"first look, charter":      {MissionPromptInputs{Mission: charter, CycleOrdinal: 1, Origin: MissionOriginHireFirstLook}, false},
		"baseline, charter":        {MissionPromptInputs{Mission: charter, CycleOrdinal: 1, Origin: MissionOriginFirstGoal}, false},
		"manual run #2, plain":     {MissionPromptInputs{Mission: plain, CycleOrdinal: 2, Origin: MissionOriginManual}, false},
		"cadence run #3, plain":    {MissionPromptInputs{Mission: plain, CycleOrdinal: 3, Origin: MissionOriginCadence}, false},
		"event run #2, plain":      {MissionPromptInputs{Mission: plain, CycleOrdinal: 2, Origin: MissionOriginEvent}, false},
	} {
		got := BuildMissionSystemPrompt(tc.in)
		if asked := strings.Contains(got, `"suggested_charter"`); asked != tc.want {
			t.Errorf("%s: asks for a charter = %v, want %v", name, asked, tc.want)
			continue
		}
		if !tc.want {
			continue
		}
		for _, want := range []string{
			`"items": [ ... ], "proposed_rules": [{"text": string, "reason": string}], "suggested_charter": string}`,
			`- "suggested_charter" (optional): Also propose a charter for this workspace from the brief and what you found, as the five parts below, each one or two sentences; write it so the user could adopt it as the goal unchanged.`,
			"Leave it out when the goal is already a charter.",
			"    - Outcome: What this workspace exists to produce or keep true.\n    - Maintain: ",
			"    - Boundaries: What the agent must not do or touch, and what needs the user's say.\n",
		} {
			if !strings.Contains(got, want) {
				t.Errorf("%s: lacks %q", name, want)
			}
		}
	}
}

// goal-charter FR9/FR10: both output shapes name the assessment first and ask
// for it against the parts the goal has, or one paragraph for a plain goal.
func TestBuildMissionSystemPrompt_AssessmentContract(t *testing.T) {
	const charterGoal = "## Outcome\nA newsletter.\n## Watch\nStalled drafts."
	for name, in := range map[string]MissionPromptInputs{
		"baseline":   {Mission: charterGoal, CycleOrdinal: 1, Origin: MissionOriginFirstGoal},
		"cadence":    {Mission: charterGoal, CycleOrdinal: 4, Origin: MissionOriginCadence},
		"first look": {Mission: charterGoal, CycleOrdinal: 1, Origin: MissionOriginHireFirstLook},
	} {
		got := BuildMissionSystemPrompt(in)
		contract := got[strings.Index(got, "--- OUTPUT ---"):]
		for _, want := range []string{
			`- "assessment": write it first, as a string inside the JSON object. Short plain text, at most about 1,500 characters.`,
			"Organise it under the goal's parts (Outcome, Watch): one short paragraph per part, starting with the part's name and a colon, saying where this workspace stands on that part today, with evidence from this workspace.",
			`- "items": they come from the assessment; what the assessment finds in good order yields no item.`,
			"Always write the assessment; `items` may be empty when the assessment finds nothing to do.",
		} {
			if !strings.Contains(contract, want) {
				t.Errorf("%s: contract lacks %q:\n%s", name, want, contract)
			}
		}
		if strings.Index(contract, `"assessment"`) > strings.Index(contract, `"items"`) {
			t.Errorf("%s: assessment must come before items:\n%s", name, contract)
		}
	}

	look := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "help me write a newsletter", CycleOrdinal: 1, Origin: MissionOriginHireFirstLook})
	for _, want := range []string{
		`{"summary": string, "assessment": string, "next": string, "next_why": string, "items": [ ... ]`,
		"Open it with the two sentences of your summary. Write one short paragraph saying where this workspace stands against the goal today",
		`"next": the exact title of the one task to start first`,
		`"next_why": one sentence on why that task comes first`,
	} {
		if !strings.Contains(look, want) {
			t.Errorf("first look lacks %q:\n%s", want, look)
		}
	}
	if strings.Contains(look, `{"summary": string, "items": []}`) {
		t.Error("the first look's empty answer must ask for the assessment instead")
	}
	plain := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "Ship it", CycleOrdinal: 3})
	if !strings.Contains(plain, `{"assessment": string, "items": [ ... ]}`) || strings.Contains(plain, "Organise it under") ||
		!strings.Contains(plain, "Write one short paragraph saying where this workspace stands against the goal today") {
		t.Fatalf("plain contract:\n%s", plain)
	}
}

// backup-first FR8: no preconditions, no section; with one, the section states
// the fact and the task and the rule, just before the output contract, and
// nothing else in the prompt moves.
func TestBuildMissionSystemPrompt_PreconditionsSection(t *testing.T) {
	base := MissionPromptInputs{Mission: "Keep Downloads tidy.", CycleOrdinal: 1, DismissedTitles: []string{"Sort old installers"}}
	without := BuildMissionSystemPrompt(base)
	if strings.Contains(without, "Preconditions") {
		t.Fatalf("a run with no preconditions has the section:\n%s", without)
	}
	with := base
	with.Preconditions = []MissionPrecondition{{
		Kind:               MissionPreconditionBackup,
		Statement:          "As of 2026-10-29T09:00:00Z (stored metadata only, not a new check): Protection is unknown.",
		SuggestedTitle:     "Back up Downloads before the first filing batch",
		SuggestedFirstStep: "Press Back up and approve one metadata read.",
		Action:             MissionActionCheckProtection,
	}}
	got := BuildMissionSystemPrompt(with)
	section := "## Preconditions\n" +
		"The host observed these facts about this workspace. Each is unmet and has a task that should come before any other work.\n" +
		"- As of 2026-10-29T09:00:00Z (stored metadata only, not a new check): Protection is unknown.\n" +
		"  Suggested task: \"Back up Downloads before the first filing batch\". First step: Press Back up and approve one metadata read.\n" +
		"Suggest each precondition's task before any other work, using its suggested title exactly and its first step: list them first among your items, and if your answer names a \"next\" task, name the first of them. Skip one only if it is listed above as dismissed.\n\n"
	if !strings.Contains(got, section+"--- OUTPUT ---\n") {
		t.Fatalf("section missing or misplaced:\n%s", got)
	}
	if strings.Replace(got, section, "", 1) != without {
		t.Fatal("the section moved something else in the prompt")
	}
}

// FR18/FR19: existing and dismissed work is listed so it is not suggested
// again, agents are named for suggested_agent, and what the run may do while
// it looks follows the autonomy level.
func TestBuildMissionSystemPrompt_ListsExistingWorkAndAutonomy(t *testing.T) {
	watch := BuildMissionSystemPrompt(MissionPromptInputs{
		Mission: "x", CycleOrdinal: 2, AutonomyPolicy: AutonomyWatch,
		AgentNames: []string{"Writer", "Editor"},
		OpenWork: []MissionWorkItem{
			{Title: "Draft the style guide", State: "backlog", Suggested: true},
			{Title: "Publish the launch post", State: "ready"},
		},
		RecentlyCompleted: []MissionWorkItem{{Title: "Collect on-brand posts", Result: "Saved five posts to notes/voice.md"}},
		DismissedTitles:   []string{"Audit every old post"},
	})
	for _, want := range []string{
		"Agents in this workspace (use one of these names for suggested_agent, or leave it empty): Writer, Editor",
		"Work that already exists in this workspace (do not suggest it again):\n  - [backlog, suggested] Draft the style guide\n  - [ready] Publish the launch post",
		"Recently finished work (build on it; do not repeat it):\n  - Collect on-brand posts — Saved five posts to notes/voice.md",
		"Suggestions the user dismissed as not useful (never suggest them again):\n  - Audit every old post",
		"but do not change anything",
	} {
		if !strings.Contains(watch, want) {
			t.Errorf("watch prompt lacks %q", want)
		}
	}
	if strings.Contains(watch, "Do NOT take action") {
		t.Error("the old report-only line must be gone")
	}
	propose := BuildMissionSystemPrompt(MissionPromptInputs{Mission: "x", CycleOrdinal: 2, AutonomyPolicy: AutonomyPropose})
	if !strings.Contains(propose, "write notes or drafts inside it") || strings.Contains(propose, "but do not change anything") {
		t.Errorf("propose prompt must allow workspace writes: %q", propose)
	}
}

// FR12: the goal run sees unfinished tickets (Backlog included) with their
// state and whether they were suggested, plus the last five finished tasks
// with a one-line result; cancelled work and subtasks are left out.
func TestMissionWorkSnapshot(t *testing.T) {
	base := time.Date(2026, 10, 1, 9, 0, 0, 0, time.UTC)
	ws := &Workspace{Tasks: []Task{
		{ID: "b", Description: "Draft the style guide", TicketState: TicketStateBacklog, SourceType: TicketSourceGoalSuggestion},
		{ID: "r", Description: "Publish the launch post", TicketState: TicketStateReady},
		{ID: "x", Description: "Cancelled idea", TicketState: TicketStateCancelled},
		{ID: "s", Description: "A subtask", TicketState: TicketStateReady, ParentTaskID: "r"},
	}}
	for i := 0; i < 7; i++ {
		done := base.Add(time.Duration(i) * time.Hour)
		ws.Tasks = append(ws.Tasks, Task{
			ID: fmt.Sprintf("d%d", i), Description: fmt.Sprintf("Done %d", i), TicketState: TicketStateDone,
			CompletedAt: &done, Result: fmt.Sprintf("Result %d\nwith a second line", i),
		})
	}
	open, completed := MissionWorkSnapshot(ws)
	if len(open) != 2 || open[0].Title != "Draft the style guide" || !open[0].Suggested || open[0].State != "backlog" || open[1].Suggested {
		t.Fatalf("open = %+v", open)
	}
	if len(completed) != 5 || completed[0].Title != "Done 6" || completed[4].Title != "Done 2" {
		t.Fatalf("completed = %+v", completed)
	}
	if completed[0].Result != "Result 6 with a second line" {
		t.Fatalf("result line = %q", completed[0].Result)
	}
}

func TestBuildMissionSystemPrompt_RecurringFraming(t *testing.T) {
	got := BuildMissionSystemPrompt(MissionPromptInputs{
		WorkspaceManagerPrompt: "You are the brand manager.",
		Mission:                "Keep brand voice consistent.",
		CycleOrdinal:           5,
	})
	if !strings.Contains(got, "goal run #5") {
		t.Error("expected recurring framing with cycle number")
	}
	if strings.Contains(got, "BASELINE") {
		t.Error("recurring run should not be framed as baseline")
	}
}

func TestBuildMissionSystemPrompt_IncludesOpenOpportunitiesOnly(t *testing.T) {
	got := BuildMissionSystemPrompt(MissionPromptInputs{
		Mission:      "x",
		CycleOrdinal: 2,
		OpenOpportunities: []Opportunity{
			{Title: "Open A", Priority: "high", Status: OpportunityNew},
			{Title: "Snoozed B", Priority: "low", Status: OpportunitySnoozed},
			{Title: "Resolved C", Priority: "high", Status: OpportunityResolved},
			{Title: "Dismissed D", Priority: "high", Status: OpportunityDismissed},
		},
	})
	if !strings.Contains(got, "Open A") {
		t.Error("open opportunity missing")
	}
	if !strings.Contains(got, "Snoozed B") {
		t.Error("snoozed opportunity should still be passed (it can re-surface)")
	}
	if strings.Contains(got, "Resolved C") {
		t.Error("resolved opportunity must not be passed back to the run")
	}
	if strings.Contains(got, "Dismissed D") {
		t.Error("dismissed opportunity must not be passed back")
	}
}

func TestAutonomyPolicyRunHints(t *testing.T) {
	cases := []struct {
		policy             AutonomyPolicy
		wantMutation       string
		wantExternalDenied bool
	}{
		{AutonomyWatch, "denied", true},
		{AutonomyPropose, "allowed", true},
		{AutonomyPolicy("unknown"), "denied", true}, // safe fallback
		{AutonomyPolicy(""), "denied", true},
	}
	for _, c := range cases {
		h := AutonomyPolicyRunHints(c.policy)
		if h.Mutation != c.wantMutation {
			t.Errorf("policy=%q mutation=%q; want %q", c.policy, h.Mutation, c.wantMutation)
		}
		if (h.ExternalEffects == "denied") != c.wantExternalDenied {
			t.Errorf("policy=%q external=%q; want denied=%v", c.policy, h.ExternalEffects, c.wantExternalDenied)
		}
		if h.Approval != "none" {
			t.Errorf("policy=%q approval=%q; want none in v1", c.policy, h.Approval)
		}
	}
}

const missionFixtureAnswer = `{"items": [
	{"kind": "task", "title": "Draft a brand voice guide", "why": "Three posts drift in tone", "evidence": "notes/posts.md", "priority": "high", "confidence": "medium", "effort": "small", "suggested_agent": "Writer", "first_step": "Collect five on-brand posts"},
	{"kind": "finding", "title": "Brand voice drift", "why": "3 posts diverge", "evidence": "posts/*.md", "priority": "HIGH ", "confidence": " Medium", "recommended_action": "Review the last three posts"}
]}`

func TestParseMissionRunOutput_ItemsContract(t *testing.T) {
	got, err := ParseMissionRunOutput("ws-1", "run-42", missionFixtureAnswer)
	if err != nil {
		t.Fatalf("ParseMissionRunOutput: %v", err)
	}
	if got.Rejected != 0 || got.ParseStatus() != MissionParseOK || len(got.Tasks) != 1 || len(got.Findings) != 1 {
		t.Fatalf("output = %+v", got)
	}
	task := got.Tasks[0]
	if task.Title != "Draft a brand voice guide" || task.Why != "Three posts drift in tone" || task.Effort != "small" ||
		task.SuggestedAgent != "Writer" || task.FirstStep != "Collect five on-brand posts" || task.Priority != "high" {
		t.Errorf("task = %+v", task)
	}
	finding := got.Findings[0]
	if finding.WorkspaceID != "ws-1" || finding.SourceRunID != "run-42" || finding.Status != OpportunityNew {
		t.Errorf("workspace/run/status not threaded through: %+v", finding)
	}
	if finding.Summary != "3 posts diverge" || finding.RecommendedAction != "Review the last three posts" {
		t.Errorf("finding why/recommended action lost: %+v", finding)
	}
	if finding.Priority != "high" || finding.Confidence != "medium" {
		t.Errorf("priority/confidence not normalized: %q / %q", finding.Priority, finding.Confidence)
	}
}

func TestParseMissionRunOutput_AcceptsOneFencedBlock(t *testing.T) {
	for name, raw := range map[string]string{
		"fence only":         "```json\n" + missionFixtureAnswer + "\n```",
		"prose around fence": "Here is what I found.\n\n```json\n" + missionFixtureAnswer + "\n```\nLet me know.",
	} {
		got, err := ParseMissionRunOutput("ws-1", "run-1", raw)
		if err != nil || len(got.Tasks) != 1 || len(got.Findings) != 1 {
			t.Errorf("%s: got %+v, err %v", name, got, err)
		}
	}
	twoFences := "```json\n{\"items\": []}\n```\nand\n```json\n{\"items\": []}\n```"
	if _, err := ParseMissionRunOutput("ws-1", "run-1", twoFences); err == nil {
		t.Error("two fenced blocks must not be guessed between")
	}
}

// The previous findings-only shapes still read, as findings.
func TestParseMissionRunOutput_LegacyShapesAreFindings(t *testing.T) {
	for _, raw := range []string{
		`{"findings": [{"title": "X", "summary": "why"}, {"title": "Y"}]}`,
		`[{"title": "X", "summary": "why"}, {"title": "Y"}]`,
	} {
		got, err := ParseMissionRunOutput("ws-1", "run-1", raw)
		if err != nil || len(got.Findings) != 2 || len(got.Tasks) != 0 || got.Findings[0].Summary != "why" {
			t.Errorf("legacy %s: got %+v, err %v", raw, got, err)
		}
	}
}

// Unknown kinds, titleless items and invalid enum values are rejected and
// counted; the rest of the answer still counts.
func TestParseMissionRunOutput_RejectsInvalidItems(t *testing.T) {
	raw := `{"items": [
		{"kind": "task", "title": "Keep me"},
		{"kind": "chore", "title": "Unknown kind"},
		{"title": "No kind"},
		{"kind": "task", "title": ""},
		{"kind": "task", "title": "Bad effort", "effort": "huge"},
		{"kind": "finding", "title": "Bad priority", "priority": "urgent"}
	]}`
	got, err := ParseMissionRunOutput("ws-1", "run-1", raw)
	if err != nil {
		t.Fatalf("ParseMissionRunOutput: %v", err)
	}
	if len(got.Tasks) != 1 || got.Tasks[0].Title != "Keep me" || len(got.Findings) != 0 || got.Rejected != 5 {
		t.Fatalf("output = %+v", got)
	}
	if got.ParseStatus() != MissionParsePartial {
		t.Errorf("parse status = %q, want partial", got.ParseStatus())
	}
}

// SM7 at the parser: an unreadable answer is an error, never an empty success.
func TestParseMissionRunOutput_UnreadableAnswersError(t *testing.T) {
	for name, raw := range map[string]string{
		"empty":       "   ",
		"prose":       "I looked at the workspace and everything seems fine.",
		"invalid":     "{not json",
		"no items":    `{"suggestions": []}`,
		"items wrong": `{"items": "none"}`,
	} {
		if _, err := ParseMissionRunOutput("ws-1", "run-1", raw); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if _, err := ParseMissionRunOutput("ws-1", "run-1", ""); !errors.Is(err, ErrMissionOutputEmpty) {
		t.Errorf("empty answer err = %v, want ErrMissionOutputEmpty", err)
	}
	if got, err := ParseMissionRunOutput("ws-1", "run-1", `{"items": []}`); err != nil || got.ParseStatus() != MissionParseOK {
		t.Errorf("an empty items list is a valid answer: %+v, %v", got, err)
	}
}

func TestNormalizeSuggestionTitle(t *testing.T) {
	for _, title := range []string{"Draft a brand voice guide", "  draft A  brand voice GUIDE.", "Draft a brand voice guide!!"} {
		if got := NormalizeSuggestionTitle(title); got != "draft a brand voice guide" {
			t.Errorf("NormalizeSuggestionTitle(%q) = %q", title, got)
		}
	}
}

// SM5 core: duplicates (against known work and within the answer) are skipped
// and counted before the cap; whatever is left over the cap is dropped and
// counted.
func TestSelectMissionSuggestions(t *testing.T) {
	known := map[string]struct{}{"draft a brand voice guide": {}}
	suggestions := []MissionTaskSuggestion{
		{Title: "Draft a brand voice guide."}, // known
		{Title: "Plan next week's posts"},
		{Title: "plan next week's posts"}, // repeated in the answer
		{Title: "A"}, {Title: "B"}, {Title: "C"}, {Title: "D"}, {Title: "E"},
	}
	kept, duplicates, dropped := SelectMissionSuggestions(suggestions, known, 5)
	if len(kept) != 5 || duplicates != 2 || dropped != 1 {
		t.Fatalf("kept=%d duplicates=%d dropped=%d", len(kept), duplicates, dropped)
	}
	if kept[0].Title != "Plan next week's posts" || kept[4].Title != "D" {
		t.Errorf("kept = %+v", kept)
	}
	if len(known) != 1 {
		t.Error("known titles must not be modified")
	}
}

func TestOpenWorkTitlesSkipsFinishedWork(t *testing.T) {
	ws := &Workspace{Tasks: []Task{
		{ID: "a", Description: "Open backlog item", TicketState: TicketStateBacklog},
		{ID: "b", Description: "In flight", TicketState: TicketStateReady},
		{ID: "c", Description: "Done already", TicketState: TicketStateDone},
		{ID: "d", Description: "Cancelled", TicketState: TicketStateCancelled},
	}}
	got := OpenWorkTitles(ws)
	if _, ok := got["open backlog item"]; !ok || len(got) != 2 {
		t.Fatalf("OpenWorkTitles = %v", got)
	}
}

func TestRecordMissionRunKeepsTheNewestRuns(t *testing.T) {
	ws := &Workspace{}
	for i := 0; i < MissionRunHistoryLimit+3; i++ {
		RecordMissionRun(ws, MissionRunRecord{RunID: fmt.Sprintf("run-%d", i)})
	}
	if len(ws.MissionRuns) != MissionRunHistoryLimit || ws.MissionRuns[0].RunID != fmt.Sprintf("run-%d", MissionRunHistoryLimit+2) {
		t.Fatalf("runs = %+v", ws.MissionRuns)
	}
}

func TestMissionOutputTailKeepsTheEnd(t *testing.T) {
	long := strings.Repeat("é", MissionOutputTailLimit) + "THE END"
	tail := MissionOutputTail(long)
	if !strings.HasSuffix(tail, "THE END") || !strings.HasPrefix(tail, "…") || len(tail) > MissionOutputTailLimit+len("…") {
		t.Fatalf("tail len=%d", len(tail))
	}
	if !utf8.ValidString(tail) {
		t.Fatal("tail must not split a rune")
	}
	if MissionOutputTail("short") != "short" {
		t.Fatal("a short answer is kept whole")
	}
}

func TestApplyMissionRunOutcome_Success(t *testing.T) {
	start := time.Date(2026, 3, 15, 9, 0, 0, 0, time.UTC)
	ws := &Workspace{
		Cadence: &ScheduleConfig{Type: ScheduleWeekly, DayOfWeek: int(time.Monday), TimeOfDay: "09:00"},
	}
	ApplyMissionRunOutcome(ws, MissionRunOutcome{StartedAt: start, Succeeded: true})
	if ws.LastMissionRunAt == nil || !ws.LastMissionRunAt.Equal(start) {
		t.Errorf("LastMissionRunAt not set: %v", ws.LastMissionRunAt)
	}
	if ws.MissionExecutionCount != 1 {
		t.Errorf("execution count = %d; want 1", ws.MissionExecutionCount)
	}
	if ws.MissionFailureCount != 0 {
		t.Errorf("failure count = %d; want 0 on success", ws.MissionFailureCount)
	}
	if ws.NextMissionRunAt == nil {
		t.Error("NextMissionRunAt should be computed from cadence")
	}
}

func TestApplyMissionRunOutcome_Failure(t *testing.T) {
	ws := &Workspace{}
	ApplyMissionRunOutcome(ws, MissionRunOutcome{StartedAt: time.Now(), Succeeded: false})
	if ws.MissionExecutionCount != 1 {
		t.Errorf("execution count = %d; want 1 (still counts)", ws.MissionExecutionCount)
	}
	if ws.MissionFailureCount != 1 {
		t.Errorf("failure count = %d; want 1", ws.MissionFailureCount)
	}
	if ws.NextMissionRunAt != nil {
		t.Error("NextMissionRunAt should be nil when no cadence is set")
	}
}

func TestApplyMissionRunOutcome_HoldCadence(t *testing.T) {
	start := time.Date(2026, 3, 15, 9, 0, 0, 0, time.UTC)
	existingNext := time.Date(2026, 3, 16, 9, 0, 0, 0, time.UTC)
	ws := &Workspace{
		Cadence:          &ScheduleConfig{Type: ScheduleWeekly, DayOfWeek: int(time.Monday), TimeOfDay: "09:00"},
		NextMissionRunAt: &existingNext,
	}
	// An event-fired run with HoldCadence still counts but must NOT move the
	// next cadence run (PRD #5a — cadence heartbeat).
	ApplyMissionRunOutcome(ws, MissionRunOutcome{StartedAt: start, Succeeded: true, HoldCadence: true})
	if ws.MissionExecutionCount != 1 {
		t.Errorf("execution count = %d; want 1 (event run still counts)", ws.MissionExecutionCount)
	}
	if ws.LastMissionRunAt == nil || !ws.LastMissionRunAt.Equal(start) {
		t.Errorf("LastMissionRunAt should advance even with HoldCadence: %v", ws.LastMissionRunAt)
	}
	if ws.NextMissionRunAt == nil || !ws.NextMissionRunAt.Equal(existingNext) {
		t.Errorf("NextMissionRunAt should stay unchanged with HoldCadence; got %v want %v", ws.NextMissionRunAt, existingNext)
	}
}

func TestBuildMissionSystemPrompt_TriggeringEvent(t *testing.T) {
	out := BuildMissionSystemPrompt(MissionPromptInputs{
		Mission:      "Watch the repo",
		CycleOrdinal: 2,
		TriggeringEvent: &TriggerEventContext{
			TriggerName: "pr-opened",
			TriggerType: "webhook",
			FiredAt:     time.Date(2026, 3, 15, 9, 0, 0, 0, time.UTC),
			EventCount:  1,
			Summary:     "POST 1.2 KB from 10.0.0.1",
			Payload:     `{"action":"opened"}`,
		},
	})
	for _, want := range []string{"TRIGGERING EVENT", "pr-opened", "webhook", "POST 1.2 KB", `{"action":"opened"}`} {
		if !strings.Contains(out, want) {
			t.Errorf("prompt missing %q:\n%s", want, out)
		}
	}
}

func TestEvaluateMissionToolCall(t *testing.T) {
	overrides := map[string]SideEffect{"http_post": SideEffectExternal}

	// Watch + read = allow.
	d := EvaluateMissionToolCall(AutonomyWatch, SideEffectRead, nil, "read_file")
	if !d.Allowed {
		t.Errorf("Watch + read should allow; reason: %s", d.Reason)
	}
	// Watch + write = deny.
	d = EvaluateMissionToolCall(AutonomyWatch, SideEffectWrite, nil, "write_file")
	if d.Allowed {
		t.Error("Watch + write should deny")
	}
	if !strings.Contains(d.Reason, "denies") {
		t.Errorf("deny reason missing: %q", d.Reason)
	}
	// Propose + write = allow.
	d = EvaluateMissionToolCall(AutonomyPropose, SideEffectWrite, nil, "write_file")
	if !d.Allowed {
		t.Errorf("Propose + write should allow; reason: %s", d.Reason)
	}
	// Propose + override(external) = deny.
	d = EvaluateMissionToolCall(AutonomyPropose, SideEffectWrite, overrides, "http_post")
	if d.Allowed {
		t.Error("Propose must deny external even with permissive binding default")
	}
	if d.Classification != SideEffectExternal {
		t.Errorf("expected classification external; got %q", d.Classification)
	}
	// Unclassified = deny with clear reason.
	d = EvaluateMissionToolCall(AutonomyPropose, "", nil, "anything")
	if d.Allowed {
		t.Error("unclassified must deny")
	}
	if !strings.Contains(d.Reason, "unclassified") {
		t.Errorf("unclassified reason missing: %q", d.Reason)
	}
}
