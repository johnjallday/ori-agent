package sessionhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func everydayFixture(t *testing.T) (*Handler, map[string]string) {
	t.Helper()
	h, _, _, cleanup := templateTestEnv(t)
	t.Cleanup(cleanup)
	home := canonicalAnchorTestDir(t)
	roots := make(map[string]string)
	for _, key := range everydayKeys {
		roots[key] = filepath.Join(home, "redirected-"+key)
		if err := os.Mkdir(roots[key], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	h.SetFolderManagerService(folderagent.NewService(folderagent.Deps{
		Store:           folderagent.NewStore(h.workspaceStore.GetFolderPath),
		KnownFolderRoot: func(key string) (string, error) { return roots[key], nil },
		ActiveHQ: func(_ context.Context, owner string) string {
			if owner == userprofile.LocalUserID {
				return "hq"
			}
			return ""
		},
	}))
	return h, roots
}

func everydayPost(h *Handler, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.HandleEverydayFolders(w, httptest.NewRequest("POST", "/", strings.NewReader(body)), userprofile.LocalUserID)
	return w
}

func everydayReview(t *testing.T, h *Handler) []everydayFolder {
	t.Helper()
	w := everydayPost(h, `{"hq":"hq","action":"review"}`)
	var result struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
		t.Fatalf("review: %d %s", w.Code, w.Body)
	}
	return result.Folders
}

func everydaySetup(t *testing.T, h *Handler, selected map[string]string) []everydayFolder {
	t.Helper()
	body, err := json.Marshal(everydayRequest{HQ: "hq", Action: "setup", Selected: selected})
	if err != nil {
		t.Fatal(err)
	}
	w := everydayPost(h, string(body))
	var result struct{ Folders []everydayFolder }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
		t.Fatalf("setup: %d %s", w.Code, w.Body)
	}
	return result.Folders
}

func TestEverydaySetupOnlySelectedAndRetryUnresolved(t *testing.T) {
	h, roots := everydayFixture(t)
	initial := everydayReview(t, h)
	before := len(h.agentStore.ListAgents())
	selected := map[string]string{"downloads": initial[1].Review, "desktop": initial[2].Review}
	move := func(a, b string) {
		if err := os.Rename(a, b); err != nil {
			t.Fatal(err)
		}
	}
	move(roots["desktop"], roots["desktop"]+".away")
	first := everydaySetup(t, h, selected)
	if first[0].WorkspaceID != "" || !first[1].Added || first[2].Problem == "" || len(h.agentStore.ListAgents()) != before {
		t.Fatalf("partial result: %+v agents %v", first, h.agentStore.ListAgents())
	}
	move(roots["desktop"]+".away", roots["desktop"])
	second := everydaySetup(t, h, selected)
	if second[1].WorkspaceID != first[1].WorkspaceID || !second[2].Added || len(h.agentStore.ListAgents()) != before {
		t.Fatalf("replay: %+v", second)
	}
	for _, row := range second[1:] {
		for _, store := range []interface {
			Get(string) (*workspace.Workspace, error)
		}{h.workspaceStore, h.anchorStore()} {
			ws, err := store.Get(row.WorkspaceID)
			if err != nil {
				t.Fatal(err)
			}
			if !ws.IsAnchored() || row.Manager != "" || row.HireReview == "" || row.LookReview != "" || ws.EntryAgentName() != "" || len(ws.AgentInstances) != 0 || len(ws.MCPBindings) != 1 || ws.MCPBindings[0].Enabled || !ws.MCPBindings[0].ExplicitAccess || len(ws.Tasks) != 0 {
				t.Fatalf("unexpected setup: manager %q, bindings %+v, tickets %d", ws.EntryAgentName(), ws.MCPBindings, len(ws.Tasks))
			}
			if !h.NeedsManagerSetup(ws) || ws.SharedData[workspace.EverydayVacancyKey] != row.HireReview {
				t.Fatal("unverified vacancy")
			}
		}
		if entries, err := os.ReadDir(roots[row.Key]); err != nil || len(entries) != 0 {
			t.Fatalf("modified original: %v %v", entries, err)
		}
	}
}

