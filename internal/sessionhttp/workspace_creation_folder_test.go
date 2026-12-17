package sessionhttp

import (
	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/pathselection"
	"testing"
)

func TestReviewedNewWorkspaceLinksOnlyItsSelectionOnce(t *testing.T) {
	h, _, _, cleanup := templateTestEnv(t)
	defer cleanup()
	selections := pathselection.NewStore()
	h.SetTrustedPathSelectionResolver(selections)
	id := uuid.NewString()
	token, err := selections.IssueForCreation(t.TempDir(), id)
	if err != nil {
		t.Fatal(err)
	}
	material := map[string]any{"name": "Winter EP", "mission": "Plan the release", "blank": true, "entry_point": "new_workspace", "create_template_agents": false, "team_intent": map[string]any{"version": 1, "mode": "agentless", "plan_revision": h.buildTemplateAgentPlan(h.blankWorkspaceTemplate("Winter EP")).Revision}, "role_staffing": []string{}, "read_only_folder_token": token}
	review := func(op string) (int, map[string]any) {
		w, result := creationOperationRequest(t, h, "POST", "", map[string]any{"id": op, "request": material})
		return w.Code, result
	}
	if code, _ := review(uuid.NewString()); code != 409 {
		t.Fatalf("wrong operation accepted: %d", code)
	}
	material["access"] = "write"
	if code, _ := review(id); code != 400 {
		t.Fatalf("write accepted: %d", code)
	}
	delete(material, "access")
	code, response := review(id)
	if code != 200 {
		t.Fatalf("review %d: %v", code, response)
	}
	digest := response["operation"].(map[string]any)["review_digest"]
	for range 2 {
		w, result := creationOperationRequest(t, h, "POST", "/"+id+"/confirm", map[string]any{"review_digest": digest})
		if w.Code != 201 || result["read_only_folder"] != "linked" {
			t.Fatalf("confirm %d: %v", w.Code, result)
		}
		ws, err := h.workspaceTaskStore.Get(result["folder"].(map[string]any)["id"].(string))
		if err != nil {
			t.Fatal(err)
		}
		if ws.Mission != "Plan the release" || ws.GoalFirstRunPending || ws.MissionEnabled || ws.Cadence != nil {
			t.Fatalf("expected an inert saved goal, got %q, pending=%t", ws.Mission, ws.GoalFirstRunPending)
		}
		path, err := selections.ResolveForCreation(token, id)
		if err != nil {
			t.Fatal(err)
		}
		matches := 0
		for _, dir := range ws.DirectoryReferences {
			if dir.Path == path {
				matches++
				if ws.ViewLinkedFolder(dir, "").Access != "read" {
					t.Fatal("not read only")
				}
			}
		}
		if matches != 1 || len(ws.AgentInstances) != 0 {
			t.Fatalf("%d linked folders; %d agents", matches, len(ws.AgentInstances))
		}
	}
}
