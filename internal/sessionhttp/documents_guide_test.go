package sessionhttp

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDocumentsGuideOnlyBesideWorkspaceAndForCurrentManager(t *testing.T) {
	h, roots := everydayFixture(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	h.currentUserID = func(context.Context) (string, error) { return userprofile.LocalUserID, nil }
	row := staffedEveryday(t, h, 0)
	id := row.WorkspaceID
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	lead, ok := ws.FindUniqueAgentInstance(row.Manager, "")
	if !ok {
		t.Fatal("manager")
	}
	folder, err := h.workspaceStore.GetFolderPath(id)
	if err != nil {
		t.Fatal(err)
	}
	personal := filepath.Join(roots["documents"], workspace.BaseGuideFilename)
	if err = os.WriteFile(personal, []byte("personal"), 0600); err != nil {
		t.Fatal(err)
	}
	g := getGuide(t, h, id, 200)
	if g.FileStatus != "new" || g.FilePath != filepath.Join(folder, workspace.BaseGuideFilename) {
		t.Fatal(g)
	}
	guide := exampleBaseReport()
	guide.Name = "Documents"
	a := guideAction{Action: "save_documents_guide", Revision: g.Revision, Guide: guide}
	welcomePost(t, id, h.BaseGuide, a, 400, nil)
	a.WriteFile = true
	welcomePost(t, id, h.BaseGuide, a, 200, &g)
	if g.FileStatus != "saved" || !g.FileApproved {
		t.Fatal(g)
	}
	chat := func(instance string) string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, id, row.Manager, instance)
	}
	if !strings.Contains(chat(lead.ID), "Map a journey") || chat("someone-else") != "" {
		t.Fatal("manager approval")
	}
	welcomePost(t, id, h.BaseGuide, a, 409, nil)
	a.Revision = g.Revision
	welcomePost(t, id, h.BaseGuide, a, 400, nil)
	a.Action = "replace_documents_guide"
	a.Guide.Projects[0].Description = "Check versions."
	welcomePost(t, id, h.BaseGuide, a, 200, &g)
	if !strings.Contains(chat(lead.ID), "Check versions.") {
		t.Fatal("edit missing")
	}
	guide.Projects[0].Description = "External change."
	if err = os.WriteFile(g.FilePath, guide.markdown(), 0600); err != nil {
		t.Fatal(err)
	}
	if chat(lead.ID) != "" {
		t.Fatal("changed file in chat")
	}
	welcomePost(t, id, h.BaseGuide, a, 409, nil)
	g = getGuide(t, h, id, 200)
	if g.FileStatus != "changed" || g.Guide != nil {
		t.Fatal(g)
	}
	var preview struct{ Review string }
	welcomePost(t, id, h.BaseGuide, guideAction{Action: "preview_guide_file", Revision: g.Revision}, 200, &preview)
	welcomePost(t, id, h.BaseGuide, guideAction{Action: "approve_guide_file", Revision: g.Revision, Review: preview.Review}, 200, nil)
	if !strings.Contains(chat(lead.ID), "External change.") {
		t.Fatal("approved change missing")
	}
	if raw, err := os.ReadFile(personal); err != nil || string(raw) != "personal" {
		t.Fatal("linked file changed", err)
	}
	if err = os.Rename(roots["documents"], roots["documents"]+"-away"); err != nil {
		t.Fatal(err)
	}
	if chat(lead.ID) != "" {
		t.Fatal("detached folder in chat")
	}
	getGuide(t, h, id, 404)
}

func TestDocumentsGuideRejectsOtherAnchors(t *testing.T) {
	for _, i := range []int{1, 2} {
		h, _ := everydayFixture(t)
		h.SetHireLookCheck(func(*http.Request) bool { return true })
		h.currentUserID = func(context.Context) (string, error) { return userprofile.LocalUserID, nil }
		getGuide(t, h, staffedEveryday(t, h, i).WorkspaceID, 404)
	}
}
