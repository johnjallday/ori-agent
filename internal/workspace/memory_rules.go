package workspace

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// Workspace rules (PRD workspace-rules FR3–FR9). A rule is a MEMORY.md entry of
// type "rule" that the owner approved: `- [rule, <date>, owner:<id>] <text>`.
// Approval is not the bytes in the file. Ori keeps, on this computer, a record
// of the exact text the owner approved for each rule id (RuleApprovals), so a
// rule line typed by hand, written by an agent, changed outside Ori, or brought
// in by a folder copied from another computer is a waiting rule: listed for the
// owner, never sent to an agent, never exported.

// MemoryTypeRule is the rule entry type. It is deliberately not one of
// MemoryEntryTypes: NormalizeMemoryEntryType still turns an input "rule" into
// "fact", and every generic writer refuses the raw type before that happens.
const MemoryTypeRule MemoryEntryType = "rule"

const (
	// RuleMaxChars bounds one rule, in characters.
	RuleMaxChars = 300
	// MaxWorkspaceRules is how many approved rules a workspace holds.
	MaxWorkspaceRules = 20
	// RuleProvenancePrefix starts every approved rule's provenance: the owner
	// set it, and the id after the colon names it in the approval record.
	RuleProvenancePrefix = "owner:"
)

// The reasons a rule line is waiting, as the Memory station shows them.
const (
	RuleWaitingAddedOutside   = "added_outside"
	RuleWaitingNotApproved    = "not_approved_here"
	RuleWaitingChangedOutside = "changed_outside"
	RuleWaitingDuplicate      = "duplicate"
	RuleWaitingInvalid        = "invalid"
	RuleWaitingOverLimit      = "over_limit"
)

var (
	// ErrMemoryRuleOwnerOnly refuses a generic memory write or forget that
	// would add, change or remove a rule: rules belong to the owner.
	ErrMemoryRuleOwnerOnly = errors.New("rules belong to the workspace owner: only they can add, change or remove one, in the Memory station")
	// ErrRulesFull refuses a twenty-first approved rule; RulesFullSentence is
	// what the owner is told.
	ErrRulesFull = fmt.Errorf("the workspace already has %d rules", MaxWorkspaceRules)
	// ErrRuleTooLong refuses a rule over RuleMaxChars characters.
	ErrRuleTooLong = fmt.Errorf("a rule is one line of at most %d characters", RuleMaxChars)
	// ErrRuleDuplicate refuses a rule whose text is already an approved rule.
	ErrRuleDuplicate = errors.New("this workspace already has that rule")
	// ErrNotARule refuses a rule action on a line that is not a rule.
	ErrNotARule = errors.New("that entry is not a rule")
	// ErrRuleNotApproved refuses Edit on a waiting rule (it has Approve and Remove).
	ErrRuleNotApproved = errors.New("that rule is waiting for approval")
	// ErrRuleAlreadyApproved refuses Approve on an approved rule.
	ErrRuleAlreadyApproved = errors.New("that rule is already approved")
	// ErrRuleNotEligible refuses Make it a rule on an entry Ori manages.
	ErrRuleNotEligible = errors.New("this entry is managed by Ori and cannot be made a rule")
	// ErrRuleApprovalsUnavailable means no approval record is registered.
	ErrRuleApprovalsUnavailable = errors.New("workspace rules are not available")
)

// RulesFullSentence is the refusal of a twenty-first rule (FR5).
var RulesFullSentence = fmt.Sprintf("This workspace has %d rules, the most it can hold. Remove one first.", MaxWorkspaceRules)

// RuleWaitingTooLongSentence explains a rule line over the bound, waiting or
// refused at Approve: it has only Approve and Remove (FR20).
var RuleWaitingTooLongSentence = fmt.Sprintf("It is longer than %d characters, so agents do not follow it. Shorten it in MEMORY.md, or remove it and add a shorter rule.", RuleMaxChars)

var ruleIDPattern = regexp.MustCompile(`^[0-9a-f]{12}$`)

