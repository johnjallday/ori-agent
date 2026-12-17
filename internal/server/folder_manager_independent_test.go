package server

import (
	"errors"
	"net/http"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

func withoutFiling(t *testing.T) *draftServerFixture {
	t.Helper()
	f := newDraftServerFixtureWithHome(t, t.TempDir())
	f.builder.fileJanitorService = nil
	f.builder.fileJanitorAutomation = nil
	f.builder.sessionHandler.SetProjectTemplateResolver(func(id, path string) (projecttemplates.Template, error) {
		if id == "file-janitor" || id == "downloads-janitor" {
			t.Errorf("folder hire tried to resolve %q", id)
		}
		return projecttemplates.Template{}, errors.New("blueprint library unavailable")
	})
	if _, ok := f.builder.st.GetAgent("File Curator"); ok {
		t.Fatal("fixture must not include a curator")
	}
	return f
}

func TestIndependentFolderManager_CancelCreatesNothing(t *testing.T) {
	f := withoutFiling(t)
	before, profiles := len(f.builder.workspaceFileStore.CachedWorkspaces()), len(f.builder.st.ListAgents())
	build, _ := seedEditableInbox(t, f)
	draft := build["draft"].(map[string]any)
	role := draft["role_staffing"].([]any)[0].(map[string]any)
	if draft["blank"] != true || draft["template_id"] != nil || role["role_id"] != "manager" || role["name"] != "Desktop Manager" {
		t.Fatalf("not an ordinary manager: %v", draft)
	}
	draft["name"], draft["mission"], role["name"] = "Archive", "Find invoices", "Invoice manager"
	build = saveEditedInbox(t, f, build, false)
	if status, response := f.call(t, http.MethodPost, "/api/workspaces/build-sessions/"+build["id"].(string)+"/abandon", map[string]any{"version": build["version"]}); status != http.StatusOK {
		t.Fatalf("cancel: %d %v", status, response)
	}
	if len(f.builder.workspaceFileStore.CachedWorkspaces()) != before || len(f.builder.st.ListAgents()) != profiles {
		t.Fatal("draft or cancellation created resources")
	}
}
