package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func newRuleTestStore(t *testing.T) (*MemoryStore, *RuleApprovals, string) {
	t.Helper()
	store, dir := newTestMemoryStore(t)
	approvals := NewRuleApprovals(filepath.Join(t.TempDir(), "workspace_rules.json"))
	return store.WithRuleApprovals(approvals), approvals, dir
}

func ruleRevision(t *testing.T, store *MemoryStore) string {
	t.Helper()
	view, err := store.RuleView("ws1")
	if err != nil {
		t.Fatalf("RuleView: %v", err)
	}
	return view.Revision
}

func readMemoryFile(t *testing.T, dir string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, MemoryFileName))
	if err != nil {
		t.Fatalf("read memory: %v", err)
	}
	return string(data)
}

func ruleStatusAt(t *testing.T, store *MemoryStore, text string) MemoryRuleStatus {
	t.Helper()
	view, err := store.RuleView("ws1")
	if err != nil {
		t.Fatalf("RuleView: %v", err)
	}
	for i, entry := range view.Entries {
		if entry.Text == text {
			return view.Statuses[i]
		}
	}
	t.Fatalf("no entry %q", text)
	return MemoryRuleStatus{}
}

func entryIndex(t *testing.T, store *MemoryStore, text string) int {
	t.Helper()
	doc, err := store.Read("ws1")
	if err != nil {
		t.Fatal(err)
	}
	for i, entry := range doc.Entries() {
		if entry.Text == text {
			return i
		}
	}
	t.Fatalf("no entry %q", text)
	return -1
}

var approvedRuleLine = regexp.MustCompile(`^- \[rule, \d{4}-\d{2}-\d{2}, owner:[0-9a-f]{12}\] (.+)$`)

func TestAddRule_WritesAnOwnerLineAndApprovesIt(t *testing.T) {
	store, approvals, dir := newRuleTestStore(t)
	// A workspace with no MEMORY.md yet: the first rule creates it.
	if err := store.AddRule("ws1", ruleRevision(t, store), "  Answer in one short paragraph and end with the word DONE.  "); err != nil {
		t.Fatalf("AddRule: %v", err)
	}
	content := readMemoryFile(t, dir)
	if !strings.HasPrefix(content, "# Workspace Memory\n\n") {
		t.Fatalf("missing header: %q", content)
	}
	lines := strings.Split(strings.TrimSpace(content), "\n")
	last := lines[len(lines)-1]
	if m := approvedRuleLine.FindStringSubmatch(last); m == nil || m[1] != "Answer in one short paragraph and end with the word DONE." {
		t.Fatalf("rule line = %q", last)
	}
	rules, err := store.ApprovedRules("ws1")
	if err != nil || len(rules) != 1 || rules[0] != "Answer in one short paragraph and end with the word DONE." {
		t.Fatalf("ApprovedRules = %v, %v", rules, err)
	}
	if got := approvals.For("ws1"); len(got) != 1 {
		t.Fatalf("approval record = %v", got)
	}
	// The record holds a hash, never the text.
	record, _ := os.ReadFile(approvals.path)
	if strings.Contains(string(record), "DONE") {
		t.Fatalf("record leaked rule text: %s", record)
	}
}

func TestRules_StayOutOfReferenceMemory(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	writeTestMemoryFile(t, dir, "# Workspace Memory\n\n- [fact, 2026-12-01, user] Ordinary fact.\n- [rule, 2026-12-01, user] Typed by hand.\n")
	if err := store.AddRule("ws1", ruleRevision(t, store), "Never rename a project file."); err != nil {
		t.Fatal(err)
	}
	doc, _ := store.Read("ws1")
	section := RenderMemoryPromptSection(doc, true)
	for _, leaked := range []string{"Never rename a project file.", "Typed by hand."} {
		if strings.Contains(section, leaked) {
			t.Fatalf("memory section carries rule %q:\n%s", leaked, section)
		}
	}
	if !strings.Contains(section, "Ordinary fact.") {
		t.Fatalf("ordinary entry missing:\n%s", section)
	}
	for i, in := range MemoryPromptSelection(doc.Entries()) {
		if doc.Entries()[i].Type == MemoryTypeRule && in {
			t.Fatalf("rule %d marked in the memory section", i)
		}
	}
	raw, _ := store.ReadPromptRaw("ws1")
	if strings.Contains(raw, "Never rename") || strings.Contains(raw, "Typed by hand") || !strings.Contains(raw, "Ordinary fact.") {
		t.Fatalf("workspace.memory raw = %q", raw)
	}
	// Rules do not count against the budget.
	view, _ := store.RuleView("ws1")
	if MemoryBudgetBytes(view.Raw) >= len(view.Raw) {
		t.Fatalf("budget bytes %d should leave out rule lines of %d", MemoryBudgetBytes(view.Raw), len(view.Raw))
	}
}

