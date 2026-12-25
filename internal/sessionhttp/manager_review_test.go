package sessionhttp

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestManagerReviewRequiresCurrentHireInActiveHQ(t *testing.T) {
	for index, idea := range []string{"library", "tidy", "shots"} {
		t.Run(idea, func(t *testing.T) {
			h, _ := everydayFixture(t)
			local := true
			h.SetEverydayLookCheck(func(*http.Request, string) bool { return local })
			row := staffedEveryday(t, h, index)
			ws, err := h.workspaceStore.Get(row.WorkspaceID)
			if err != nil {
				t.Fatal(err)
			}
			home := session.ConvertAgentWorkspace(ws)
			h.projectHomeAnchor(home, ws)
			a := workspace.ManagerAssignment{HQ: "hq", Name: row.Manager, Instance: home.QuickSetupManagerID, Idea: idea}
			r := httptest.NewRequest("POST", "/", nil)
			link := ws.AnchorDirectoryReferenceID()
			m, ok := h.ResolveManager(r, ws.ID, link, a)
			if !ok || m.Name != "Keeper" || m.Area != everydayKeys[index] || m.Instance == "" || m.Instance != a.Instance || m.Root == "" {
				t.Fatalf("missing hire: %+v", a)
			}
			if idea == "library" && (m.Collection == nil || m.Collection() != nil) {
				t.Fatal("librarian without a report must not offer a collection")
			}
			reject := func(link string, wrong workspace.ManagerAssignment) {
				t.Helper()
				if _, ok := h.ResolveManager(r, ws.ID, link, wrong); ok {
					t.Fatalf("accepted a stale assignment: %+v", wrong)
				}
			}
			reject("another", a)
			change := a
			change.HQ = "old"
			reject(link, change)
			change = a
			change.Name = "different"
			reject(link, change)
			change = a
			change.Instance = "same-name-replacement"
			reject(link, change)
			change = a
			change.Idea = []string{"tidy", "pin", "library"}[index]
			reject(link, change)
			local = false
			reject(link, a)
		})
	}
}
