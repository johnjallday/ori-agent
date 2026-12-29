package sessionhttp

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func projectGuideFixture(t *testing.T) (*Handler, *workspace.Workspace, guideAction, string) {
	t.Helper()
	h, ws, a, root := lookFixture(t)
	child := testProjectFolder(t, root, "Beacon", "go.mod")
	for dir, excerpt := range map[string]string{root: "A travel notebook. Details stay private.", child: "A search tool. Never selected for sharing."} {
		if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte(excerpt), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var l lookResult
	for {
		l = lookResult{}
		welcomePost(t, ws.ID, h.BaseGuide, a, 200, &l)
		a.Look.Pages, a.Look.Inspection = l.Pages, l.Inspection
		if !l.More {
			break
		}
	}
	if len(l.Introductions) != 2 {
		t.Fatalf("introductions %v", l.Introductions)
	}
	a.Action = "look_guide_read"
	for _, id := range l.Introductions {
		a.Look.Introductions = append(a.Look.Introductions, guideIntroduction{Document: id})
	}
	return h, ws, a, root
}

func TestBaseProjectGuideReviewedExcerptsAndExplicitMemory(t *testing.T) {
	h, ws, a, _ := projectGuideFixture(t)
	call := func(status int, out any) { t.Helper(); welcomePost(t, ws.ID, h.BaseGuide, a, status, out) }
	chat := func() string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, "Alex", guideInstance(ws, ws.OwnerUserID))
	}
	// Local reading has no model prerequisite.
	var read lookRequest
	call(200, &read)
	if len(read.Introductions) != 2 || read.Introductions[1].Proof == "" || !strings.Contains(read.Introductions[1].Excerpt, "search tool") {
		t.Fatal(read.Introductions)
	}
	a.Action = "look_guide_preview"
	a.Look.Introductions = read.Introductions
	call(503, nil)
	var preview lookPreview
	calls := 0
	pin := "original"
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "test", Pin: pin, Send: func(_ context.Context, instructions, payload string) (string, error) {
			calls++
			if instructions != preview.Instructions || payload != preview.Payload || strings.Contains(payload, "Beacon") || strings.Contains(payload, "search tool") || strings.Contains(payload, "Private") || strings.Contains(payload, "proof") {
				t.Fatal(payload)
			}
			return `{"overview":"Trip planning","projects":[{"id":1,"description":"Records trips","quote":"travel notebook"}],"first":1,"reason":"Read the notebook."}`, nil
		}}
	})
	call(200, &preview)
	both := preview.Review
	a.Look.Introductions = read.Introductions[:1]
	a.Action, a.Review = "look_guide_draft", both
	call(409, nil)
	a.Action, a.Review = "look_guide_preview", ""
	call(200, &preview)
	if calls != 0 || !strings.Contains(preview.Payload, "travel notebook") {
		t.Fatal(preview)
	}
	a.Action, a.Review = "look_guide_draft", preview.Review
	pin = "other"
	call(409, nil)
	pin = "original"
	var answer struct {
		Draft guideDraft
		Proof string
	}
	call(200, &answer)
	if len(answer.Draft.Projects) != 1 || answer.Proof == "" || chat() != "" || getGuide(t, h, ws.ID, 200).Guide != nil {
		t.Fatal("draft became memory or lost proof")
	}
	a.Action = "look_guide_save"
	a.WriteFile = true
	a.Guide = &projectGuide{Name: "Travel", Scope: "context", Projects: []guideProject{{Title: "Atlas", Description: "My field notes"}}}
	a.Guide.guideReport = guideReport{Overview: "Field journal", First: 1, Reason: "Look at my sketches."}
	call(409, nil) // A preview isn't a reviewed draft.
	a.Review = answer.Proof
	a.Guide.First = 2
	call(400, nil)
	a.Guide.First = 1
	a.Guide.Projects[0].Title = "Beacon"
	call(409, nil)
	a.Guide.Projects[0].Title = "Atlas"
	var saved baseGuide
	call(200, &saved)
	call(409, nil) // competing tab
	if calls != 1 || saved.Guide == nil || saved.Guide.guideReport != a.Guide.guideReport {
		t.Fatal(saved.Guide, calls)
	}
	if !strings.Contains(chat(), "My field notes") || !strings.Contains(chat(), "Look at my sketches.") || !strings.Contains(chat(), "Field journal") || strings.Contains(chat(), "to mean all") {
		t.Fatal(chat(), calls)
	}
	var raw string
	if err := h.store.DB().QueryRowContext(t.Context(), "SELECT state FROM base_guides WHERE base_id=?", ws.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"Records trips", "Trip planning", "Read the notebook.", "private", "search tool", "travel notebook", "README", answer.Proof} {
		if strings.Contains(raw+chat(), private) {
			t.Fatal(private)
		}
	}
	if h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, "Alex", "another") != "" {
		t.Fatal("wrong instance read guide")
	}
}