func TestEverydayOpenRoleAllowsVisitsOnlyWhileVerified(t *testing.T) {
	h, roots := everydayFixture(t)
	row := everydaySetup(t, h, map[string]string{"downloads": everydayReview(t, h)[1].Review})[1]
	ws, err := h.workspaceStore.Get(row.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	check := func(wantGate bool) {
		t.Helper()
		if h.NeedsManagerSetupForVisit(ws) != wantGate || h.buildWorkspaceRoster(ws).ManagerSetupRequired != wantGate || !h.NeedsManagerSetup(ws) {
			t.Fatalf("visit and roster must agree on gate %t without permitting agent work", wantGate)
		}
	}
	check(false)
	ws.SharedData[workspace.EverydayVacancyKey] = "unverified"
	check(true)
	ws.SharedData[workspace.EverydayVacancyKey] = row.HireReview
	ws.MCPBindings[0].Enabled = true
	check(true)
	ws.MCPBindings[0].Enabled = false
	check(false)
	if err := os.Rename(roots["downloads"], roots["downloads"]+".away"); err != nil {
		t.Fatal(err)
	}
	check(true)
}

func TestEverydayNoAutomaticMailroomReadsOnHomeOrInWorkspace(t *testing.T) {
	h, roots := everydayFixture(t)
	if !h.folderManager.IsDownloads(roots["downloads"]) {
		t.Fatal("expected a known Downloads root")
	}
	row := everydaySetup(t, h, map[string]string{"downloads": everydayReview(t, h)[1].Review})[1]
	ws, err := h.workspaceStore.Get(row.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	projection := session.ConvertAgentWorkspace(ws)
	h.hydrateWorkspaceMetadataInto(projection)
	if projection.DownloadsDirectoryID != "" || projection.EverydayFolder != "downloads" {
		t.Fatal("Home would poll Downloads")
	}
	if projection.QuickSetupReadyFolder != "" {
		t.Fatal("an open role must keep Quick setup available")
	}
	payload := map[string]any{}
	h.addWorkspaceFolderPresentation(payload, projection)
	refs, ok := payload["directory_references"].([]map[string]any)
	if !ok || len(refs) != 1 || refs[0]["downloads"] != nil {
		t.Fatalf("expected a plain reference without mailroom polling: %+v", refs)
	}
	everydayHires(t, h, map[string]everydayHire{"downloads": hireRequest(row, "Finn")})
	h.hydrateWorkspaceMetadataInto(projection)
	if projection.QuickSetupReadyFolder != "downloads" || projection.DownloadsDirectoryID != "" {
		t.Fatal("a staffed folder should count as ready without opting into a first look")
	}
}

func TestEverydayRefusesReplacementAtReviewAndCommit(t *testing.T) {
	for _, late := range []bool{false, true} {
		h, roots := everydayFixture(t)
		review := everydayReview(t, h)[0].Review
		change := func() {
			path := roots["documents"]
			if err := os.Rename(path, path+"-old"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0o750); err != nil {
				t.Fatal(err)
			}
		}
		if late {
			h.store = anchorChangedOnCreateStore{HybridStore: h.store, afterCreate: change}
		} else {
			change()
		}
		result := everydaySetup(t, h, map[string]string{"documents": review})
		if result[0].Problem == "" || result[0].WorkspaceID != "" {
			t.Fatalf("accepted replacement: %+v", result[0])
		}
		if rows, err := h.store.ListWorkspaces(t.Context()); err != nil || len(rows) != 0 {
			t.Fatalf("retained changed anchor: %v %v", rows, err)
		}
		assertAgentAbsent(t, h, "Documents Manager")
	}
}

func TestEverydayReusesOrdinaryOwnerWithoutChangingAccess(t *testing.T) {
	h, roots := everydayFixture(t)
	review := everydayReview(t, h)[0].Review
	created, err := h.CreateFolderAgentWorkspace(t.Context(), FolderAgentWorkspaceRequest{Name: "Records", AnchorPath: roots["documents"], AgentName: "My librarian"})
	if err != nil {
		t.Fatal(err)
	}
	before, err := h.workspaceStore.Get(created.ID)
	if err != nil {
		t.Fatal(err)
	}
	result := everydaySetup(t, h, map[string]string{"documents": review})
	if row := result[0]; row.WorkspaceID != created.ID || row.Added || row.Manager != "My librarian" || row.Review != "" {
		t.Fatalf("did not reuse: %+v", row)
	}
	after, err := h.workspaceStore.Get(created.ID)
	if err != nil || !after.MCPBindings[0].Enabled || after.MCPBindings[0].ID != before.MCPBindings[0].ID || !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Fatal("existing workspace changed")
	}
	projection := session.ConvertAgentWorkspace(after)
	h.hydrateWorkspaceMetadataInto(projection)
	if projection.QuickSetupReadyFolder != "documents" || projection.EverydayFolder != "" {
		t.Fatal("an existing workspace should count as ready without changing its artwork")
	}
	if err := h.workspaceStore.Update(created.ID, func(ws *workspace.Workspace) error { ws.OwnerUserID = "other"; return nil }); err != nil {
		t.Fatal(err)
	}
	if row := everydayReview(t, h)[0]; row.WorkspaceID != "" || row.Review != "" || row.Problem == "" {
		t.Fatal("foreign owner disclosed or ignored")
	}
	h.hydrateWorkspaceMetadataInto(projection)
	if projection.QuickSetupReadyFolder != "" {
		t.Fatal("a previous owner's setup should not still count as ready")
	}
}

func TestEverydayDoubleSubmitAndLateFailure(t *testing.T) {
	h, _ := everydayFixture(t)
	h.workspaceWelcomeCreated = func(context.Context, string) error { return errors.New("late failure") }
	review := everydayReview(t, h)[1].Review
	before := len(h.agentStore.ListAgents())
	body := `{"action":"setup","hq":"hq","selected":{"downloads":"` + review + `"}}`
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() {
			w := everydayPost(h, body)
			if w.Code != 200 || !strings.Contains(w.Body.String(), everydayID(review)) {
				t.Errorf("unreconciled response: %d %s", w.Code, w.Body)
			}
		})
	}
	wg.Wait()
	ids, err := h.workspaceStore.List()
	if err != nil || len(ids) != 1 || len(h.agentStore.ListAgents()) != before {
		t.Fatal("duplicate manager or sidecar")
	}
}

