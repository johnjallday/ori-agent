package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func hireRequest(row everydayFolder, name string) everydayHire {
	return everydayHire{WorkspaceID: row.WorkspaceID, Review: row.HireReview, Name: name, Character: row.Character}
}

func everydayHires(t *testing.T, h *Handler, hires map[string]everydayHire) []everydayFolder {
	t.Helper()
	body, err := json.Marshal(everydayRequest{Action: "hire", HQ: "hq", Hires: hires})
	if err != nil {
		t.Fatal(err)
	}
	w := everydayPost(h, string(body))
	var result struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
		t.Fatalf("hire: %d %s", w.Code, w.Body)
	}
	return result.Folders
}

func buildEveryday(t *testing.T, h *Handler) []everydayFolder {
	t.Helper()
	selected := map[string]string{}
	for _, row := range everydayReview(t, h) {
		selected[row.Key] = row.Review
	}
	return everydaySetup(t, h, selected)
}

func TestEverydayHirePreservesDownloadsModelInWorkspace(t *testing.T) {
	for _, explicit := range []bool{false, true} {
		h, _ := everydayFixture(t)
		built := buildEveryday(t, h)
		choice := hireRequest(built[1], "Finn")
		models := []folderagent.HireModel{{Provider: "codex", Model: "gpt-5.3-codex", Default: true}}
		if explicit {
			choice.Provider, choice.Model = models[0].Provider, models[0].Model
		}
		req := everydayRequest{Action: "hire", HQ: "hq", Hires: map[string]everydayHire{"downloads": choice}}
		rows := h.everydayFolders(userprofile.LocalUserID, req.HQ, "")
		h.hireEveryday(t.Context(), userprofile.LocalUserID, req, rows, models)
		profile, ok, err := h.workspaceTaskStore.GetWorkspaceAgent(choice.WorkspaceID, choice.Name)
		if !rows[1].Hired || err != nil || !ok || profile == nil {
			t.Fatalf("no Downloads hire: %v %s", err, rows[1].HireProblem)
		}
		if profile.Settings.Provider != choice.Provider || profile.Settings.Model != choice.Model {
			t.Fatalf("hired with %q/%q, saved %q/%q", choice.Provider, choice.Model, profile.Settings.Provider, profile.Settings.Model)
		}
	}
}

func TestEverydayHireSubsetAndReplay(t *testing.T) {
	h, _ := everydayFixture(t)
	built := buildEveryday(t, h)
	before := len(h.agentStore.ListAgents())
	hi := map[string]everydayHire{"documents": hireRequest(built[0], "Art"), "downloads": hireRequest(built[1], "Finn")}
	for attempt := 0; attempt < 2; attempt++ {
		rows := everydayHires(t, h, hi)
		if rows[0].Manager != "Art" || rows[1].Manager != "Finn" || rows[1].LookReview == "" || rows[0].LookReview != "" || rows[2].HireReview == "" || rows[0].Hired != (attempt == 0) || len(h.agentStore.ListAgents()) != before+2 {
			t.Fatalf("result: %+v, agents %v", rows, h.agentStore.ListAgents())
		}
		for _, row := range rows[:2] {
			ws, err := h.anchorStore().Get(row.WorkspaceID)
			if err != nil || len(ws.AgentInstances) != 1 || len(ws.Tasks) != 0 || ws.MCPBindings[0].Enabled || !ws.MCPBindings[0].ExplicitAccess || h.NeedsManagerSetup(ws) {
				t.Fatalf("unexpected workspace: %v, %+v", err, row)
			}
			profile, ok := h.agentStore.GetAgent(row.Manager)
			if !ok || !profile.WorkspaceManager.ManagesWorkspace(row.WorkspaceID) || profile.Appearance.CharacterCatalogID() != row.Character {
				t.Fatalf("wrong profile: %+v", row)
			}
		}
	}
	ws, _ := h.anchorStore().Get(built[0].WorkspaceID)
	if err := h.clearOrdinaryWorkspaceRole(ws, blankManagerRoleID, false); err != nil {
		t.Fatal(err)
	}
	if stale := everydayHires(t, h, hi)[0]; stale.HireReview != "" || stale.Problem == "" || stale.Hired {
		t.Fatalf("removal revived vacancy: %+v", stale)
	}
}

func TestEverydayHiringRefusesConflictsBeforeWrites(t *testing.T) {
	h, _ := everydayFixture(t)
	rows := buildEveryday(t, h)
	if err := h.agentStore.CreateAgent("Taken", &store.CreateAgentConfig{}); err != nil {
		t.Fatal(err)
	}
	before := len(h.agentStore.ListAgents())
	for _, bad := range []string{"arthur", "TAKEN", "Catalog", "hire", " ", "..", "a/b", strings.Repeat("a", 61), "model", "face"} {
		choice := hireRequest(rows[1], bad)
		if bad == "model" {
			choice.Model = "not-offered"
		}
		if bad == "face" {
			choice.Character = "not-assignable"
		}
		result := everydayHires(t, h, map[string]everydayHire{"documents": hireRequest(rows[0], "Arthur"), "downloads": choice})
		if result[1].HireProblem == "" || len(h.agentStore.ListAgents()) != before {
			t.Fatalf("accepted %q: %+v", bad, result)
		}
	}
}