func TestBaseProjectGuideRejectsSubstitutionAndStaleFiles(t *testing.T) {
	h, ws, a, root := projectGuideFixture(t)
	check := func(status int, out any) { t.Helper(); welcomePost(t, ws.ID, h.BaseGuide, a, status, out) }
	initial := a.Look.Introductions
	for _, id := range []int{-1, 0, 1, 999, initial[0].Document} {
		a.Look.Introductions = []guideIntroduction{initial[0], {Document: id}}
		check(409, nil)
	}
	a.Look.Introductions = initial
	a.Look.Omit = []int{initial[0].Document}
	check(409, nil)
	a.Look.Omit = nil
	var local lookRequest
	check(200, &local)
	a.Action = "look_guide_preview"
	doc := local.Introductions[0]
	modified := doc
	modified.Excerpt += " extra"
	swapped := doc
	swapped.Document = local.Introductions[1].Document
	for _, bad := range []guideIntroduction{modified, swapped, {Document: doc.Document, Excerpt: "fabricated"}} {
		a.Look.Introductions = []guideIntroduction{bad}
		check(409, nil)
	}
	a.Look.Introductions = local.Introductions
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "test", Pin: "one", Send: func(context.Context, string, string) (string, error) { t.Fatal("unexpected send"); return "", nil }}
	})
	var p lookPreview
	check(200, &p)
	a.Action, a.Review = "look_guide_draft", p.Review
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("Different evidence"), 0600); err != nil {
		t.Fatal(err)
	}
	check(409, nil)
}

func TestBaseProjectGuideDescriptionsRequireMatchingSources(t *testing.T) {
	evidence := []guideEvidence{{Excerpt: "a camera"}, {Excerpt: "a notebook"}}
	raw := `{"overview":"Travel","first":2,"reason":"Look at the journal.","projects":[{"id":2,"description":"Logs","quote":"notebook"},{"id":1,"description":"Photos","quote":"camera"}]}`
	draft := parseGuideDraft(raw, evidence)
	if draft == nil || draft.Projects[0].Description != "Photos" || draft.Projects[draft.First-1].Description != "Logs" {
		t.Fatal(draft)
	}
	for _, bad := range []string{
		strings.Replace(raw, "camera", "notebook", 1),
		strings.Replace(raw, `"id":2`, `"id":1`, 1),
		strings.Replace(raw, `"id":2`, `"id":3`, 1),
		strings.Replace(raw, "2", "0", 1),
		strings.Replace(raw, "2", "3", 1),
		strings.Replace(raw, "Look at the journal.", " ", 1),
		raw + "{}", strings.Replace(raw, `"overview"`, `"tools":[],"overview"`, 1),
	} {
		if parseGuideDraft(bad, evidence) != nil {
			t.Fatal(bad)
		}
	}
}

