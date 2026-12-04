package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
)

// Group 3: creating a workspace whose name matches a restorable one in the
// Trash stops and asks first. The server decides.

func (env *parkingEnv) trashedPortfolio(t *testing.T) string {
	t.Helper()
	const name = "Portfolio"
	id := env.workspaceWithManager(t, name, name+" Manager")
	if w := env.trash(t, id, ""); w.Code != http.StatusOK {
		t.Fatalf("trash %s = %d: %s", name, w.Code, w.Body.String())
	}
	return id
}

func twinOf(t *testing.T, response map[string]any) map[string]any {
	t.Helper()
	conflict, _ := response["conflict"].(map[string]any)
	if conflict == nil || conflict["type"] != trashTwinConflictType {
		t.Fatalf("expected a trash_twin conflict, got %v", response)
	}
	twin, _ := conflict["twin"].(map[string]any)
	return twin
}

func (env *parkingEnv) workspaceCount(t *testing.T) int {
	t.Helper()
	rows, err := env.h.store.ListWorkspaces(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return len(rows)
}

func TestCreateOverATwinAsksFirstAndStartFreshContinues(t *testing.T) {
	env := newParkingEnv(t)
	twinID := env.trashedPortfolio(t)
	before, agentsBefore := env.workspaceCount(t), len(env.h.agentStore.ListAgents())

	w, response := postCreateWorkspace(t, env.h, `{"name":"  portfolio "}`)
	if w.Code != http.StatusConflict {
		t.Fatalf("create over a twin = %d: %s", w.Code, w.Body.String())
	}
	twin := twinOf(t, response)
	if twin["id"] != twinID || twin["name"] != "Portfolio" || twin["kind"] != "workspace" || twin["folder_slug"] != "portfolio" ||
		twin["deleted_at"] == "" || twin["anchored"] != false {
		t.Fatalf("twin = %v", twin)
	}
	if env.workspaceCount(t) != before || len(env.h.agentStore.ListAgents()) != agentsBefore {
		t.Fatal("a refused create made something")
	}

	w, response = postCreateWorkspace(t, env.h, `{"name":"Portfolio","trash_twin":"start_fresh"}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("start fresh = %d: %s", w.Code, w.Body.String())
	}
	// The same decision sent again is not a second workspace.
	if again, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio","trash_twin":"start_fresh"}`); again.Code == http.StatusCreated {
		t.Fatalf("a retried start fresh created a second workspace: %s", again.Body.String())
	}
	if env.workspaceCount(t) != before+1 {
		t.Fatalf("workspaces = %d, want one new", env.workspaceCount(t))
	}
	// The old one cannot come back while the new one uses its name, as the
	// choice says.
	if code, body := env.restore(t, twinID); code != http.StatusConflict {
		t.Fatalf("restore while the new one uses the name = %d %v", code, body)
	}
	_ = response
}

func TestCreateOverATwinRefusesAnUnknownDecision(t *testing.T) {
	env := newParkingEnv(t)
	env.trashedPortfolio(t)
	if w, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio","trash_twin":"restore"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown decision = %d: %s", w.Code, w.Body.String())
	}
}

func TestBringItBackRestoresTheTwinAndCreatesNothing(t *testing.T) {
	env := newParkingEnv(t)
	twinID := env.trashedPortfolio(t)
	before := env.workspaceCount(t)
	if w, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio"}`); w.Code != http.StatusConflict {
		t.Fatalf("create = %d", w.Code)
	}
	if code, body := env.restore(t, twinID); code != http.StatusOK || body["manager_returned"] != true {
		t.Fatalf("bring it back = %d %v", code, body)
	}
	if env.workspaceCount(t) != before || !env.hasAgent("Portfolio Manager") {
		t.Fatal("bring it back created a workspace or lost the manager")
	}
}