// ruleID returns the id an entry's provenance names, or "".
func ruleID(provenance string) string {
	provenance = strings.TrimSpace(provenance)
	if !strings.HasPrefix(provenance, RuleProvenancePrefix) {
		return ""
	}
	id := strings.TrimPrefix(provenance, RuleProvenancePrefix)
	if !ruleIDPattern.MatchString(id) {
		return ""
	}
	return id
}

// IsRuleEntry reports whether an entry is a rule line, approved or waiting.
// A managed HQ marker is never one, whatever its type says.
func IsRuleEntry(entry MemoryEntry) bool {
	return entry.Type == MemoryTypeRule && !IsHQManagedProvenance(entry.Provenance)
}

// isRuleTypeInput reports whether a caller asked for the rule type, before
// NormalizeMemoryEntryType would turn it into a fact.
func isRuleTypeInput(raw string) bool {
	return strings.EqualFold(strings.TrimSpace(raw), string(MemoryTypeRule))
}

// IsRuleTypeInput is isRuleTypeInput for callers outside this package (the
// memory tools and the memory API), which refuse the type before normalizing.
func IsRuleTypeInput(raw string) bool { return isRuleTypeInput(raw) }

// CanMakeRule reports whether Make it a rule is offered for an entry: an
// ordinary entry, not a rule, not an HQ marker, not the Documents organizing
// preference. Length is checked when the owner presses it.
func CanMakeRule(entry MemoryEntry) bool {
	if entry.Type == MemoryTypeRule || IsHQManagedProvenance(entry.Provenance) {
		return false
	}
	return !strings.HasPrefix(strings.TrimSpace(entry.Provenance), DocumentsConventionPrefix)
}

// hasUnsafeMemoryRune reports a control or bidirectional override character:
// the same set ValidateMemoryText refuses (U+202A–U+202E, U+2066–U+2069).
func hasUnsafeMemoryRune(text string) bool {
	for _, char := range text {
		if unicode.IsControl(char) || (char >= 0x202a && char <= 0x202e) || (char >= 0x2066 && char <= 0x2069) {
			return true
		}
	}
	return false
}

// RuleTextError is a rule's text failing a check the owner can fix: empty,
// control characters, or text that looks like a secret. Its message is a
// sentence for the owner.
type RuleTextError struct{ Message string }

func (e *RuleTextError) Error() string { return e.Message }

// ValidateRuleText applies the checks that refuse memory text (empty, control
// characters, secret-like text) plus the rule bound: one line of at most
// RuleMaxChars characters (FR4). It returns the cleaned single line.
func ValidateRuleText(raw string) (string, error) {
	text := strings.Join(strings.Fields(raw), " ")
	switch {
	case text == "":
		return "", &RuleTextError{Message: "A rule must not be empty."}
	case utf8.RuneCountInString(text) > RuleMaxChars:
		return "", ErrRuleTooLong
	case hasUnsafeMemoryRune(text):
		return "", &RuleTextError{Message: "A rule must not contain control or bidirectional override characters."}
	case sensitive.ContainsSecretLikeText(text):
		return "", &RuleTextError{Message: "This text looks like a credential or secret. Rules are plain text on disk and sent to agents, so secrets are refused; keep it in the Vault instead."}
	}
	return text, nil
}

