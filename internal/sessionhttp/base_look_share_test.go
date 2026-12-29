package sessionhttp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func inspectFixture(t *testing.T, h *Handler, ws *workspace.Workspace, a guideAction) guideAction {
	t.Helper()
	var local lookResult
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &local)
	a.Look.Inspection, a.Look.Pages = local.Inspection, local.Pages
	a.Action = "look_preview"
	return a
}

const exampleAdvice = `{"observation":"Atlas has a project marker.","question":"Which part of Atlas matters most?","choices":[{"action":"explore","reason":"Explore the Atlas folder.","evidence":[1]},{"action":"prioritize","reason":"Set a focus for Atlas.","evidence":[1]}]}`

func TestBaseLookSendsExactReviewedSummaryOnce(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	for _, name := range []string{"Roadmap.md", "Launch checklist.txt", "www.example.com", "private.org.md"} {
		if err := os.WriteFile(filepath.Join(atlas, name), []byte("Undisclosed body"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	a = inspectFixture(t, h, ws, a)
	welcomePost(t, ws.ID, h.BaseGuide, a, 503, nil)
	pin := "destination"
	var preview lookPreview
	calls := 0
	h.SetWelcomePlanner(func(id, name string) WelcomePlanner {
		if id != ws.ID || name != "Alex" {
			t.Fatal("wrong manager")
		}
		return WelcomePlanner{Provider: "local", Model: "review", Pin: pin, Send: func(_ context.Context, system, payload string) (string, error) {
			calls++
			if payload != preview.Payload || system != preview.Instructions {
				t.Fatal("sent unreviewed material")
			}
			return exampleAdvice, nil
		}}
	})
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	if calls != 0 || preview.Provider != "local" || preview.Model != "review" || preview.Review == "" || len(preview.Positions) != 4 {
		t.Fatalf("bad preview: %+v", preview)
	}
	a.Action = "look_suggest"
	a.Review = preview.Review
	a.Look.Omit = []int{preview.Positions[1]}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	a.Action = "look_preview"
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	for _, bad := range []string{atlas, "/", "modified", "status", "Inspected", "Launch", "Private", "Excluded", "Undisclosed", ".org", ".com", "destination", ws.ID} {
		if strings.Contains(preview.Payload, bad) {
			t.Fatalf("leaked %q: %s", bad, preview.Payload)
		}
	}
	if !strings.Contains(preview.Payload, "Roadmap.md") || !strings.Contains(preview.Payload, "Go module") {
		t.Fatal(preview.Payload)
	}
	a.Action = "look_suggest"
	a.Review = preview.Review
	pin = "reconfigured"
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	pin = "destination"
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, nil)
	if err := os.WriteFile(filepath.Join(atlas, "Roadmap.md"), []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	if calls != 1 {
		t.Fatalf("%d calls", calls)
	}
}

func TestBaseLookOmitPrunesDescendantsAndDoesNotRefill(t *testing.T) {
	l := lookResult{Labels: []lookEntry{{Title: "Folder", Kind: "Folder"}, {Title: "Secret", Parent: 1}, {Title: "Other", Kind: "Folder"}, {Title: "Keep", Parent: 3}}}
	for range maxLookItems {
		l.Labels = append(l.Labels, lookEntry{Title: "Item"})
	}
	summary, ids := l.summary(lookRequest{Omit: []int{1}})
	if !summary.Partial || len(ids) != maxLookItems-2 || ids[0] != 3 || summary.Items[1].Parent != 1 {
		t.Fatalf("%+v", summary)
	}
	for _, name := range []string{"https://example.com", "See /a/b", "\\\\Network", "www.abc.de", "link.co.uk", "user@localhost", "abc.local"} {
		if shareableLookEntry(lookEntry{Title: name, Kind: "Link"}) {
			t.Fatal(name)
		}
	}
}

func TestBaseLookRevokedLinkStopsSharingBeforeSend(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "m", Pin: "one", Send: func(context.Context, string, string) (string, error) {
			t.Fatal("shared a removed folder")
			return "", nil
		}}
	})
	a = inspectFixture(t, h, ws, a)
	var preview lookPreview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	if err := h.workspaceTaskStore.Update(ws.ID, func(current *workspace.Workspace) error {
		return current.DeleteDirectoryReference("Atlas")
	}); err != nil {
		t.Fatal(err)
	}
	a.Action, a.Review = "look_suggest", preview.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
}