func TestTwinThatCannotComeBackIsNeverOffered(t *testing.T) {
	env := newParkingEnv(t)
	twinID := env.trashedPortfolio(t)
	row, err := env.h.store.GetWorkspace(context.Background(), twinID)
	if err != nil {
		t.Fatal(err)
	}
	_, trashedPath := workspaceTrashPaths(row)
	// Emptied from Finder's Trash.
	if err := os.RemoveAll(trashedPath); err != nil {
		t.Fatal(err)
	}
	if w, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio"}`); w.Code != http.StatusCreated {
		t.Fatalf("create over an unrestorable twin = %d: %s", w.Code, w.Body.String())
	}
}

func TestTwinIsTheSameKindOnly(t *testing.T) {
	env := newParkingEnv(t)
	env.trashedPortfolio(t)
	w, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio","kind":"group","unstaffed_group":true}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("a group named like a trashed workspace was asked about: %d %s", w.Code, w.Body.String())
	}
}

func TestSeveralTwinsOfferTheMostRecentlyDeleted(t *testing.T) {
	env := newParkingEnv(t)
	older := env.trashedPortfolio(t)
	if w, _ := postCreateWorkspace(t, env.h, `{"name":"Portfolio","trash_twin":"start_fresh"}`); w.Code != http.StatusCreated {
		t.Fatalf("second create = %d", w.Code)
	}
	rows, _ := env.h.store.ListWorkspaces(context.Background())
	var newer string
	for _, row := range rows {
		if row.Name == "Portfolio" && row.Status != session.WorkspaceStatusTrashed {
			newer = row.ID
		}
	}
	// Make the first deletion clearly older.
	row, _ := env.h.store.GetWorkspace(context.Background(), older)
	trash := row.SharedData[workspaceTrashSharedDataKey].(map[string]any)
	trash["deleted_at"] = time.Now().Add(-48 * time.Hour).UTC().Format(time.RFC3339)
	if err := env.h.store.UpdateWorkspace(context.Background(), row); err != nil {
		t.Fatal(err)
	}
	if w := env.trash(t, newer, ""); w.Code != http.StatusOK {
		t.Fatalf("trash second = %d: %s", w.Code, w.Body.String())
	}
	w, response := postCreateWorkspace(t, env.h, `{"name":"Portfolio"}`)
	if w.Code != http.StatusConflict || twinOf(t, response)["id"] != newer {
		t.Fatalf("offered %v, want the most recently deleted %s", response, newer)
	}
}

func TestTrashTwinCheckReadsWithoutCreating(t *testing.T) {
	env := newParkingEnv(t)
	twinID := env.trashedPortfolio(t)
	for query, want := range map[string]any{
		"name=Portfolio":            twinID,
		"name=PORTFOLIO&kind=group": nil,
		"name=Elsewhere":            nil,
	} {
		w := httptest.NewRecorder()
		env.h.HandleWorkspaces(w, httptest.NewRequest(http.MethodGet, "/api/workspaces/trash-twin?"+query, nil))
		var body map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		twin, _ := body["twin"].(map[string]any)
		var got any
		if twin != nil {
			got = twin["id"]
		}
		if w.Code != http.StatusOK || got != want {
			t.Fatalf("%s = %d %v, want twin %v", query, w.Code, body, want)
		}
	}
}

func TestReviewedCreateAsksAtReview(t *testing.T) {
	env := newParkingEnv(t)
	twinID := env.trashedPortfolio(t)
	w, result := creationOperationRequest(t, env.h, http.MethodPost, "", map[string]any{
		"id": uuid.NewString(), "request": map[string]any{"name": "Portfolio"},
	})
	if w.Code != http.StatusConflict || twinOf(t, result)["id"] != twinID {
		t.Fatalf("review over a twin = %d %s", w.Code, w.Body.String())
	}
	reviewCreationOperation(t, env.h, map[string]any{"name": "Portfolio", "trash_twin": "start_fresh"})
}
