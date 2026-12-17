package folderagent

import (
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"testing"
)

func TestOldSetupDoesNotPromptForNewPermission(t *testing.T) {
	h := downloadsHarness(t, build(t, "a.pdf", "b.jpg"))
	v := h.start(t, "")
	if _, err := h.svc.deps.Store.Update(v.WorkspaceID, func(r *Record) error {
		r.State = StateSetUp
		r.Setup = &Setup{Status: personalassistant.FolderSetupDone, Lines: []personalassistant.FolderPlanLine{{Kind: FolderPlanCapability, Step: "file-curator"}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	h.svc.deps.FilingPermission = func(string) (bool, error) { t.Fatal("looked up retired permission"); return false, nil }
	got, err := h.svc.View(t.Context(), "u1", v.WorkspaceID)
	if err != nil || got.FilingPermissionRequired || got.StationOffer {
		t.Fatal(got, err)
	}
}
