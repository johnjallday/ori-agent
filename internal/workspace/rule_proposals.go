package workspace

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/ruledraft"
)

const (
	MaxRuleDrafts          = ruledraft.Max
	MaxPendingRules        = 10
	ProposalFromRun        = "Goal run"
	ProposalFromLook       = "Folder look"
	ProposalFromAssessment = "Software assessment"
	ProposalFromAgent      = "Conversation"
	// ProposalFromFolderSuggestions marks a rule offered after a move confirmed
	// with Suggest folders in Downloads; its source id is the move's id.
	ProposalFromFolderSuggestions = "Folder suggestions"
)

var (
	ErrProposalFull    = errors.New("the list of 10 suggested rules is full")
	ErrProposalGone    = errors.New("that suggestion no longer applies; reload before continuing")
	ErrProposalIgnored = errors.New("that rule already exists, is suggested, or was dismissed")
	proposalsMu        sync.Mutex // stores are created per caller, as for memoryMu
)

// RuleDraft is the only part a model supplies. Source, workspace, kind and ID
// are assigned by Ori. File is used only after checking the assessment brief.
type RuleDraft = ruledraft.Draft

type RuleProposal struct {
	RuleDraft
	ID       string        `json:"id"`
	Kind     string        `json:"kind"`
	Source   string        `json:"source"`
	SourceID string        `json:"source_id,omitempty"`
	Targets  []MemoryEntry `json:"targets,omitempty"` // exact entries as the review saw them
	Stale    bool          `json:"stale,omitempty"`   // response only
}

type ruleQueue struct {
	ReviewedAt    time.Time      `json:"reviewed_at,omitzero"`
	AutoStartedAt time.Time      `json:"auto_started_at,omitzero"`
	ReviewCount   int            `json:"review_count,omitempty"`
	Version       int            `json:"version"`
	Pending       []RuleProposal `json:"pending,omitempty"`
	Dismissed     []string       `json:"dismissed,omitempty"`
}

func (s *MemoryStore) proposalQueue(ws string) (ruleQueue, string, error) {
	q := ruleQueue{Version: 1}
	a := s.ruleApprovals()
	if a == nil || ws == "" {
		return q, "", ErrRuleApprovalsUnavailable
	}
	path := filepath.Join(filepath.Dir(a.path), "rule_proposals", hashRuleText(ws)+".json")
	data, err := os.ReadFile(path) // #nosec G304 G703 -- machine-local approvals directory and a hex hash, not a caller-provided path
	if os.IsNotExist(err) {
		return q, path, nil
	}
	if err != nil {
		return q, path, err
	}
	if err = json.Unmarshal(data, &q); err != nil {
		return q, path, err
	}
	if q.Version != 1 {
		return q, path, errors.New("unknown rule suggestion format")
	}
	return q, path, nil
}
func (q ruleQueue) save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	data, err := json.Marshal(q)
	if err != nil {
		return err
	}
	return atomicWriteFileMode(path, data, 0o600)
}
func (s *MemoryStore) RuleProposals(ws string) ([]RuleProposal, error) {
	proposalsMu.Lock()
	defer proposalsMu.Unlock()
	q, _, err := s.proposalQueue(ws)
	return q.Pending, err
}
func proposalKey(text string) string { return hashRuleText(strings.ToLower(text)) }
func (p RuleProposal) key() string {
	if p.Kind == "add" {
		return proposalKey(p.Text)
	} // retain PR 2 dismissal identity
	targets := make([]string, len(p.Targets))
	for i, target := range p.Targets {
		targets[i] = target.Render()
	}
	slices.Sort(targets)
	return proposalKey(strings.Join(append([]string{p.Kind, p.Text}, targets...), "\x00"))
}
func (q ruleQueue) ignores(p RuleProposal) bool {
	key := p.key()
	return slices.Contains(q.Dismissed, key) || slices.ContainsFunc(q.Pending, func(other RuleProposal) bool { return other.key() == key })
}
func (s *MemoryStore) ProposeRule(ws, source, sourceID string, d RuleDraft) (RuleProposal, error) {
	p := RuleProposal{Kind: "add", Source: source, SourceID: sourceID}
	var err error
	if p.Text, err = ValidateRuleText(d.Text); err != nil {
		return p, err
	}
	if p.Reason, err = ValidateRuleText(d.Reason); err != nil {
		return p, err
	}
	if source == ProposalFromAssessment {
		if p.File, err = ValidateRuleText(d.File); err != nil {
			return p, err
		}
	}
	proposalsMu.Lock()
	defer proposalsMu.Unlock()
	q, path, err := s.proposalQueue(ws)
	if err != nil {
		return p, err
	}
	if q.ignores(p) {
		return p, ErrProposalIgnored
	}
	if s.resolver == nil {
		return p, ErrRuleApprovalsUnavailable
	}
	view, err := s.RuleView(ws)
	if err != nil {
		return p, err
	}
	for i, status := range view.Statuses {
		if status.Rule && strings.EqualFold(view.Entries[i].Text, p.Text) {
			return p, ErrProposalIgnored
		}
	}
	if len(q.Pending) >= MaxPendingRules {
		return p, ErrProposalFull
	}
	p.ID = uuid.NewString()
	q.Pending = append(q.Pending, p)
	return p, q.save(path)
}