func TestRules_StillApprovedWhenMemoryIsOverBudget(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	var b strings.Builder
	b.WriteString("# Workspace Memory\n\n")
	for i := 0; i < 60; i++ {
		fmt.Fprintf(&b, "- [fact, 2026-11-%02d, user] %s\n", i%28+1, strings.Repeat(fmt.Sprintf("filler %d ", i), 20))
	}
	writeTestMemoryFile(t, dir, b.String())
	if err := store.AddRule("ws1", ruleRevision(t, store), "End every reply with DONE."); err != nil {
		t.Fatal(err)
	}
	doc, _ := store.Read("ws1")
	if !strings.Contains(RenderMemoryPromptSection(doc, false), "memory truncated") {
		t.Fatal("fixture should be over budget")
	}
	rules, _ := store.ApprovedRules("ws1")
	if len(rules) != 1 {
		t.Fatalf("rules = %v", rules)
	}
	section := RenderRulesPromptSection(rules)
	if !strings.Contains(section, "- End every reply with DONE.") || !strings.Contains(section, "name the rule and ask") {
		t.Fatalf("rules section = %q", section)
	}
}

func TestRules_WaitingReasons(t *testing.T) {
	store, approvals, dir := newRuleTestStore(t)
	if err := store.AddRule("ws1", ruleRevision(t, store), "Approved then edited by hand."); err != nil {
		t.Fatal(err)
	}
	// Edit the approved text outside Ori.
	content := strings.Replace(readMemoryFile(t, dir), "Approved then edited by hand.", "Approved then quietly changed.", 1)
	content += "- [rule, 2026-12-02, agent:Scout] An agent wrote this rule.\n"
	content += "- [rule, 2026-12-02, owner:abcdefabcdef] Copied from another computer.\n"
	content += "- [rule, 2026-12-02, user] " + strings.Repeat("x", RuleMaxChars+1) + "\n"
	writeTestMemoryFile(t, dir, content)

	for text, want := range map[string]string{
		"Approved then quietly changed.":    RuleWaitingChangedOutside,
		"An agent wrote this rule.":         RuleWaitingAddedOutside,
		"Copied from another computer.":     RuleWaitingNotApproved,
		strings.Repeat("x", RuleMaxChars+1): RuleWaitingInvalid,
	} {
		status := ruleStatusAt(t, store, text)
		if !status.Rule || status.Approved || status.Reason != want {
			t.Fatalf("%.30q: status = %+v, want waiting %s", text, status, want)
		}
		if RuleWaitingSentence(status) == "" {
			t.Fatalf("%.30q: no sentence", text)
		}
	}
	if rules, _ := store.ApprovedRules("ws1"); len(rules) != 0 {
		t.Fatalf("waiting rules were approved: %v", rules)
	}
	// A folder copied to a computer with no record: everything waits.
	other := NewMemoryStore(store.resolver).WithRuleApprovals(NewRuleApprovals(filepath.Join(t.TempDir(), "other.json")))
	_ = approvals
	if rules, _ := other.ApprovedRules("ws1"); len(rules) != 0 {
		t.Fatalf("another computer approved %v", rules)
	}
}

func TestApproveRule_ApprovesTheTextAsItReads(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	writeTestMemoryFile(t, dir, "# Workspace Memory\n\n- [rule, 2026-12-01, user] Keep replies short.\n- [fact, 2026-12-01, user] Unrelated.\n")
	index := entryIndex(t, store, "Keep replies short.")
	if err := store.ApproveRule("ws1", ruleRevision(t, store), index); err != nil {
		t.Fatalf("ApproveRule: %v", err)
	}
	if status := ruleStatusAt(t, store, "Keep replies short."); !status.Approved {
		t.Fatalf("status = %+v", status)
	}
	content := readMemoryFile(t, dir)
	if !strings.Contains(content, "- [fact, 2026-12-01, user] Unrelated.\n") {
		t.Fatalf("other lines changed: %q", content)
	}
	if err := store.ApproveRule("ws1", ruleRevision(t, store), index); !errors.Is(err, ErrRuleAlreadyApproved) {
		t.Fatalf("second approve = %v", err)
	}
}

