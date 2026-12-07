package sessionhttp

import (
	"net/http"
	"reflect"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// HomeTagsField names the tags field of the Home's pinned, turned-on package.
// It is what the server reads a plugin page's tags with, so a page granted the
// Home's tags sees exactly what the owner's Songs list shows, and nothing once
// the package is turned off.
func TestHomeTagsField_IsThePinnedPackagesAndGoesWhenTurnedOff(t *testing.T) {
	handler, station, installed := tagsHome(t, true)
	key := station.GetAssistantProgramState().Key.Normalize()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	if got := handler.HomeTagsField(scope); got != "tags" {
		t.Fatalf("tags field = %q", got)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["hiphop","melodic"]}},"idempotency_key":"labels-1"}`); code != http.StatusOK {
		t.Fatalf("add: %d %s", code, body)
	}
	read := func() projectlibrary.SearchPage {
		t.Helper()
		page, err := handler.assistantLibraryStore().QueryLabels(scope, projectlibrary.Search{PageSize: 50, TagsField: handler.HomeTagsField(scope)})
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	if page := read(); !reflect.DeepEqual(rowTags(page, "slow"), []string{"hiphop", "melodic"}) || len(rowTags(page, "fast")) != 0 || len(page.Tags) != 0 {
		t.Fatalf("a page's read: rows %+v tags in use %+v", page.Rows, page.Tags)
	}

	// Not this Home's own scope, or no handler: no field.
	other := scope
	other.ProgramID = "another-program"
	if handler.HomeTagsField(projectlibrary.Scope{HomeID: "another"}) != "" || handler.HomeTagsField(other) != "" || (*Handler)(nil).HomeTagsField(scope) != "" {
		t.Fatal("a tags field outside the Home's own scope")
	}

	// Turned off: the tags leave the page's read as they leave every screen.
	(*installed)[0].Enabled = false
	if got := handler.HomeTagsField(scope); got != "" {
		t.Fatalf("turned off: tags field = %q", got)
	}
	if page := read(); len(rowTags(page, "slow")) != 0 {
		t.Fatalf("turned off: rows %+v", page.Rows)
	}
	(*installed)[0].Enabled = true
	if page := read(); !reflect.DeepEqual(rowTags(page, "slow"), []string{"hiphop", "melodic"}) {
		t.Fatalf("back on: rows %+v", page.Rows)
	}

	// A package that declares no tags field has none.
	plain, plainHome, _ := tagsHome(t, false)
	plainKey := plainHome.GetAssistantProgramState().Key.Normalize()
	if got := plain.HomeTagsField(projectlibrary.Scope{OwnerUserID: plainHome.OwnerUserID, HomeID: plainHome.ID, ProviderID: plainKey.PluginID, ProgramID: plainKey.ProgramID}); got != "" {
		t.Fatalf("no tags field declared: %q", got)
	}
}