// QueueRuleDrafts drops unusable, duplicate and excess output without failing
// the enclosing assessment or look. Storage errors are not model refusals.
func (s *MemoryStore) QueueRuleDrafts(ws, source, sourceID string, drafts []RuleDraft) ([]RuleProposal, error) {
	var added []RuleProposal
	for _, d := range drafts {
		if len(added) == MaxRuleDrafts {
			break
		}
		p, err := s.ProposeRule(ws, source, sourceID, d)
		var invalid *RuleTextError
		switch {
		case err == nil:
			added = append(added, p)
		case errors.Is(err, ErrProposalFull):
			return added, nil
		case errors.Is(err, ErrProposalIgnored), errors.Is(err, ErrRuleTooLong), errors.As(err, &invalid):
		default:
			return added, err
		}
	}
	return added, nil
}
func (s *MemoryStore) DismissRuleProposal(ws, id string) error {
	proposalsMu.Lock()
	defer proposalsMu.Unlock()
	q, path, err := s.proposalQueue(ws)
	if err != nil {
		return err
	}
	for i, p := range q.Pending {
		if p.ID == id {
			q.Pending = slices.Delete(q.Pending, i, i+1)
			q.Dismissed = append(q.Dismissed, p.key())
			return q.save(path)
		}
	}
	return ErrProposalGone
}

// AcceptRuleProposals resolves immutable IDs against the current queue. Group
// actions bind every ID to the originating offer and commit all lines in one
// PR 1 approval mutation: a full workspace never accepts half a selection.
func (s *MemoryStore) AcceptRuleProposals(ws, revision, source, sourceID string, ids []string, edited *string) error {
	if len(ids) == 0 {
		return nil
	}
	if len(ids) > MaxPendingRules || (edited != nil && len(ids) != 1) {
		return ErrProposalGone
	}
	proposalsMu.Lock()
	defer proposalsMu.Unlock()
	q, path, err := s.proposalQueue(ws)
	if err != nil {
		return err
	}
	_, err = s.acceptLocked(ws, revision, source, sourceID, q, q, path, ids, edited)
	return err
}

// acceptLocked claims ids from q and commits them as one approval, putting the
// queue back to before on any failure. Callers hold proposalsMu. It returns
// the texts committed.
func (s *MemoryStore) acceptLocked(ws, revision, source, sourceID string, q, before ruleQueue, path string, ids []string, edited *string) ([]string, error) {
	q.Pending = slices.Clone(q.Pending)
	var texts []string
	var review *RuleProposal
	for _, id := range ids {
		i := slices.IndexFunc(q.Pending, func(p RuleProposal) bool {
			return p.ID == id && (source == "" || (p.Kind == "add" && p.Source == source && p.SourceID == sourceID))
		})
		if i < 0 {
			return nil, ErrProposalGone
		}
		if p := q.Pending[i]; p.Kind != "add" {
			if edited != nil || len(ids) != 1 || p.Source != ProposalFromReview {
				return nil, ErrProposalGone
			}
			review = &p
		}
		text := q.Pending[i].Text
		if edited != nil {
			text = *edited
		}
		texts = append(texts, text)
		q.Pending = slices.Delete(q.Pending, i, i+1)
	}
	// Claim the immutable IDs before committing the approval. A queue write
	// failure must never leave an edited suggestion available for replay.
	if err := q.save(path); err != nil {
		return nil, err
	}
	var err error
	if review != nil {
		err = s.applyReview(ws, revision, *review)
	} else {
		err = s.addRules(ws, revision, texts)
	}
	if err != nil {
		return nil, errors.Join(err, before.save(path))
	}
	return texts, nil
}

// ProposalFromReading marks sentences the owner saved from the review of how
// a Home's folders are organised.
const ProposalFromReading = "Folder review"