func TestApproveRule_RefusesTooLongAndSecretText(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	long := strings.Repeat("y", RuleMaxChars+5)
	writeTestMemoryFile(t, dir, "- [rule, 2026-12-01, user] "+long+"\n- [rule, 2026-12-01, user] token sk-ant-api03-"+strings.Repeat("a", 40)+"\n")
	before := readMemoryFile(t, dir)
	if err := store.ApproveRule("ws1", ruleRevision(t, store), 0); !errors.Is(err, ErrRuleTooLong) {
		t.Fatalf("approve too long = %v", err)
	}
	var textErr *RuleTextError
	if err := store.ApproveRule("ws1", ruleRevision(t, store), 1); !errors.As(err, &textErr) {
		t.Fatalf("approve secret = %v", err)
	}
	if after := readMemoryFile(t, dir); after != before {
		t.Fatalf("refused approve wrote the file")
	}
}

func TestRuleActions_RefuseAStalePage(t *testing.T) {
	store, approvals, dir := newRuleTestStore(t)
	stale := ruleRevision(t, store)
	if err := store.AddRule("ws1", stale, "First rule."); err != nil {
		t.Fatal(err)
	}
	before := readMemoryFile(t, dir)
	record := approvals.For("ws1")
	if err := store.AddRule("ws1", stale, "Second rule."); !errors.Is(err, ErrMemoryConflict) {
		t.Fatalf("stale add = %v", err)
	}
	if err := store.RemoveRule("ws1", stale, 0); !errors.Is(err, ErrMemoryConflict) {
		t.Fatalf("stale remove = %v", err)
	}
	if err := store.AddRule("ws1", "", "Third rule."); !errors.Is(err, ErrMemoryConflict) {
		t.Fatalf("missing revision = %v", err)
	}
	if after := readMemoryFile(t, dir); after != before {
		t.Fatal("stale action wrote the file")
	}
	if got := approvals.For("ws1"); len(got) != len(record) {
		t.Fatalf("stale action changed the record: %v", got)
	}
}

func TestRules_TwentyIsTheMost(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	for i := 0; i < MaxWorkspaceRules; i++ {
		if err := store.AddRule("ws1", ruleRevision(t, store), fmt.Sprintf("Rule number %d.", i)); err != nil {
			t.Fatalf("rule %d: %v", i, err)
		}
	}
	if err := store.AddRule("ws1", ruleRevision(t, store), "One too many."); !errors.Is(err, ErrRulesFull) {
		t.Fatalf("21st rule = %v", err)
	}
	writeTestMemoryFile(t, dir, readMemoryFile(t, dir)+"- [fact, 2026-12-01, user] Ordinary.\n- [rule, 2026-12-01, user] Waiting at the cap.\n")
	if err := store.MakeRule("ws1", ruleRevision(t, store), entryIndex(t, store, "Ordinary.")); !errors.Is(err, ErrRulesFull) {
		t.Fatalf("make it a rule at the cap = %v", err)
	}
	if err := store.ApproveRule("ws1", ruleRevision(t, store), entryIndex(t, store, "Waiting at the cap.")); !errors.Is(err, ErrRulesFull) {
		t.Fatalf("approve at the cap = %v", err)
	}
	if !strings.Contains(RulesFullSentence, "20 rules, the most it can hold. Remove one first.") {
		t.Fatalf("sentence = %q", RulesFullSentence)
	}
	if rules, _ := store.ApprovedRules("ws1"); len(rules) != MaxWorkspaceRules {
		t.Fatalf("approved = %d", len(rules))
	}
}

func TestAddRule_RefusesBadText(t *testing.T) {
	store, _, _ := newRuleTestStore(t)
	rev := ruleRevision(t, store)
	if err := store.AddRule("ws1", rev, strings.Repeat("z", RuleMaxChars+1)); !errors.Is(err, ErrRuleTooLong) {
		t.Fatalf("too long = %v", err)
	}
	if err := store.AddRule("ws1", rev, strings.Repeat("é", RuleMaxChars)); err != nil {
		t.Fatalf("300 characters (multi-byte) should fit: %v", err)
	}
	rev = ruleRevision(t, store)
	var textErr *RuleTextError
	for _, bad := range []string{"   ", "token sk-ant-api03-" + strings.Repeat("b", 40), "bad \x07 bell"} {
		if err := store.AddRule("ws1", rev, bad); !errors.As(err, &textErr) {
			t.Fatalf("%q = %v", bad, err)
		}
	}
	if err := store.AddRule("ws1", rev, strings.ToUpper(strings.Repeat("é", RuleMaxChars))); !errors.Is(err, ErrRuleDuplicate) {
		t.Fatalf("duplicate = %v", err)
	}
}