func TestBaseProjectGuideDoesNotTreatTheSelectionAsTheFolder(t *testing.T) {
	const raw = `{"overview":"This folder contains one project. No other project is present.","first":1,"reason":"Explore the maps.","projects":[{"id":1,"description":"A journal","quote":"notebook"}]}`
	evidence := []guideEvidence{{Excerpt: "a notebook"}}
	draft := parseGuideDraft(raw, evidence)
	if draft == nil || draft.Overview != "This review covers one selected project introduction." || draft.Projects[0].Description != "A journal" {
		t.Fatal(draft)
	}
	if parseGuideDraft(strings.Replace(raw, "A journal", "No other projects are present.", 1), evidence) != nil {
		t.Fatal("unsupported claim about unreviewed projects")
	}
	two := strings.Replace(raw, "]}", `,{"id":2,"description":"Maps","quote":"maps"}]}`, 1)
	draft = parseGuideDraft(two, append(evidence, guideEvidence{Excerpt: "maps"}))
	if draft == nil || strings.Contains(draft.Overview, "one project") || len(draft.Projects) != 2 {
		t.Fatal(draft)
	}
}

func TestBaseProjectGuideCoversIndependentProjectsAndLimitsConnectionsToReviewedNames(t *testing.T) {
	evidence := []guideEvidence{
		{Project: "Atlas", Excerpt: "Maps trails"},
		{Project: "Atlas-web", Excerpt: "Displays Atlas trails"},
		{Project: "Garden", Excerpt: "Logs watering"},
	}
	raw := `{"overview":"Trail maps and plant care.","connections":"Atlas-web shows trails from Atlas.","projects":[{"id":1,"description":"Creates maps","quote":"Maps trails"},{"id":2,"description":"Shows trails","quote":"Displays Atlas trails"},{"id":3,"description":"Tracks plant care","quote":"Logs watering"}],"first":3,"reason":"Look at the watering log."}`
	draft := parseGuideDraft(raw, evidence)
	if draft == nil || draft.Connections != "Atlas-web shows trails from Atlas." || draft.Projects[2].Description != "Tracks plant care" {
		t.Fatal(draft)
	}
	if parseGuideDraft(raw, append(evidence, guideEvidence{Project: "Kitchen"})) != nil {
		t.Fatal("allowed the manager to skip a reviewed project")
	}
	for _, link := range []string{"Atlas-web connects to Unseen.", "Atlas and Garden form a monorepo.", "The main repository is Atlas."} {
		revised := parseGuideDraft(strings.Replace(raw, draft.Connections, link, 1), evidence)
		if revised == nil || revised.Connections != "" || len(revised.Projects) != 3 {
			t.Fatal(revised)
		}
	}
	draft = parseGuideDraft(strings.Replace(raw, "Trail maps and plant care.", "Atlas is the primary repository.", 1), evidence)
	if draft == nil || strings.Contains(draft.Overview, "primary repository") {
		t.Fatal(draft)
	}
	risky := strings.Replace(raw, "Look at the watering log.", "Look here since this is the only independent project.", 1)
	draft = parseGuideDraft(risky, evidence)
	if draft == nil || strings.Contains(draft.Reason, "the only") || draft.First != 3 || draft.Connections == "" {
		t.Fatal(draft)
	}
	draft = parseGuideDraft(strings.Replace(risky, `"first":3`, `"first":1`, 1), evidence)
	if draft == nil || !strings.Contains(draft.Reason, "Atlas-web") || strings.Contains(draft.Reason, "the only") {
		t.Fatal(draft)
	}
	if parseGuideDraft(strings.Replace(risky, "Logs watering", "fabricated", 1), evidence) != nil {
		t.Fatal("kept an unverified project with a fallback starting point")
	}
}