// readingSentenceReason is the reason a saved sentence's suggestion carries.
const readingSentenceReason = "Saved by the owner from the review of how this Base's folders are organised."

// ErrTooManySentences refuses more sentences than one accept takes.
var ErrTooManySentences = errors.New("at most 10 sentences can be saved as rules at once")

// RefusedSentence is a sentence that failed a rule check, with the reason in
// words for the owner.
type RefusedSentence struct {
	Text   string `json:"text"`
	Reason string `json:"reason"`
}

// RuleSentences is what one save of the owner's sentences did.
type RuleSentences struct {
	// Saved were added as approved rules, in order.
	Saved []string `json:"saved"`
	// Already are approved rules already, or rule lines waiting for approval on
	// this computer: none is added twice.
	Already []string          `json:"already,omitempty"`
	Refused []RefusedSentence `json:"refused,omitempty"`
	// Approved is how many approved rules the workspace has after the save.
	Approved int `json:"approved"`
}

// RuleRefusalSentence is a rule check's refusal in words for the owner.
func RuleRefusalSentence(err error) string {
	var invalid *RuleTextError
	switch {
	case errors.Is(err, ErrRuleTooLong):
		return "It is longer than 300 characters. Shorten it and save it again."
	case errors.As(err, &invalid):
		return invalid.Message
	}
	return "It cannot be a rule."
}

// AcceptRuleSentences saves sentences the owner pressed Save on as approved
// rules, through the suggested-rules queue: each is suggested under source and
// sourceID and they are accepted together, as a group action is, so none is
// ever left waiting in Memory's suggestions: on any failure the queue is put
// back as it was. A sentence that fails a rule check is refused and the others
// go on. One that is already a rule, or a rule line waiting for approval on
// this computer, is not added twice. The owner's press is their yes: a
// suggestion of the same words waiting in Memory is the one accepted, and an
// earlier dismissal of them no longer stands. Too many rules
// (ErrRulesFull), or a revision that is not the file's (ErrMemoryConflict),
// saves none.
func (s *MemoryStore) AcceptRuleSentences(ws, revision, source, sourceID string, sentences []string) (RuleSentences, error) {
	out := RuleSentences{Saved: []string{}}
	if len(sentences) > MaxPendingRules {
		return out, ErrTooManySentences
	}
	if s.resolver == nil || s.ruleApprovals() == nil {
		return out, ErrRuleApprovalsUnavailable
	}
	proposalsMu.Lock()
	defer proposalsMu.Unlock()
	q, path, err := s.proposalQueue(ws)
	if err != nil {
		return out, err
	}
	view, err := s.RuleView(ws)
	if err != nil {
		return out, err
	}
	out.Approved = view.Approved
	if strings.TrimSpace(revision) == "" || view.Revision != revision {
		return out, ErrMemoryConflict
	}
	inFile := func(text string) bool {
		for i, status := range view.Statuses {
			if status.Rule && strings.EqualFold(view.Entries[i].Text, text) {
				return true
			}
		}
		return false
	}
	before := q
	q.Pending, q.Dismissed = slices.Clone(q.Pending), slices.Clone(q.Dismissed)
	seen := map[string]bool{}
	var ids []string
	for _, raw := range sentences {
		clean, err := ValidateRuleText(raw)
		if err != nil {
			out.Refused = append(out.Refused, RefusedSentence{Text: raw, Reason: RuleRefusalSentence(err)})
			continue
		}
		if seen[strings.ToLower(clean)] {
			continue
		}
		seen[strings.ToLower(clean)] = true
		if inFile(clean) {
			out.Already = append(out.Already, clean)
			continue
		}
		p := RuleProposal{RuleDraft: RuleDraft{Text: clean, Reason: readingSentenceReason}, Kind: "add", Source: source, SourceID: sourceID}
		if i := slices.IndexFunc(q.Pending, func(o RuleProposal) bool { return o.Kind == "add" && o.key() == p.key() }); i >= 0 {
			ids = append(ids, q.Pending[i].ID)
			continue
		}
		q.Dismissed = slices.DeleteFunc(q.Dismissed, func(key string) bool { return key == p.key() })
		p.ID = uuid.NewString()
		q.Pending = append(q.Pending, p)
		ids = append(ids, p.ID)
	}
	if len(ids) == 0 {
		return out, nil
	}
	saved, err := s.acceptLocked(ws, revision, "", "", q, before, path, ids, nil)
	if err != nil {
		return out, err
	}
	out.Saved = saved
	out.Approved += len(saved)
	return out, nil
}
