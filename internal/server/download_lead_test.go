package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/types"
)

// The Mailroom used to learn the lead's face only from the chat check, which
// fails without a model. Who leads the workspace does not depend on one.
func TestDownloadLeadNeedsNoModelAndAGoneAgentIsNobody(t *testing.T) {
	b, id := suggestionLead(t, "", "")
	b.llmFactory = nil
	ag, ok, err := b.workspaceStore.GetWorkspaceAgent(id, "Avery")
	if err != nil || !ok {
		t.Fatal("missing agent")
	}
	ag.Status = types.AgentStatusDisabled // paused, still the lead
	ag.WorkspaceLocalConfigID = "private-id"
	ag.Appearance = types.NewAgentAppearance()
	ag.Appearance.SetUpload("own.png")
	ag.Appearance.SetCharacter("operations-keeper", 1)
	ag.Appearance.Mode = types.AppearanceModeUploaded
	lead := b.downloadLead(id, "Avery")
	if lead == nil || lead.Lead != "Avery" || !lead.WorkspaceCopy || lead.Appearance.UploadedImage() != "own.png" || lead.AppearanceWorkspaceID != id {
		t.Fatalf("the workspace's own copy: %+v", lead)
	}
	if lead.Appearance.Character != nil {
		t.Fatal("disclosed an inactive portrait choice")
	}
	if lead := b.downloadLead(id, "Somebody who left"); lead != nil {
		t.Fatalf("an agent whose record is gone: %+v", lead)
	}
	if lead := b.downloadLead(id, ""); lead != nil {
		t.Fatalf("no lead: %+v", lead)
	}
}