func TestEverydayHiringReplacementDoesNotUndoOtherRoles(t *testing.T) {
	h, roots := everydayFixture(t)
	rows := buildEveryday(t, h)
	path := roots["downloads"]
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	result := everydayHires(t, h, map[string]everydayHire{"documents": hireRequest(rows[0], "Arthur"), "downloads": hireRequest(rows[1], "Finn"), "desktop": hireRequest(rows[2], "Luna")})
	if result[0].Manager != "Arthur" || result[1].HireProblem == "" || result[1].HireReview != "" || result[2].Manager != "Luna" {
		t.Fatalf("partial hire: %+v", result)
	}
	assertAgentAbsent(t, h, "Finn")
}

type failedHireStore struct {
	*workspace.SyncStore
	failID string
}

func (s *failedHireStore) Update(id string, apply func(*workspace.Workspace) error) error {
	if id == s.failID {
		s.failID = ""
		return errors.New("interrupted role save")
	}
	return s.SyncStore.Update(id, apply)
}

func TestEverydayPartialWriteRetryOnlyFillsRemainingVacancy(t *testing.T) {
	h, _ := everydayFixture(t)
	rows := buildEveryday(t, h)
	initial := len(h.agentStore.ListAgents())
	h.workspaceTaskStore = &failedHireStore{SyncStore: h.workspaceTaskStore.(*workspace.SyncStore), failID: rows[1].WorkspaceID}
	hi := map[string]everydayHire{"documents": hireRequest(rows[0], "Arthur"), "downloads": hireRequest(rows[1], "Finn")}
	first := everydayHires(t, h, hi)
	if !first[0].Hired || first[1].HireProblem == "" || first[1].LookReview != "" || first[1].Manager != "" {
		t.Fatalf("partial: %+v", first)
	}
	second := everydayHires(t, h, hi)
	if second[0].Hired || second[0].Manager != "Arthur" || !second[1].Hired || second[1].Manager != "Finn" || len(h.agentStore.ListAgents()) != initial+2 {
		t.Fatalf("retry: %+v", second)
	}
}

func TestFirstStepsReviewsInterruptedHireAndOnlyAttachesShownName(t *testing.T) {
	h, _ := everydayFixture(t)
	row := buildEveryday(t, h)[0]
	creator := h.agentStore.(store.StaffingProfileCreator)
	if _, err := creator.CreateStaffingProfile(t.Context(), "Arthur", &store.CreateAgentConfig{WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: row.WorkspaceID, EverydayReview: row.HireReview}}); err != nil {
		t.Fatal(err)
	}
	post := func(action, name string) everydayFolder {
		t.Helper()
		req := everydayRequest{HQ: "hq", Action: action, FirstSteps: true}
		if name != "" {
			req.Hires = map[string]everydayHire{"documents": hireRequest(row, name)}
		}
		body, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		w := everydayPost(h, string(body))
		var result struct{ Folders []everydayFolder }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
			t.Fatalf("%s: %d %s", action, w.Code, w.Body)
		}
		return result.Folders[0]
	}
	if got := post("review", ""); got.PendingName != "Arthur" || got.Manager != "" {
		t.Fatalf("missing pending profile: %+v", got)
	}
	if got := post("hire", "Arthur 2"); got.Manager != "" || got.HireProblem == "" {
		t.Fatalf("attached different profile: %+v", got)
	}
	if got := post("hire", "Arthur"); got.Manager != "Arthur" || !got.Hired {
		t.Fatalf("failed retry: %+v", got)
	}
	if got := post("review", ""); got.PendingName != "" || got.LookReview == "" {
		t.Fatalf("expected a separate offer: %+v", got)
	}
	if got := everydayReview(t, h)[0]; got.LookReview != "" {
		t.Fatal("changed Quick setup offer")
	}
}

func TestEverydayInterruptedHireFollowsRenamedProfile(t *testing.T) {
	h, _ := everydayFixture(t)
	row := buildEveryday(t, h)[0]
	creator := h.agentStore.(store.StaffingProfileCreator)
	if _, err := creator.CreateStaffingProfile(context.Background(), "Arthur", &store.CreateAgentConfig{WorkspaceManager: &agent.WorkspaceManagerProvenance{WorkspaceID: row.WorkspaceID, EverydayReview: row.HireReview}}); err != nil {
		t.Fatal(err)
	}
	if err := h.agentStore.(store.AgentRenamer).RenameAgent("Arthur", "Renamed"); err != nil {
		t.Fatal(err)
	}
	if err := h.anchorStore().Update(row.WorkspaceID, func(ws *workspace.Workspace) error { ws.Name = "My Library"; return nil }); err != nil {
		t.Fatal(err)
	}
	got := everydayHires(t, h, map[string]everydayHire{"documents": hireRequest(row, "Arthur")})[0]
	if got.Manager != "Renamed" || got.HireReview != "" {
		t.Fatalf("did not reconcile: %+v", got)
	}
	assertAgentAbsent(t, h, "Arthur")
}
