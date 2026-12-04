package memoryhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// newRulesTestHandler registers a fresh approval record for the test, the
// way the server does at startup.
func newRulesTestHandler(t *testing.T) (*Handler, string) {
	t.Helper()
	workspace.SetRuleApprovals(workspace.NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json")))
	t.Cleanup(func() { workspace.SetRuleApprovals(nil) })
	h, fs := newTestHandler(t)
	folder, err := fs.GetFolderPath("ws1")
	if err != nil {
		t.Fatal(err)
	}
	return h, folder
}

func serveRules(h *Handler, method, target, body string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/workspaces/{workspaceID}/memory", h.GetMemory)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries", h.AddEntry)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/memory/entries/{index}", h.UpdateEntry)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/memory/entries/{index}", h.DeleteEntry)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries/{index}/promote", h.PromoteEntry)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/entries/{index}/make-rule", h.MakeRule)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules/review", h.ReviewRules)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules", h.AddRule)
	mux.HandleFunc("PUT /api/workspaces/{workspaceID}/memory/rules/{index}", h.UpdateRule)
	mux.HandleFunc("DELETE /api/workspaces/{workspaceID}/memory/rules/{index}", h.RemoveRule)
	mux.HandleFunc("POST /api/workspaces/{workspaceID}/memory/rules/{index}/approve", h.ApproveRule)
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func getMemory(t *testing.T, h *Handler) memoryResponse {
	t.Helper()
	rec := serveRules(h, http.MethodGet, "/api/workspaces/ws1/memory", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET memory: %d %s", rec.Code, rec.Body.String())
	}
	return decodeMemory(t, rec)
}

func ruleBody(text, revision string) string {
	data, _ := json.Marshal(map[string]string{"text": text, "revision": revision})
	return string(data)
}

func ruleAPIError(t *testing.T, rec *httptest.ResponseRecorder) (string, string) {
	t.Helper()
	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &payload)
	if payload.Error.Code != "" {
		return payload.Error.Code, payload.Error.Message
	}
	return payload.Code, payload.Message
}

func TestRulesAPI_ReviewModelAndConcurrentPress(t *testing.T) {
	h, _ := newRulesTestHandler(t)
	const path = "/api/workspaces/ws1/memory/rules/review"
	before := getMemory(t, h)
	if rec := serveRules(h, "POST", path, "{}"); rec.Code != http.StatusServiceUnavailable {
		t.Fatal(rec.Code)
	}
	h.SetRuleReview(func(_ context.Context, snapshot string) (string, error) {
		if !strings.Contains(snapshot, "entries_outside_prompt") || !getMemory(t, h).Rules.Review.Running {
			t.Fatal("missing snapshot or running status")
		}
		if rec := serveRules(h, "POST", path, "{}"); rec.Code != http.StatusConflict {
			t.Fatal(rec.Code)
		}
		return `{"rules_review":[]}`, nil
	}, nil)
	rec := serveRules(h, "POST", path, "{}")
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Body.String())
	}
	after := decodeMemory(t, rec)
	if after.Revision != before.Revision || after.Rules.Review.Running || after.Rules.Review.Count != 0 || after.Rules.Review.ReviewedAt.IsZero() {
		t.Fatal(after.Rules)
	}
}