func TestBaseProjectGuideKeepsOldGuidesAndValidatesTheWholeReport(t *testing.T) {
	guide := projectGuide{Name: "Field notes", Scope: "one", Primary: 1, Projects: []guideProject{{"Atlas", "A notebook"}}}
	if !guide.valid() {
		t.Fatal("saved guide from before folder reports was lost")
	}
	guide.Scope, guide.Primary = "context", 0
	for _, report := range []guideReport{
		{}, {Overview: "Incomplete"}, {Overview: "A notebook", First: 1},
		{Overview: "A notebook", First: 2, Reason: "Out of bounds"},
		{Overview: "A notebook", First: 1, Reason: strings.Repeat("x", 321)},
		{Overview: "A notebook", First: 1, Reason: "Look at the journal.", Connections: "With another project."},
	} {
		guide.guideReport = report
		if guide.valid() {
			t.Fatal("bad report", report)
		}
	}
	guide.guideReport = guideReport{Overview: "A notebook", First: 1, Reason: "Look at the journal."}
	if !guide.valid() || strings.Contains(guide.meaning(), "to mean") {
		t.Fatal("the report should stand alone without a naming decision")
	}
}

func seedProjectGuide(t *testing.T, h *Handler, ws *workspace.Workspace, guide *projectGuide) baseGuide {
	t.Helper()
	current, err := h.readBaseGuide(t.Context(), ws, ws.OwnerUserID)
	if err != nil {
		t.Fatal(err)
	}
	current.Guide = guide
	if err := h.saveBaseGuide(t.Context(), ws, current, nil); err != nil {
		t.Fatal(err)
	}
	g := getGuide(t, h, ws.ID, 200)
	if g.Guide == nil {
		t.Fatal("expected saved guide")
	}
	return g
}

func TestBaseProjectGuideEditsPreserveGoalAndPrivateDraft(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	guide := &projectGuide{Name: "Ori", Scope: "all", Projects: []guideProject{{"App", "UI"}, {"Kit", "Tools"}}}
	post := func(a guideAction, status int) {
		t.Helper()
		a.Revision = g.Revision
		welcomePost(t, ws.ID, h.BaseGuide, a, status, nil)
		g = getGuide(t, h, ws.ID, 200)
	}
	post(guideAction{Action: "edit_guide", Guide: guide, WriteFile: true}, 400)
	g = seedProjectGuide(t, h, ws, guide)
	post(guideAction{Action: "confirm", Preferences: &basePreferences{Purpose: "Manage projects"}}, 200)
	post(guideAction{Action: "pause", Step: 2, Preferences: &basePreferences{Purpose: "Private draft"}}, 200)
	for _, i := range []int{0, 3, 1} {
		guide.Scope, guide.Primary = "one", i
		guide.Projects[0].Description = "Application"
		status := 400
		if i == 1 {
			status = 200
		}
		post(guideAction{Action: "edit_guide", Guide: guide, WriteFile: true}, status)
	}
	chat := func() string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, "Alex", guideInstance(ws, ws.OwnerUserID))
	}
	if !strings.Contains(chat(), "Application") || !strings.Contains(chat(), "Manage projects") || strings.Contains(chat(), "Private draft") {
		t.Fatal(chat())
	}
	post(guideAction{Action: "forget_guide"}, 200)
	if g.Guide != nil || g.Draft == nil || g.Confirmed == nil || strings.Contains(chat(), "Application") {
		t.Fatal(g)
	}
}

func TestBaseProjectGuideNewManagerStartsWithoutGuide(t *testing.T) {
	h, ws, _ := newGuidedBase(t)
	seedProjectGuide(t, h, ws, &projectGuide{Name: "Journal", Scope: "ask", Projects: []guideProject{{"App", "UI"}}})
	if err := h.workspaceTaskStore.Update(ws.ID, func(current *workspace.Workspace) error { current.AgentInstances[0].ID = "replacement"; return nil }); err != nil {
		t.Fatal(err)
	}
	if getGuide(t, h, ws.ID, 200).Guide != nil {
		t.Fatal("new manager inherited a guide")
	}
}