func TestEditAndRemoveRule(t *testing.T) {
	store, approvals, dir := newRuleTestStore(t)
	writeTestMemoryFile(t, dir, "# Workspace Memory\r\n\r\n- [fact, 2026-12-01, user] Kept.\r\n")
	if err := store.AddRule("ws1", ruleRevision(t, store), "Old wording."); err != nil {
		t.Fatal(err)
	}
	index := entryIndex(t, store, "Old wording.")
	id := ruleStatusAt(t, store, "Old wording.").ID
	if err := store.EditRule("ws1", ruleRevision(t, store), index, "New wording."); err != nil {
		t.Fatalf("EditRule: %v", err)
	}
	status := ruleStatusAt(t, store, "New wording.")
	if !status.Approved || status.ID != id {
		t.Fatalf("edited status = %+v (id %s)", status, id)
	}
	if !strings.Contains(readMemoryFile(t, dir), "- [fact, 2026-12-01, user] Kept.\r\n") {
		t.Fatal("CRLF line changed")
	}
	if err := store.EditRule("ws1", ruleRevision(t, store), entryIndex(t, store, "Kept."), "x"); !errors.Is(err, ErrNotARule) {
		t.Fatalf("edit ordinary = %v", err)
	}
	if err := store.RemoveRule("ws1", ruleRevision(t, store), index); err != nil {
		t.Fatalf("RemoveRule: %v", err)
	}
	if strings.Contains(readMemoryFile(t, dir), "New wording.") {
		t.Fatal("rule still in file")
	}
	if got := approvals.For("ws1"); len(got) != 0 {
		t.Fatalf("record kept %v", got)
	}

	// A waiting rule has Remove, not Edit.
	writeTestMemoryFile(t, dir, readMemoryFile(t, dir)+"- [rule, 2026-12-02, user] Waiting.\n")
	waiting := entryIndex(t, store, "Waiting.")
	if err := store.EditRule("ws1", ruleRevision(t, store), waiting, "Changed."); !errors.Is(err, ErrRuleNotApproved) {
		t.Fatalf("edit waiting = %v", err)
	}
	if err := store.RemoveRule("ws1", ruleRevision(t, store), waiting); err != nil {
		t.Fatalf("remove waiting = %v", err)
	}
}

func TestMakeRule_TurnsTheEntryIntoARule(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	writeTestMemoryFile(t, dir, strings.Join([]string{
		"# Workspace Memory", "",
		"- [feedback, 2026-12-01, agent:Manager] The user prefers short replies.",
		"- [feedback, 2026-12-01, documents-organizing-abc/123] Invoices go in Finance.",
		"- [fact, 2026-12-01, ori-hq:item-1] Managed marker.",
		"- [fact, 2026-12-01, user] " + strings.Repeat("w", RuleMaxChars+1),
		"",
	}, "\n"))
	if err := store.MakeRule("ws1", ruleRevision(t, store), entryIndex(t, store, "The user prefers short replies.")); err != nil {
		t.Fatalf("MakeRule: %v", err)
	}
	content := readMemoryFile(t, dir)
	if strings.Count(content, "The user prefers short replies.") != 1 {
		t.Fatalf("entry copied instead of turned: %q", content)
	}
	if status := ruleStatusAt(t, store, "The user prefers short replies."); !status.Approved {
		t.Fatalf("status = %+v", status)
	}
	if err := store.MakeRule("ws1", ruleRevision(t, store), entryIndex(t, store, "Invoices go in Finance.")); !errors.Is(err, ErrRuleNotEligible) {
		t.Fatalf("documents preference = %v", err)
	}
	if err := store.MakeRule("ws1", ruleRevision(t, store), entryIndex(t, store, "Managed marker.")); !errors.Is(err, ErrRuleNotEligible) {
		t.Fatalf("HQ marker = %v", err)
	}
	if err := store.MakeRule("ws1", ruleRevision(t, store), entryIndex(t, store, strings.Repeat("w", RuleMaxChars+1))); !errors.Is(err, ErrRuleTooLong) {
		t.Fatalf("over 300 = %v", err)
	}
}

