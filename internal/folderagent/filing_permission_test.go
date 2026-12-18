package folderagent

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/personalassistant"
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
	got, err := h.svc.View(t.Context(), "u1", v.WorkspaceID)
	if err != nil || got.FilingPermissionRequired || got.StationOffer {
		t.Fatal(got, err)
	}
}
