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

const exampleAdvice = `{"observation":"Atlas has a project marker.","question":"Which part of Atlas matters most?"}`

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
	for _, bad := range []string{atlas, "/", "Launch", "Private", "Excluded", "Undisclosed", ".org", ".com", "destination", ws.ID} {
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
	summary, ids := l.summary([]int{1})
	if !summary.Partial || len(ids) != maxLookItems-2 || ids[0] != 3 || summary.Items[1].Parent != 1 {
		t.Fatalf("%+v", summary)
	}
	for _, name := range []string{"https://example.com", "See /a/b", "\\\\Network", "www.abc.de", "link.co.uk", "user@localhost", "abc.local"} {
		if shareableLookEntry(lookEntry{Title: name, Kind: "Link"}) {
			t.Fatal(name)
		}
	}
}

func TestBaseLookRechecksManagerSourcesAndOwnerAfterSend(t *testing.T) {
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