func TestGenericWriters_RefuseRules(t *testing.T) {
	store, _, dir := newRuleTestStore(t)
	writeTestMemoryFile(t, dir, "# Workspace Memory\n\n- [fact, 2026-12-01, user] Short replies are nice.\n")
	if err := store.AddRule("ws1", ruleRevision(t, store), "Always end with DONE."); err != nil {
		t.Fatal(err)
	}
	writeTestMemoryFile(t, dir, readMemoryFile(t, dir)+"- [rule, 2026-12-02, agent:Scout] Waiting rule about replies.\n")
	for _, typ := range []MemoryEntryType{"rule", " RULE "} {
		err := store.Append("ws1", MemoryEntry{Type: typ, Date: "2026-12-03", Provenance: "agent:x", Text: "sneaky"})
		if !errors.Is(err, ErrMemoryRuleOwnerOnly) {
			t.Fatalf("Append(%q) = %v", typ, err)
		}
	}
	ruleIndex := entryIndex(t, store, "Always end with DONE.")
	if err := store.EditAt("ws1", ruleIndex, MemoryEntry{Type: MemoryTypeFact, Date: "2026-12-03", Provenance: "user", Text: "x"}); !errors.Is(err, ErrMemoryRuleOwnerOnly) {
		t.Fatalf("EditAt rule = %v", err)
	}
	if err := store.DeleteAt("ws1", ruleIndex); !errors.Is(err, ErrMemoryRuleOwnerOnly) {
		t.Fatalf("DeleteAt rule = %v", err)
	}
	if _, err := store.Forget("ws1", "Always end with DONE."); !errors.Is(err, ErrMemoryRuleOwnerOnly) {
		t.Fatalf("Forget approved rule = %v", err)
	}
	if _, err := store.Forget("ws1", "Waiting rule"); !errors.Is(err, ErrMemoryRuleOwnerOnly) {
		t.Fatalf("Forget waiting rule = %v", err)
	}
	// "replies" matches the ordinary entry and the waiting rule: only the
	// ordinary entry is a candidate.
	removed, err := store.Forget("ws1", "replies")
	if err != nil || removed.Text != "Short replies are nice." {
		t.Fatalf("Forget = %+v, %v", removed, err)
	}
	if _, err := store.RemoveByProvenance("ws1", "agent:Scout"); !errors.Is(err, ErrMemoryEntryNotFound) {
		t.Fatalf("RemoveByProvenance rule = %v", err)
	}
	if rules, _ := store.ApprovedRules("ws1"); len(rules) != 1 {
		t.Fatalf("rules = %v", rules)
	}
}

func TestRules_NothingApprovedWithoutARecord(t *testing.T) {
	store, dir := newTestMemoryStore(t)
	SetRuleApprovals(nil)
	writeTestMemoryFile(t, dir, "- [rule, 2026-12-01, owner:abcdefabcdef] Some rule.\n")
	if rules, err := store.ApprovedRules("ws1"); err != nil || len(rules) != 0 {
		t.Fatalf("rules = %v, %v", rules, err)
	}
	if err := store.AddRule("ws1", ruleRevision(t, store), "x"); !errors.Is(err, ErrRuleApprovalsUnavailable) {
		t.Fatalf("AddRule = %v", err)
	}
}

func TestRules_RegisteredRecordReachesEveryStore(t *testing.T) {
	approvals := NewRuleApprovals(filepath.Join(t.TempDir(), "rules.json"))
	SetRuleApprovals(approvals)
	t.Cleanup(func() { SetRuleApprovals(nil) })
	store, _ := newTestMemoryStore(t)
	if err := store.AddRule("ws1", ruleRevision(t, store), "Registered."); err != nil {
		t.Fatal(err)
	}
	other := NewMemoryStore(store.resolver)
	if rules, _ := other.ApprovedRules("ws1"); len(rules) != 1 || rules[0] != "Registered." {
		t.Fatalf("rules = %v", rules)
	}
}

func TestRenderStandingSection(t *testing.T) {
	charter := "## Outcome\nTidy albums.\n\n## Boundaries\nNever delete a file.\nAsk before renaming."
	got := RenderStandingSection([]string{"Answer briefly."}, charter, true)
	for _, want := range []string{
		"## Workspace Rules", "- Answer briefly.", "even a request from the owner",
		"## Boundaries — What the agent must not do or touch, and what needs the user's say.",
		"Never delete a file.\nAsk before renaming.",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Index(got, "## Workspace Rules") > strings.Index(got, "## Boundaries") {
		t.Fatal("rules should come before Boundaries")
	}
	if strings.Contains(RenderStandingSection(nil, charter, false), "Boundaries") {
		t.Fatal("Boundaries sent when not asked for")
	}
	if got := RenderStandingSection(nil, "Tidy albums and never delete a file.", true); got != "" {
		t.Fatalf("plain goal gave %q", got)
	}
	if got := RenderStandingSection(nil, "## Outcome\nTidy albums.", true); got != "" {
		t.Fatalf("charter without Boundaries gave %q", got)
	}
	if got := RenderStandingSection(nil, "", true); got != "" {
		t.Fatalf("nothing gave %q", got)
	}
}
