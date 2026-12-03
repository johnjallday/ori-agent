package memoryhttp

import (
	"errors"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Rules group's actions (PRD workspace-rules FR17–FR22). Each is the
// owner's press, carries the revision of MEMORY.md the page loaded, and is
// refused without writing anything when the file changed since.

type ruleRequest struct {
	Text     string `json:"text"`
	Revision string `json:"revision"`
}

type revisionRequest struct {
	Revision string `json:"revision"`
}

// ruleAction names the action an error belongs to, so a length refusal can say
// what the owner should do next.
type ruleAction int

const (
	ruleActionWrite ruleAction = iota // add or edit
	ruleActionApprove
	ruleActionMake
)

// AddRule handles POST /api/workspaces/{workspaceID}/memory/rules.
func (h *Handler) AddRule(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	var req ruleRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.memory.AddRule(workspaceID, req.Revision, req.Text); err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// UpdateRule handles PUT /api/workspaces/{workspaceID}/memory/rules/{index}.
func (h *Handler) UpdateRule(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	var req ruleRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.memory.EditRule(workspaceID, req.Revision, index, req.Text); err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// RemoveRule handles DELETE /api/workspaces/{workspaceID}/memory/rules/{index}?revision=…
// for an approved or a waiting rule.
func (h *Handler) RemoveRule(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	revision := strings.TrimSpace(r.URL.Query().Get("revision"))
	if err := h.memory.RemoveRule(workspaceID, revision, index); err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// ApproveRule handles POST /api/workspaces/{workspaceID}/memory/rules/{index}/approve.
func (h *Handler) ApproveRule(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	var req revisionRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.memory.ApproveRule(workspaceID, req.Revision, index); err != nil {
		writeRuleError(w, err, ruleActionApprove)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// MakeRule handles POST /api/workspaces/{workspaceID}/memory/entries/{index}/make-rule:
// the ordinary entry becomes a rule in place.
func (h *Handler) MakeRule(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	var req revisionRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.memory.MakeRule(workspaceID, req.Revision, index); err != nil {
		writeRuleError(w, err, ruleActionMake)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// AcceptSuggestion and DismissSuggestion are owner actions, never tools.
func (h *Handler) AcceptSuggestion(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	var req struct {
		Text     *string `json:"text"`
		Revision string  `json:"revision"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.memory.AcceptRuleProposals(ws, req.Revision, "", "", []string{r.PathValue("proposalID")}, req.Text); err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	h.writeMemoryResponse(w, r, ws)
}
func (h *Handler) DismissSuggestion(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	if err := h.memory.DismissRuleProposal(ws, r.PathValue("proposalID")); err != nil {
		writeRuleError(w, err, ruleActionWrite)
		return
	}
	h.writeMemoryResponse(w, r, ws)
}

// isRuleAt reports whether the entry at index is a rule line.
func (h *Handler) isRuleAt(workspaceID string, index int) bool {
	doc, err := h.memory.Read(workspaceID)
	if err != nil {
		return false
	}
	entries := doc.Entries()
	return index >= 0 && index < len(entries) && workspace.IsRuleEntry(entries[index])
}

func writeRuleTypeRefused(w http.ResponseWriter) {
	_ = orihttp.RespondAPIError(w, http.StatusBadRequest, orihttp.NewAPIError("rule_type_refused",
		"Add a rule from the Rules group, or press Make it a rule on an entry."))
}

// writeRuleError says, in one sentence, why a rule action was refused.
func writeRuleError(w http.ResponseWriter, err error, action ruleAction) {
	conflict := func(code, message string) {
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError(code, message))
	}
	var textErr *workspace.RuleTextError
	switch {
	case errors.Is(err, workspace.ErrMemoryConflict):
		conflict("memory_changed", "Memory changed since this page loaded. Reload it, then try again.")
	case errors.Is(err, workspace.ErrProposalGone):
		conflict("proposal_gone", workspace.ErrProposalGone.Error())
	case errors.Is(err, workspace.ErrRulesFull):
		conflict("rules_full", workspace.RulesFullSentence)
	case errors.Is(err, workspace.ErrRuleTooLong):
		message := "A rule is one line of at most 300 characters."
		switch action {
		case ruleActionMake:
			message = "This entry is longer than 300 characters. Shorten it first, then make it a rule."
		case ruleActionApprove:
			message = "This rule is longer than 300 characters. Shorten it in MEMORY.md, or remove it and add a shorter rule."
		}
		_ = orihttp.RespondAPIError(w, http.StatusBadRequest, orihttp.NewAPIError("rule_too_long", message))
	case errors.As(err, &textErr):
		_ = orihttp.RespondAPIError(w, http.StatusBadRequest, orihttp.NewAPIError("rule_text_invalid", textErr.Message))
	case errors.Is(err, workspace.ErrRuleDuplicate):
		conflict("rule_duplicate", "This workspace already has that rule.")
	case errors.Is(err, workspace.ErrRuleNotEligible):
		conflict("rule_not_eligible", "Ori manages this entry, so it cannot be made a rule.")
	case errors.Is(err, workspace.ErrRuleNotApproved):
		conflict("rule_waiting", "This rule is waiting. Approve it or remove it.")
	case errors.Is(err, workspace.ErrRuleAlreadyApproved):
		conflict("rule_approved", "This rule is already approved.")
	case errors.Is(err, workspace.ErrNotARule):
		conflict("not_a_rule", "That entry is not a rule. Reload the page, then try again.")
	case errors.Is(err, workspace.ErrMemoryIndexOutOfRange):
		_ = orihttp.RespondNotFound(w, "That entry is gone. Reload the page, then try again.")
	case errors.Is(err, workspace.ErrRuleApprovalsUnavailable):
		_ = orihttp.RespondAPIError(w, http.StatusServiceUnavailable,
			orihttp.NewAPIError("unavailable", "Workspace rules are not available."))
	default:
		_ = orihttp.RespondInternalError(w, "Failed to save the rule: "+err.Error())
	}
}
