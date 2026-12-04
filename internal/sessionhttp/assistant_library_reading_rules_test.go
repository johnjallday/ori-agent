package sessionhttp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// oneFolder resolves every workspace to one directory: the Home's MEMORY.md.
type oneFolder string

func (f oneFolder) GetFolderPath(string) (string, error) { return string(f), nil }

func readingRulesHome(t *testing.T) (*Handler, *workspace.Workspace, *workspace.MemoryStore) {
	t.Helper()
	handler, store, station := songDetailsHome(t)
	seedReadingLibrary(t, store, station)
	folder := t.TempDir()
	handler.readingRulesFolders = oneFolder(folder)
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	return handler, station, workspace.NewMemoryStore(oneFolder(folder))
}

func readingRules(t *testing.T, handler *Handler, homeID string) map[string]any {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetAssistantLibraryReadings(response, assistantProgramRequest(http.MethodGet, "/library/readings", homeID, ""))
	var view map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &view); err != nil {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	rules, _ := view["rules"].(map[string]any)
	return rules
}

func confirmWithRules(t *testing.T, handler *Handler, homeID, key, revision string, sentences ...string) (int, map[string]any) {
	t.Helper()
	encoded, _ := json.Marshal(sentences)
	body := fmt.Sprintf(`{"suggestion_id":"suggestion","ruling_ids":[],"rules":{"revision":%q,"sentences":%s},"idempotency_key":%q,"confirm":true}`,
		revision, encoded, key)
	return libraryAction(t, handler.ConfirmAssistantLibraryReading, homeID, "root", body)
}

func TestAReviewsSentencesBecomeTheHomesRulesAfterItsReadingIsSaved(t *testing.T) {
	handler, station, memory := readingRulesHome(t)
	rules := readingRules(t, handler, station.ID)
	if rules["approved"] != float64(0) || rules["max"] != float64(20) || rules["revision"] == "" {
		t.Fatalf("rules = %+v", rules)
	}
	code, result := confirmWithRules(t, handler, station.ID, "save-1", rules["revision"].(string),
		"Each folder in Clients holds one client's work.", "Loose ones are grouped by year.")
	if code != http.StatusOK || result["confirm_key"] != "save-1" {
		t.Fatalf("confirm: %d %+v", code, result)
	}
	saved := result["rules"].(map[string]any)
	if len(saved["saved"].([]any)) != 2 || saved["approved"] != float64(2) || saved["error"] != nil {
		t.Fatalf("rules = %+v", saved)
	}
	approved, _ := memory.ApprovedRules(station.ID)
	if len(approved) != 2 || approved[0] != "Each folder in Clients holds one client's work." {
		t.Fatalf("approved = %q", approved)
	}
	// Not left waiting among Memory's suggestions.
	if pending, _ := memory.RuleProposals(station.ID); len(pending) != 0 {
		t.Fatalf("pending = %+v", pending)
	}
}

func TestWhenTheRulesCannotBeSavedTheReadingStandsAndTheyCanBeSavedAgain(t *testing.T) {
	handler, station, memory := readingRulesHome(t)
	stale := readingRules(t, handler, station.ID)["revision"].(string)
	// Memory changes after the page read it.
	if err := memory.AddRule(station.ID, stale, "A rule typed in Memory."); err != nil {
		t.Fatal(err)
	}
	code, result := confirmWithRules(t, handler, station.ID, "save-1", stale, "Clients hold one client each.")
	if code != http.StatusOK {
		t.Fatalf("confirm: %d", code)
	}
	failed := result["rules"].(map[string]any)
	if failed["reason"] != "changed" || len(failed["not_saved"].([]any)) != 1 || !strings.Contains(failed["error"].(string), "Memory changed") {
		t.Fatalf("rules = %+v", failed)
	}
	// The reading was saved first: the suggestion no longer waits.
	if _, view, _ := getReadings(t, handler, station.ID, ""); view.Folders[0].Suggestion != nil {
		t.Fatal("the reading was not saved")
	}
	again := func(key, revision string) (int, map[string]any) {
		body := fmt.Sprintf(`{"confirm_key":%q,"revision":%q,"sentences":["Clients hold one client each."]}`, key, revision)
		return libraryAction(t, handler.SaveAssistantLibraryReadingRules, station.ID, "root", body)
	}
	fresh := readingRules(t, handler, station.ID)["revision"].(string)
	if code, _ := again("someone-else", fresh); code != http.StatusConflict {
		t.Fatalf("rules for a save that is not this folder's last: %d", code)
	}
	code, retried := again("save-1", fresh)
	if code != http.StatusOK || len(retried["saved"].([]any)) != 1 || retried["approved"] != float64(2) {
		t.Fatalf("again: %d %+v", code, retried)
	}
	// Retrying the whole save adds nothing twice.
	_, replay := confirmWithRules(t, handler, station.ID, "save-1", readingRules(t, handler, station.ID)["revision"].(string),
		"Clients hold one client each.")
	if replay["replay"] != true || len(replay["rules"].(map[string]any)["already"].([]any)) != 1 {
		t.Fatalf("replay = %+v", replay)
	}
}

func TestAHomeWithTwentyRulesSavesTheReadingAndSaysTheRulesWereNot(t *testing.T) {
	handler, station, memory := readingRulesHome(t)
	for i := range workspace.MaxWorkspaceRules {
		view, _ := memory.RuleView(station.ID)
		if err := memory.AddRule(station.ID, view.Revision, fmt.Sprintf("Rule %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	rules := readingRules(t, handler, station.ID)
	_, result := confirmWithRules(t, handler, station.ID, "save-full", rules["revision"].(string), "One more.")
	full := result["rules"].(map[string]any)
	if full["reason"] != "full" || !strings.Contains(full["error"].(string), "20 of its 20 rules") {
		t.Fatalf("rules = %+v", full)
	}
	if result["confirm_key"] != "save-full" {
		t.Fatalf("the reading was not saved: %+v", result)
	}
	raw, _ := os.ReadFile(filepath.Join(memoryFolder(handler), workspace.MemoryFileName))
	if strings.Contains(string(raw), "One more.") {
		t.Fatal("a twenty-first rule was written")
	}
}

func memoryFolder(handler *Handler) string { return string(handler.readingRulesFolders.(oneFolder)) }