func TestRulesAPI_AddEditRemove(t *testing.T) {
	h, folder := newRulesTestHandler(t)
	empty := getMemory(t, h)
	if empty.Rules.Count != 0 || empty.Rules.Max != 20 || empty.Rules.MaxChars != 300 || empty.Revision == "" {
		t.Fatalf("empty rules = %+v revision %q", empty.Rules, empty.Revision)
	}

	rec := serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody("Answer in one short paragraph.", empty.Revision))
	if rec.Code != http.StatusOK {
		t.Fatalf("add rule: %d %s", rec.Code, rec.Body.String())
	}
	added := decodeMemory(t, rec)
	if added.Rules.Count != 1 || len(added.Entries) != 1 {
		t.Fatalf("after add = %+v", added)
	}
	rule := added.Entries[0]
	if rule.Rule != "approved" || rule.InPrompt || rule.CanMakeRule || rule.Type != "rule" {
		t.Fatalf("rule entry = %+v", rule)
	}

	rec = serveRules(h, http.MethodPut, "/api/workspaces/ws1/memory/rules/0", ruleBody("Answer in two short sentences.", added.Revision))
	if rec.Code != http.StatusOK {
		t.Fatalf("edit rule: %d %s", rec.Code, rec.Body.String())
	}
	edited := decodeMemory(t, rec)
	if edited.Entries[0].Text != "Answer in two short sentences." || edited.Entries[0].Rule != "approved" {
		t.Fatalf("after edit = %+v", edited.Entries[0])
	}

	rec = serveRules(h, http.MethodDelete, "/api/workspaces/ws1/memory/rules/0?revision="+url.QueryEscape(edited.Revision), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("remove rule: %d %s", rec.Code, rec.Body.String())
	}
	if removed := decodeMemory(t, rec); removed.Rules.Count != 0 || len(removed.Entries) != 0 {
		t.Fatalf("after remove = %+v", removed)
	}
	data, _ := os.ReadFile(filepath.Join(folder, workspace.MemoryFileName))
	if strings.Contains(string(data), "short") {
		t.Fatalf("file still has the rule: %q", data)
	}
}