func hashRuleText(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// --- the approval record --------------------------------------------------------

// RuleApprovals is the record of what the owner approved, per workspace: each
// rule id with the hash of the exact text approved. It lives in Ori's data dir,
// so approval does not travel with a copied workspace folder.
type RuleApprovals struct {
	path string
	mu   sync.Mutex
}

type ruleApprovalsDoc struct {
	Version    int                          `json:"version"`
	Workspaces map[string]map[string]string `json:"workspaces"`
}

// NewRuleApprovals keeps the record in the file at path.
func NewRuleApprovals(path string) *RuleApprovals {
	return &RuleApprovals{path: path}
}

func (a *RuleApprovals) load() ruleApprovalsDoc {
	doc := ruleApprovalsDoc{Version: 1, Workspaces: map[string]map[string]string{}}
	data, err := os.ReadFile(a.path) // #nosec G304 -- a fixed file in Ori's own data dir
	if err != nil {
		return doc
	}
	if err := json.Unmarshal(data, &doc); err != nil || doc.Workspaces == nil {
		return ruleApprovalsDoc{Version: 1, Workspaces: map[string]map[string]string{}}
	}
	return doc
}

// For returns a copy of the workspace's approvals: rule id -> text hash.
func (a *RuleApprovals) For(workspaceID string) map[string]string {
	out := map[string]string{}
	if a == nil || strings.TrimSpace(workspaceID) == "" {
		return out
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for id, hash := range a.load().Workspaces[workspaceID] {
		out[id] = hash
	}
	return out
}

// set replaces the workspace's approvals.
func (a *RuleApprovals) set(workspaceID string, approved map[string]string) error {
	if a == nil {
		return ErrRuleApprovalsUnavailable
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.load()
	if len(approved) == 0 {
		delete(doc.Workspaces, workspaceID)
	} else {
		copied := make(map[string]string, len(approved))
		for id, hash := range approved {
			copied[id] = hash
		}
		doc.Workspaces[workspaceID] = copied
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(a.path), 0o750); err != nil {
		return err
	}
	return atomicWriteFileMode(a.path, append(data, '\n'), 0o600)
}

var defaultRuleApprovals atomic.Pointer[RuleApprovals]

// SetRuleApprovals registers the process's approval record. Every MemoryStore
// built afterwards reads it, so chat, tickets, CLI runs, the personal
// assistant's view and the export agree on which rules are approved. A nil
// record means nothing is approved.
func SetRuleApprovals(approvals *RuleApprovals) {
	defaultRuleApprovals.Store(approvals)
}

// WithRuleApprovals pins this store to a record instead of the registered one.
func (s *MemoryStore) WithRuleApprovals(approvals *RuleApprovals) *MemoryStore {
	if s != nil {
		s.approvals = approvals
	}
	return s
}

func (s *MemoryStore) ruleApprovals() *RuleApprovals {
	if s != nil && s.approvals != nil {
		return s.approvals
	}
	return defaultRuleApprovals.Load()
}

// --- reading --------------------------------------------------------------------

// MemoryRuleStatus says what a memory entry is with respect to rules. Rule is
// false for an ordinary or managed entry.
type MemoryRuleStatus struct {
	Rule     bool
	Approved bool
	ID       string
	// Reason is one of the RuleWaiting* codes for a waiting rule.
	Reason string
	// Detail is the validation message for RuleWaitingInvalid.
	Detail string
}

// classifyRules decides, for every entry (file order), whether it is an
// approved rule, a waiting rule, or not a rule. approved maps rule id to the
// hash of the approved text.
func classifyRules(entries []MemoryEntry, approved map[string]string) []MemoryRuleStatus {
	out := make([]MemoryRuleStatus, len(entries))
	claimed := map[string]bool{}
	count := 0
	for i, entry := range entries {
		if !IsRuleEntry(entry) {
			continue
		}
		status := MemoryRuleStatus{Rule: true}
		id := ruleID(entry.Provenance)
		status.ID = id
		hash, known := approved[id]
		// A text that cannot be a rule is said first: approving it would be
		// refused until the owner shortens or fixes it.
		_, invalid := ValidateRuleText(entry.Text)
		switch {
		case invalid != nil:
			status.Reason, status.Detail = RuleWaitingInvalid, invalid.Error()
		case id == "":
			status.Reason = RuleWaitingAddedOutside
		case !known:
			status.Reason = RuleWaitingNotApproved
		case hash != hashRuleText(entry.Text):
			status.Reason = RuleWaitingChangedOutside
		case claimed[id]:
			status.Reason = RuleWaitingDuplicate
		case count >= MaxWorkspaceRules:
			status.Reason = RuleWaitingOverLimit
		default:
			status.Approved = true
			claimed[id] = true
			count++
		}
		out[i] = status
	}
	return out
}

// RuleWaitingSentence is what the Memory station says about a waiting rule.
func RuleWaitingSentence(status MemoryRuleStatus) string {
	switch status.Reason {
	case RuleWaitingAddedOutside:
		return "Added to MEMORY.md outside Ori. Agents do not follow it until you approve it."
	case RuleWaitingNotApproved:
		return "Not approved on this computer, for example in a folder copied from another one. Agents do not follow it until you approve it."
	case RuleWaitingChangedOutside:
		return "Its text was changed outside Ori after you approved it. Agents do not follow it until you approve it again."
	case RuleWaitingDuplicate:
		return "It repeats a rule this workspace already has."
	case RuleWaitingInvalid:
		if status.Detail == ErrRuleTooLong.Error() {
			return RuleWaitingTooLongSentence
		}
		return "Agents do not follow it. " + status.Detail
	case RuleWaitingOverLimit:
		return fmt.Sprintf("This workspace already has %d rules, the most it can hold.", MaxWorkspaceRules)
	default:
		return ""
	}
}

// MemoryRuleView is a workspace's memory with each entry's rule status, read
// once so the page's revision, entries and statuses agree.
type MemoryRuleView struct {
	Raw      string
	Revision string
	Entries  []MemoryEntry
	Statuses []MemoryRuleStatus
	Approved int
}

// RuleView reads MEMORY.md and classifies its rule lines.
func (s *MemoryStore) RuleView(workspaceID string) (MemoryRuleView, error) {
	raw, err := s.ReadRaw(workspaceID)
	if err != nil {
		return MemoryRuleView{}, err
	}
	entries := ParseMemoryDocument(raw).Entries()
	statuses := classifyRules(entries, s.ruleApprovals().For(workspaceID))
	view := MemoryRuleView{Raw: raw, Revision: hashMemoryBytes([]byte(raw)), Entries: entries, Statuses: statuses}
	for _, status := range statuses {
		if status.Approved {
			view.Approved++
		}
	}
	return view, nil
}

// MemoryRevision is the revision the memory API returns and the rule actions
// expect back: the hash of the file's exact bytes.
func MemoryRevision(raw string) string { return hashMemoryBytes([]byte(raw)) }

// MemoryBudgetBytes is the file size the memory budget meter compares with
// the budget: rule lines do not count against it (FR10).
func MemoryBudgetBytes(raw string) int {
	size := len(raw)
	for _, line := range splitPhysicalMemoryLines([]byte(raw)) {
		if line.entry != nil && line.entry.Type == MemoryTypeRule {
			size -= line.end - line.start
		}
	}
	return size
}

// ApprovedTexts returns the text of every approved rule in the view, in file
// order. A waiting rule is never returned, in any form.
func (v MemoryRuleView) ApprovedTexts() []string {
	var rules []string
	for i, status := range v.Statuses {
		if status.Approved {
			rules = append(rules, v.Entries[i].Text)
		}
	}
	return rules
}

// ApprovedRules returns the text of every approved rule, in file order.
func (s *MemoryStore) ApprovedRules(workspaceID string) ([]string, error) {
	if strings.TrimSpace(workspaceID) == "" {
		return nil, nil
	}
	view, err := s.RuleView(workspaceID)
	if err != nil {
		return nil, err
	}
	return view.ApprovedTexts(), nil
}

// --- the owner's rule actions ---------------------------------------------------

// ruleEdit is the state a rule action works on: the file's bytes, its entry
// lines with their statuses, and the approval record it may change.
type ruleEdit struct {
	raw      []byte
	entries  []physicalMemoryLine // entry lines only, file order
	statuses []MemoryRuleStatus
	approved map[string]string
	today    string
}

func (e *ruleEdit) entry(index int) (physicalMemoryLine, MemoryRuleStatus, error) {
	if index < 0 || index >= len(e.entries) {
		return physicalMemoryLine{}, MemoryRuleStatus{}, fmt.Errorf("%w: index %d, have %d entries", ErrMemoryIndexOutOfRange, index, len(e.entries))
	}
	return e.entries[index], e.statuses[index], nil
}

func (e *ruleEdit) approvedCount() int {
	n := 0
	for _, status := range e.statuses {
		if status.Approved {
			n++
		}
	}
	return n
}

// duplicate reports whether text is already an approved rule other than the
// entry at skip.
func (e *ruleEdit) duplicate(text string, skip int) bool {
	for i, status := range e.statuses {
		if i != skip && status.Approved && strings.EqualFold(e.entries[i].entry.Text, text) {
			return true
		}
	}
	return false
}

// idInFile reports whether any rule line other than skip carries id.
func (e *ruleEdit) idInFile(id string, skip int) bool {
	for i, line := range e.entries {
		if i != skip && IsRuleEntry(*line.entry) && ruleID(line.entry.Provenance) == id {
			return true
		}
	}
	return false
}

func (e *ruleEdit) newID() (string, error) {
	for range 8 {
		buf := make([]byte, 6)
		if _, err := rand.Read(buf); err != nil {
			return "", err
		}
		id := hex.EncodeToString(buf)
		if _, taken := e.approved[id]; !taken && !e.idInFile(id, -1) {
			return id, nil
		}
	}
	return "", errors.New("could not pick a rule id")
}

func (e *ruleEdit) ruleEntry(id, text string) MemoryEntry {
	return MemoryEntry{Type: MemoryTypeRule, Date: e.today, Provenance: RuleProvenancePrefix + id, Text: text}
}

// replace swaps one entry line for replacement, keeping its line ending.
func (e *ruleEdit) replace(line physicalMemoryLine, replacement MemoryEntry) []byte {
	rendered := replacement.Render()
	result := make([]byte, 0, len(e.raw)+len(rendered))
	result = append(result, e.raw[:line.start]...)
	result = append(result, rendered...)
	result = append(result, e.raw[line.start+len(line.body):line.end]...)
	return append(result, e.raw[line.end:]...)
}

// mutateRules runs one owner rule action. It is refused unless revision is the
// hash of the file as it is now (the page is not older than the file), and it
// changes the file and the approval record together under the memory lock.
func (s *MemoryStore) mutateRules(workspaceID, revision string, action func(*ruleEdit) ([]byte, error)) error {
	approvals := s.ruleApprovals()
	if approvals == nil {
		return ErrRuleApprovalsUnavailable
	}
	if strings.TrimSpace(revision) == "" {
		return ErrMemoryConflict
	}
	defer notifyMemoryWritten(workspaceID) // after the unlock below
	memoryMu.Lock()
	defer memoryMu.Unlock()
	raw, path, err := s.readExact(workspaceID)
	if err != nil {
		return err
	}
	if hashMemoryBytes(raw) != revision {
		return ErrMemoryConflict
	}
	edit := &ruleEdit{raw: raw, approved: approvals.For(workspaceID), today: time.Now().Format("2006-01-02")}
	for _, line := range splitPhysicalMemoryLines(raw) {
		if line.entry != nil {
			edit.entries = append(edit.entries, line)
		}
	}
	entries := make([]MemoryEntry, len(edit.entries))
	for i, line := range edit.entries {
		entries[i] = *line.entry
	}
	edit.statuses = classifyRules(entries, edit.approved)
	before := approvals.For(workspaceID)

	result, err := action(edit)
	if err != nil {
		return err
	}
	// Keep only ids a rule line in the new file still carries.
	present := map[string]bool{}
	for _, line := range splitPhysicalMemoryLines(result) {
		if line.entry != nil && IsRuleEntry(*line.entry) {
			if id := ruleID(line.entry.Provenance); id != "" {
				present[id] = true
			}
		}
	}
	for id := range edit.approved {
		if !present[id] {
			delete(edit.approved, id)
		}
	}
	if err := approvals.set(workspaceID, edit.approved); err != nil {
		return fmt.Errorf("save rule approval: %w", err)
	}
	if err := s.writeExact(path, result, revision); err != nil {
		_ = approvals.set(workspaceID, before)
		return err
	}
	return nil
}

// AddRule appends an approved rule.
func (s *MemoryStore) AddRule(workspaceID, revision, text string) error {
	return s.addRules(workspaceID, revision, []string{text})
}

func (s *MemoryStore) addRules(workspaceID, revision string, texts []string) error {
	return s.mutateRules(workspaceID, revision, func(e *ruleEdit) ([]byte, error) {
		if e.approvedCount()+len(texts) > MaxWorkspaceRules {
			return nil, ErrRulesFull
		}
		seen := map[string]bool{}
		result := e.raw
		for _, text := range texts {
			clean, err := ValidateRuleText(text)
			if err != nil {
				return nil, err
			}
			key := strings.ToLower(clean)
			if e.duplicate(clean, -1) || seen[key] {
				return nil, ErrRuleDuplicate
			}
			seen[key] = true
			id, err := e.newID()
			if err != nil {
				return nil, err
			}
			e.approved[id] = hashRuleText(clean)
			result = appendMemoryBytes(result, e.ruleEntry(id, clean))
		}
		return result, nil
	})
}

// EditRule changes an approved rule's text. Keep its id unless a waiting
// sibling copied it: changing approval must never activate that sibling.
func (s *MemoryStore) EditRule(workspaceID, revision string, index int, text string) error {
	clean, err := ValidateRuleText(text)
	if err != nil {
		return err
	}
	return s.mutateRules(workspaceID, revision, func(e *ruleEdit) ([]byte, error) {
		return e.editRule(index, clean)
	})
}

func (e *ruleEdit) editRule(index int, clean string) ([]byte, error) {
	line, status, err := e.entry(index)
	if err != nil {
		return nil, err
	}
	switch {
	case !status.Rule:
		return nil, ErrNotARule
	case !status.Approved:
		return nil, ErrRuleNotApproved
	case e.duplicate(clean, index):
		return nil, ErrRuleDuplicate
	}
	id := status.ID
	if e.idInFile(id, index) {
		id, err = e.newID()
		if err != nil {
			return nil, err
		}
		delete(e.approved, status.ID)
	}
	e.approved[id] = hashRuleText(clean)
	return e.replace(line, e.ruleEntry(id, clean)), nil
}

// RemoveRule deletes a rule line, approved or waiting, and its approval.
func (s *MemoryStore) RemoveRule(workspaceID, revision string, index int) error {
	return s.mutateRules(workspaceID, revision, func(e *ruleEdit) ([]byte, error) {
		return e.removeRule(index)
	})
}

func (e *ruleEdit) removeRule(index int) ([]byte, error) {
	line, status, err := e.entry(index)
	if err != nil {
		return nil, err
	}
	if !status.Rule {
		return nil, ErrNotARule
	}
	if status.Approved {
		delete(e.approved, status.ID)
	}
	return removeMemoryLine(e.raw, line), nil
}

// ApproveRule approves a waiting rule as it reads now.
func (s *MemoryStore) ApproveRule(workspaceID, revision string, index int) error {
	return s.mutateRules(workspaceID, revision, func(e *ruleEdit) ([]byte, error) {
		line, status, err := e.entry(index)
		if err != nil {
			return nil, err
		}
		switch {
		case !status.Rule:
			return nil, ErrNotARule
		case status.Approved:
			return nil, ErrRuleAlreadyApproved
		}
		clean, err := ValidateRuleText(line.entry.Text)
		if err != nil {
			return nil, err
		}
		if e.approvedCount() >= MaxWorkspaceRules {
			return nil, ErrRulesFull
		}
		if e.duplicate(clean, index) {
			return nil, ErrRuleDuplicate
		}
		id := status.ID
		if id == "" || e.idInFile(id, index) {
			if id, err = e.newID(); err != nil {
				return nil, err
			}
		}
		e.approved[id] = hashRuleText(clean)
		return e.replace(line, e.ruleEntry(id, clean)), nil
	})
}

// MakeRule turns an ordinary entry into an approved rule in place: the entry
// is not copied.
func (s *MemoryStore) MakeRule(workspaceID, revision string, index int) error {
	return s.mutateRules(workspaceID, revision, func(e *ruleEdit) ([]byte, error) {
		line, _, err := e.entry(index)
		if err != nil {
			return nil, err
		}
		if !CanMakeRule(*line.entry) {
			return nil, ErrRuleNotEligible
		}
		clean, err := ValidateRuleText(line.entry.Text)
		if err != nil {
			return nil, err
		}
		if e.approvedCount() >= MaxWorkspaceRules {
			return nil, ErrRulesFull
		}
		if e.duplicate(clean, -1) {
			return nil, ErrRuleDuplicate
		}
		id, err := e.newID()
		if err != nil {
			return nil, err
		}
		e.approved[id] = hashRuleText(clean)
		return e.replace(line, e.ruleEntry(id, clean)), nil
	})
}