func TestEverydayVacancyRequiresOriginalReviewAndBothStores(t *testing.T) {
	h, _ := everydayFixture(t)
	row := everydaySetup(t, h, map[string]string{"documents": everydayReview(t, h)[0].Review})[0]
	if row.HireReview == "" || everydayReview(t, h)[0].HireReview != row.HireReview {
		t.Fatal("vacancy lost across review")
	}
	if other := h.everydayFolders(userprofile.LocalUserID, "other", "")[0]; other.HireReview != "" || other.Problem == "" {
		t.Fatal("new HQ inherited the vacancy")
	}
	if err := h.workspaceStore.Update(row.WorkspaceID, func(ws *workspace.Workspace) error {
		delete(ws.SharedData, workspace.EverydayVacancyKey)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if stale := everydayReview(t, h)[0]; stale.HireReview != "" || stale.Problem == "" || stale.Review != "" {
		t.Fatal("a missing manager became an offer")
	}
}

func TestEverydayReviewMetadataOnly(t *testing.T) {
	h, roots := everydayFixture(t)
	rows := everydayReview(t, h)
	for i, row := range rows {
		if row.Key != everydayKeys[i] || row.Path != roots[row.Key] || row.Review == "" || row.WorkspaceID != "" {
			t.Fatalf("unexpected offer: %+v", row)
		}
	}
	if err := os.WriteFile(filepath.Join(roots["documents"], "workspace.json"), []byte(`{"name":"Private"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	roots["desktop"] = roots["downloads"]
	for _, row := range everydayReview(t, h) {
		if row.Problem == "" || row.Review != "" || strings.Contains(row.Problem, "Private") {
			t.Fatalf("unsafe offer: %+v", row)
		}
	}
	delete(roots, "desktop")
	if rows := everydayReview(t, h); rows[1].Review == "" || rows[2].Review != "" {
		t.Fatalf("unavailable peer: %+v", rows)
	}
	for _, bad := range []string{`{"hq":"other","action":"review"}`, `{"hq":"hq","action":"review","path":"/"}`, `{"hq":"hq","action":"review"}{}`} {
		if everydayPost(h, bad).Code < 400 {
			t.Fatalf("accepted %s", bad)
		}
	}
	if ids, err := h.workspaceStore.List(); err != nil || len(ids) != 0 {
		t.Fatalf("review created workspaces: %v / %v", ids, err)
	}
}

func TestFirstStepsLinkIdentitySurvivesLostSetupReply(t *testing.T) {
	h, _ := everydayFixture(t)
	review := func() everydayFolder {
		t.Helper()
		w := everydayPost(h, `{"hq":"hq","action":"review","first_steps":true}`)
		var result struct{ Folders []everydayFolder }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
			t.Fatalf("review: %d %s", w.Code, w.Body)
		}
		return result.Folders[2]
	}
	before := review()
	if before.LinkID == "" || before.LinkID == before.Review || everydayReview(t, h)[2].LinkID != "" {
		t.Fatal("link identity must be separate from permission and Quick setup")
	}
	if w := everydayPost(h, `{"hq":"hq","action":"setup","selected":{"desktop":"`+before.LinkID+`"}}`); w.Code != 400 {
		t.Fatal("an expected ID authorized setup")
	}
	const request = "b7829165-644a-4395-8066-2759d2ebe1ec"
	link := func(key string) everydayFolder {
		t.Helper()
		w := everydayPost(h, `{"hq":"hq","action":"setup","link_request":"`+key+`","selected":{"desktop":"`+before.Review+`"}}`)
		var result struct{ Folders []everydayFolder }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Folders) != 3 {
			t.Fatalf("setup: %s", w.Body)
		}
		return result.Folders[2]
	}
	if !link(request).Added || link("c7829165-644a-4395-8066-2759d2ebe1ec").Added {
		t.Fatal("another tab claimed the same link")
	}
	after := review()
	if after.WorkspaceID != before.LinkID || after.LinkRequest != request || after.HireReview == "" || after.Review != "" || after.LinkID != "" {
		t.Fatalf("lost the link receipt: %+v", after)
	}
}