func TestRulesAPI_Refusals(t *testing.T) {
	h, folder := newRulesTestHandler(t)
	start := getMemory(t, h)

	cases := []struct {
		name, method, target, body string
		status                     int
		code                       string
	}{
		{"stale page", http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody("x", "not-the-revision"), http.StatusConflict, "memory_changed"},
		{"too long", http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody(strings.Repeat("a", 301), start.Revision), http.StatusBadRequest, "rule_too_long"},
		{"secret", http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody("key sk-ant-api03-"+strings.Repeat("c", 40), start.Revision), http.StatusBadRequest, "rule_text_invalid"},
		{"generic add of a rule", http.MethodPost, "/api/workspaces/ws1/memory/entries", `{"text":"sneaky","type":"rule"}`, http.StatusBadRequest, "rule_type_refused"},
	}
	for _, tc := range cases {
		rec := serveRules(h, tc.method, tc.target, tc.body)
		code, message := ruleAPIError(t, rec)
		if rec.Code != tc.status || code != tc.code || message == "" {
			t.Fatalf("%s: %d %q %q (body %s)", tc.name, rec.Code, code, message, rec.Body.String())
		}
	}
	if _, err := os.Stat(filepath.Join(folder, workspace.MemoryFileName)); !os.IsNotExist(err) {
		t.Fatal("a refused action wrote MEMORY.md")
	}

	// The twenty-first rule is refused with the PRD's sentence.
	for i := 0; i < workspace.MaxWorkspaceRules; i++ {
		rev := getMemory(t, h).Revision
		if rec := serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody(fmt.Sprintf("Rule %d.", i), rev)); rec.Code != http.StatusOK {
			t.Fatalf("rule %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	full := getMemory(t, h)
	if full.Rules.Count != 20 {
		t.Fatalf("count = %d", full.Rules.Count)
	}
	rec := serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody("One more.", full.Revision))
	if code, message := ruleAPIError(t, rec); rec.Code != http.StatusConflict || code != "rules_full" ||
		message != "This workspace has 20 rules, the most it can hold. Remove one first." {
		t.Fatalf("21st: %d %q %q", rec.Code, code, message)
	}
	// Generic edit and delete of a rule line are refused too.
	if rec := serveRules(h, http.MethodDelete, "/api/workspaces/ws1/memory/entries/0", ""); rec.Code != http.StatusConflict {
		t.Fatalf("generic delete of a rule: %d %s", rec.Code, rec.Body.String())
	}
	if rec := serveRules(h, http.MethodPut, "/api/workspaces/ws1/memory/entries/0", `{"text":"x","type":"fact"}`); rec.Code != http.StatusConflict {
		t.Fatalf("generic edit of a rule: %d %s", rec.Code, rec.Body.String())
	}
}

func TestRulesAPI_WaitingRuleApproveAndMakeItARule(t *testing.T) {
	h, folder := newRulesTestHandler(t)
	content := "# Workspace Memory\n\n" +
		"- [feedback, 2026-12-01, agent:Manager] The user prefers short replies.\n" +
		"- [rule, 2026-12-01, user] Typed by hand.\n" +
		"- [feedback, 2026-12-01, documents-organizing-abc/1] Invoices go in Finance.\n" +
		"- [fact, 2026-12-01, user] " + strings.Repeat("l", 301) + "\n"
	if err := os.WriteFile(filepath.Join(folder, workspace.MemoryFileName), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	mem := getMemory(t, h)
	if mem.Rules.Count != 0 || mem.Rules.Waiting != 1 {
		t.Fatalf("rules = %+v", mem.Rules)
	}
	waiting := mem.Entries[1]
	if waiting.Rule != "waiting" || waiting.RuleReason != workspace.RuleWaitingAddedOutside || waiting.RuleNote == "" || waiting.InPrompt {
		t.Fatalf("waiting entry = %+v", waiting)
	}
	if !mem.Entries[0].CanMakeRule || mem.Entries[2].CanMakeRule || waiting.CanMakeRule {
		t.Fatalf("can_make_rule: %v %v %v", mem.Entries[0].CanMakeRule, mem.Entries[2].CanMakeRule, waiting.CanMakeRule)
	}

	rec := serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/rules/1/approve", fmt.Sprintf(`{"revision":%q}`, mem.Revision))
	if rec.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", rec.Code, rec.Body.String())
	}
	mem = decodeMemory(t, rec)
	if mem.Entries[1].Rule != "approved" || mem.Rules.Count != 1 {
		t.Fatalf("after approve = %+v", mem.Entries[1])
	}

	rec = serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/entries/0/make-rule", fmt.Sprintf(`{"revision":%q}`, mem.Revision))
	if rec.Code != http.StatusOK {
		t.Fatalf("make it a rule: %d %s", rec.Code, rec.Body.String())
	}
	mem = decodeMemory(t, rec)
	if len(mem.Entries) != 4 || mem.Entries[0].Rule != "approved" || mem.Rules.Count != 2 {
		t.Fatalf("after make it a rule = %+v", mem.Entries)
	}

	for index, code := range map[int]string{2: "rule_not_eligible", 3: "rule_too_long"} {
		rec = serveRules(h, http.MethodPost, fmt.Sprintf("/api/workspaces/ws1/memory/entries/%d/make-rule", index), fmt.Sprintf(`{"revision":%q}`, mem.Revision))
		if got, message := ruleAPIError(t, rec); got != code || message == "" {
			t.Fatalf("make it a rule %d: %d %q %q", index, rec.Code, got, message)
		}
	}
	rec = serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/entries/0/promote", `{"text":"x","category":"projects"}`)
	if code, _ := ruleAPIError(t, rec); rec.Code != http.StatusConflict || code != "memory_entry_not_promotable" {
		t.Fatalf("promote a rule: %d %s", rec.Code, rec.Body.String())
	}
}

func TestRulesAPI_BudgetMeterLeavesRulesOut(t *testing.T) {
	h, _ := newRulesTestHandler(t)
	rev := getMemory(t, h).Revision
	rec := serveRules(h, http.MethodPost, "/api/workspaces/ws1/memory/rules", ruleBody(strings.Repeat("r", 290), rev))
	if rec.Code != http.StatusOK {
		t.Fatalf("add: %d %s", rec.Code, rec.Body.String())
	}
	mem := decodeMemory(t, rec)
	// Only the header counts: the rule line is outside the budget.
	if mem.RawSize != len("# Workspace Memory\n\n") {
		t.Fatalf("raw_size = %d", mem.RawSize)
	}
}