func TestBaseLookRechecksSourcesAfterSend(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	a = inspectFixture(t, h, ws, a)
	calls := 0
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "m", Pin: "one", Send: func(context.Context, string, string) (string, error) {
			calls++
			if err := os.Rename(filepath.Join(atlas, "go.mod"), filepath.Join(atlas, "new.txt")); err != nil {
				t.Fatal(err)
			}
			return exampleAdvice, nil
		}}
	})
	var p lookPreview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &p)
	a.Action = "look_suggest"
	a.Review = p.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	if calls != 1 {
		t.Fatal("expected one confirmed send")
	}
	b, _ := json.Marshal(getGuide(t, h, ws.ID, 200))
	if strings.Contains(string(b), "Atlas") {
		t.Fatal("persisted review")
	}
}

func TestBaseLookRejectsUnsupportedActionsClaimsAndUnreviewedEvidence(t *testing.T) {
	if parseLookAdvice(exampleAdvice, 1) == nil {
		t.Fatal("valid evidence refused")
	}
	for _, pair := range [][2]string{
		{"[1]", "[0]"}, {"[1]", "[2]"}, {"[1]", "[1,1]"}, {"explore", "prioritize"}, {"explore", "run_tool"},
		{"Atlas has a project marker.", "Atlas is complete."}, {"Atlas has a project marker.", "Atlas has shipped."},
		{`"reason":`, `"url":"https://example.org","reason":`},
	} {
		if parseLookAdvice(strings.Replace(exampleAdvice, pair[0], pair[1], 1), 1) != nil {
			t.Fatalf("accepted %q", pair)
		}
	}
}

func TestBaseLookGroupHandoffDoesNotReintroduceExcludedRoots(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "m", Pin: "one", Send: func(context.Context, string, string) (string, error) { t.Fatal("automatic grouping"); return "", nil }}
	})
	req := &groupRequest{Only: a.Look.Selection}
	a = guideAction{Action: "group_preview", Revision: a.Revision, Organize: req}
	var p groupReview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &p)
	if len(p.Labels) != 1 || p.Labels[0].Title != "Atlas" || len(p.Selection) != 1 {
		t.Fatal("expanded scope")
	}
	req.Only = nil
	req.Snapshot, req.Selection = p.Snapshot, p.Selection
	a.Action = "group_suggest"
	a.Review = p.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
}

func TestBaseLookAllowsDifferentProjectsWithTheSameAction(t *testing.T) {
	raw := strings.Replace(exampleAdvice, "prioritize", "explore", 1)
	raw = strings.Replace(raw, "[1]", "[2]", 1)
	if parseLookAdvice(raw, 2) == nil {
		t.Fatal("rejected two different projects")
	}
}

func TestBaseLookKeepsBoundedExplanationsWithoutInlineIDs(t *testing.T) {
	text := "This is not a complete inventory. " + strings.Repeat("Atlas (id 1) has a checklist. ", 14)
	raw := strings.Replace(exampleAdvice, "Atlas has a project marker.", text, 1)
	reply := parseLookAdvice(raw, 1)
	if reply == nil || strings.Contains(reply.Observation, "id 1") {
		t.Fatalf("unexpected reply: %+v", reply)
	}
	if parseLookAdvice(strings.Replace(raw, text, strings.Repeat("x", 601), 1), 1) != nil {
		t.Fatal("unbounded explanation")
	}
}

func TestBaseLookUnlinkDuringFinalValidationStopsSend(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	resolutions := 0
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		resolutions++
		if resolutions == 3 { // Preview, send request, then destination check after replay.
			if err := h.workspaceTaskStore.Update(ws.ID, func(current *workspace.Workspace) error {
				return current.DeleteDirectoryReference("Atlas")
			}); err != nil {
				t.Fatal(err)
			}
		}
		return WelcomePlanner{Provider: "local", Model: "m", Pin: "one", Send: func(context.Context, string, string) (string, error) {
			t.Fatal("sent after revocation during replay")
			return "", nil
		}}
	})
	a = inspectFixture(t, h, ws, a)
	var preview lookPreview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &preview)
	a.Action, a.Review = "look_suggest", preview.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
	if resolutions != 3 {
		t.Fatal("did not reach validation boundary")
	}
}
