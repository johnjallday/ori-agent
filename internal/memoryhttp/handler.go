// Package memoryhttp serves the workspace memory API: read, add, edit, and
// delete the curated MEMORY.md entries surfaced in the workspace Memory tab.
// The file on disk is canonical; this handler is a thin CRUD layer over
// workspace.MemoryStore.
package memoryhttp

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// workspaceLookup resolves a workspace for existence checks. *workspace.FileStore
// satisfies it (and also satisfies workspace.WorkspaceFolderResolver).
type workspaceLookup interface {
	Get(id string) (*workspace.Workspace, error)
}

// Handler serves the workspace memory endpoints.
type Handler struct {
	lookup    workspaceLookup
	memory    *workspace.MemoryStore
	learnings *workspace.AssistantLearningStore
	global    GlobalMemory
	// contextFiles renders this memory into AGENTS.md / CLAUDE.md / GEMINI.md
	// for the user's own CLI sessions; nil disables the settings endpoint.
	contextFiles *workspace.MemoryContextWriter
	reviewModel  ReviewModel
	latestLook   func(string) time.Time
	// onEntryAdded runs after AddEntry saves an entry; see SetOnEntryAdded.
	onEntryAdded func(workspaceID string)
}

// SetContextFiles wires the context-file writer behind the Memory station's
// "Also write to the folder root" switch.
func (h *Handler) SetContextFiles(writer *workspace.MemoryContextWriter) {
	if h != nil {
		h.contextFiles = writer
	}
}

// SetOnEntryAdded registers what runs after an entry is saved in a workspace's
// Memory station: the Quests list's Write to workspace memory milestone. It runs
// only for a saved entry, never a refused or failed one.
func (h *Handler) SetOnEntryAdded(fn func(workspaceID string)) {
	if h != nil {
		h.onEntryAdded = fn
	}
}

type settingsRequest struct {
	RootFiles *bool `json:"root_files"`
}

// UpdateSettings handles PATCH /api/workspaces/{workspaceID}/memory/settings:
// the "Also write to the folder root" switch (PRD FR24, FR25). Turning it on
// writes Ori's managed block into the root AGENTS.md, CLAUDE.md and GEMINI.md
// at once; turning it off takes the block out and deletes a file left empty.
func (h *Handler) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	if h.contextFiles == nil || h.contextFiles.Settings == nil {
		_ = orihttp.RespondAPIError(w, http.StatusServiceUnavailable,
			orihttp.NewAPIError("unavailable", "Context files are not available."))
		return
	}
	var req settingsRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if req.RootFiles == nil {
		_ = orihttp.RespondBadRequest(w, "root_files is required")
		return
	}
	if err := h.contextFiles.Settings.SetRootFiles(workspaceID, *req.RootFiles); err != nil {
		_ = orihttp.RespondInternalError(w, "Failed to save the setting: "+err.Error())
		return
	}
	if *req.RootFiles {
		h.contextFiles.Render(workspaceID)
	} else {
		h.contextFiles.RemoveRootBlocks(workspaceID)
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// NewHandler builds the memory handler over a folder-backed store. Both
// arguments are typically the same *workspace.FileStore. Returns a handler
// whose endpoints 503 when the store is unavailable.
func NewHandler(lookup workspaceLookup, resolver workspace.FolderResolver) *Handler {
	h := &Handler{lookup: lookup}
	if resolver != nil {
		h.memory = workspace.NewMemoryStore(resolver)
		h.learnings = workspace.NewAssistantLearningStore(resolver)
	}
	return h
}

type entryDTO struct {
	Index      int    `json:"index"`
	Type       string `json:"type"`
	Date       string `json:"date"`
	Provenance string `json:"provenance"`
	Text       string `json:"text"`
	// Managed marks a reviewed global-memory line (ori-hq:). It changes only
	// through review on the Profile page, never through this API.
	Managed bool `json:"managed,omitempty"`
	// InPrompt reports whether the workspace prompt section includes this
	// entry, from workspace.MemoryPromptSelection (the renderer's own
	// selection). Always false for a Managed line: it is never in that section.
	// Always false for a rule too: an approved rule is "Always sent" in its own
	// section (Rule), a waiting one is sent nowhere.
	InPrompt bool `json:"in_prompt"`
	// Rule is "approved" or "waiting" for a rule line, absent otherwise.
	Rule string `json:"rule,omitempty"`
	// RuleReason and RuleNote say why a waiting rule waits: a code and the
	// sentence the Memory station shows.
	RuleReason string `json:"rule_reason,omitempty"`
	RuleNote   string `json:"rule_note,omitempty"`
	// CanMakeRule offers Make it a rule: an ordinary entry Ori does not manage.
	CanMakeRule bool `json:"can_make_rule,omitempty"`
}

// rulesDTO is the Rules group's count and bounds.
type rulesDTO struct {
	Review    workspace.RuleReviewStatus `json:"review"`
	Suggested []workspace.RuleProposal   `json:"suggested,omitempty"`
	Count     int                        `json:"count"`
	Max       int                        `json:"max"`
	MaxChars  int                        `json:"max_chars"`
	Waiting   int                        `json:"waiting"`
}

type managedLearningDTO struct {
	ID         string                                 `json:"id"`
	Version    int64                                  `json:"version"`
	Type       string                                 `json:"type"`
	Text       string                                 `json:"text"`
	Confidence string                                 `json:"confidence"`
	Evidence   []workspace.AssistantEvidenceReference `json:"evidence"`
}

type memoryResponse struct {
	// Revision is the hash of MEMORY.md as read; every rule action sends it
	// back and is refused when the file has changed since (FR22).
	Revision         string               `json:"revision"`
	Rules            rulesDTO             `json:"rules"`
	Entries          []entryDTO           `json:"entries"`
	ManagedLearnings []managedLearningDTO `json:"managed_learnings"`
	Unstructured     []string             `json:"unstructured"`
	RawSize          int                  `json:"raw_size"`
	CharBudget       int                  `json:"char_budget"`
	TokenBudget      int                  `json:"token_budget"`
	OverBudget       bool                 `json:"over_budget"`
	GlobalMemory     globalMemoryDTO      `json:"global_memory"`
	// ContextFiles says where this memory is rendered for the user's own CLIs
	// and whether the folder-root switch is on; absent when unavailable.
	ContextFiles *workspace.MemoryContextStatus `json:"context_files,omitempty"`
}

type writeRequest struct {
	Text string `json:"text"`
	Type string `json:"type"`
}

// GetMemory handles GET /api/workspaces/{workspaceID}/memory.
func (h *Handler) GetMemory(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// AddEntry handles POST /api/workspaces/{workspaceID}/memory/entries.
func (h *Handler) AddEntry(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	var req writeRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if workspace.IsRuleTypeInput(req.Type) {
		writeRuleTypeRefused(w)
		return
	}
	text, err := workspace.ValidateMemoryText(req.Text)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	entry := workspace.MemoryEntry{
		Type:       workspace.NormalizeMemoryEntryType(req.Type),
		Date:       time.Now().Format("2006-01-02"),
		Provenance: "user",
		Text:       text,
	}
	if err := h.memory.Append(workspaceID, entry); err != nil {
		_ = orihttp.RespondInternalError(w, "Failed to save memory entry: "+err.Error())
		return
	}
	if h.onEntryAdded != nil {
		h.onEntryAdded(workspaceID)
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// UpdateEntry handles PUT /api/workspaces/{workspaceID}/memory/entries/{index}.
func (h *Handler) UpdateEntry(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	var req writeRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if workspace.IsRuleTypeInput(req.Type) {
		writeRuleTypeRefused(w)
		return
	}
	text, err := workspace.ValidateMemoryText(req.Text)
	if err != nil {
		_ = orihttp.RespondBadRequest(w, err.Error())
		return
	}
	entry := workspace.MemoryEntry{
		Type:       workspace.NormalizeMemoryEntryType(req.Type),
		Date:       time.Now().Format("2006-01-02"),
		Provenance: "user",
		Text:       text,
	}
	if err := h.memory.EditAt(workspaceID, index, entry); err != nil {
		h.writeMutationError(w, err)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// DeleteEntry handles DELETE /api/workspaces/{workspaceID}/memory/entries/{index}.
func (h *Handler) DeleteEntry(w http.ResponseWriter, r *http.Request) {
	workspaceID, ok := h.resolveWorkspace(w, r)
	if !ok {
		return
	}
	index, ok := h.parseIndex(w, r)
	if !ok {
		return
	}
	if err := h.memory.DeleteAt(workspaceID, index); err != nil {
		h.writeMutationError(w, err)
		return
	}
	h.writeMemoryResponse(w, r, workspaceID)
}

// resolveWorkspace validates the store is wired and the workspace exists,
// returning the workspace ID. It writes the appropriate error response and
// returns ok=false otherwise.
func (h *Handler) resolveWorkspace(w http.ResponseWriter, r *http.Request) (string, bool) {
	if h == nil || h.memory == nil {
		_ = orihttp.RespondAPIError(w, http.StatusServiceUnavailable,
			orihttp.NewAPIError("unavailable", "Workspace memory storage is not available."))
		return "", false
	}
	workspaceID := strings.TrimSpace(r.PathValue("workspaceID"))
	if workspaceID == "" {
		_ = orihttp.RespondBadRequest(w, "workspace id is required")
		return "", false
	}
	if h.lookup != nil {
		if ws, err := h.lookup.Get(workspaceID); err != nil || ws == nil {
			_ = orihttp.RespondNotFound(w, "workspace not found")
			return "", false
		}
	}
	return workspaceID, true
}

func (h *Handler) parseIndex(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := strings.TrimSpace(r.PathValue("index"))
	index, err := strconv.Atoi(raw)
	if err != nil || index < 0 {
		_ = orihttp.RespondBadRequest(w, "entry index must be a non-negative integer")
		return 0, false
	}
	return index, true
}

func (h *Handler) writeMutationError(w http.ResponseWriter, err error) {
	if errors.Is(err, workspace.ErrMemoryIndexOutOfRange) {
		_ = orihttp.RespondNotFound(w, err.Error())
		return
	}
	if errors.Is(err, workspace.ErrMemoryManaged) {
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("memory_entry_managed",
			"This line is reviewed global memory. Edit or forget it on your Profile page."))
		return
	}
	if errors.Is(err, workspace.ErrMemoryRuleOwnerOnly) {
		_ = orihttp.RespondAPIError(w, http.StatusConflict, orihttp.NewAPIError("memory_entry_rule",
			"This line is a rule. Change or remove it in the Rules group."))
		return
	}
	_ = orihttp.RespondInternalError(w, "Failed to update memory: "+err.Error())
}

func (h *Handler) writeMemoryResponse(w http.ResponseWriter, r *http.Request, workspaceID string) {
	view, err := h.memory.RuleView(workspaceID)
	if err != nil {
		_ = orihttp.RespondInternalError(w, "Failed to read memory: "+err.Error())
		return
	}
	raw := view.Raw
	doc := workspace.ParseMemoryDocument(raw)
	entries := view.Entries
	inPrompt := workspace.MemoryPromptSelection(entries)
	dtos := make([]entryDTO, len(entries))
	rules := rulesDTO{Count: view.Approved, Max: workspace.MaxWorkspaceRules, MaxChars: workspace.RuleMaxChars}
	rules.Suggested, err = h.memory.RuleProposals(workspaceID)
	if err != nil && !errors.Is(err, workspace.ErrRuleApprovalsUnavailable) {
		orihttp.InternalError(w, "Could not load suggested rules.")
		return
	}
	for i, p := range rules.Suggested {
		rules.Suggested[i].Stale = p.NoLongerApplies(view)
	}
	rules.Review, err = h.memory.ReviewStatus(workspaceID)
	if err != nil && !errors.Is(err, workspace.ErrRuleApprovalsUnavailable) {
		orihttp.InternalError(w, "Could not read rules review status.")
		return
	}
	for i, e := range entries {
		dtos[i] = entryDTO{
			Index:       i,
			Type:        string(e.Type),
			Date:        e.Date,
			Provenance:  e.Provenance,
			Text:        e.Text,
			Managed:     workspace.IsHQManagedProvenance(e.Provenance),
			InPrompt:    inPrompt[i],
			CanMakeRule: workspace.CanMakeRule(e),
		}
		switch status := view.Statuses[i]; {
		case status.Approved:
			dtos[i].Rule = "approved"
		case status.Rule:
			dtos[i].Rule = "waiting"
			dtos[i].RuleReason = status.Reason
			dtos[i].RuleNote = workspace.RuleWaitingSentence(status)
			rules.Waiting++
		}
	}
	unstructured := doc.UnstructuredLines()
	if unstructured == nil {
		unstructured = []string{}
	}
	managed := make([]managedLearningDTO, 0)
	if h.learnings != nil && h.lookup != nil {
		if current, lookupErr := h.lookup.Get(workspaceID); lookupErr == nil && current != nil {
			stationID := current.ID
			if current.GetAssistantProgramState() == nil {
				if link := current.GetAssistantProjectLink(); link != nil {
					stationID = link.StationWorkspaceID
				} else {
					stationID = ""
				}
			}
			if stationID != "" {
				if document, learningErr := h.learnings.Read(stationID); learningErr == nil {
					for _, learning := range workspace.CurrentAssistantLearnings(document) {
						revision, ok := learning.Current()
						if !ok {
							continue
						}
						managed = append(managed, managedLearningDTO{
							ID: learning.ID, Version: learning.Version, Type: revision.Type, Text: revision.Text,
							Confidence: revision.Confidence, Evidence: revision.Evidence,
						})
					}
				}
			}
		}
	}
	// Rules do not count against the memory budget (FR10), so the meter
	// leaves their lines out.
	budgetBytes := workspace.MemoryBudgetBytes(raw)
	resp := memoryResponse{
		Revision:         view.Revision,
		Rules:            rules,
		Entries:          dtos,
		ManagedLearnings: managed,
		Unstructured:     unstructured,
		RawSize:          budgetBytes,
		CharBudget:       workspace.MemoryPromptTokenBudget * 4,
		TokenBudget:      workspace.MemoryPromptTokenBudget,
		OverBudget:       budgetBytes > workspace.MemoryPromptTokenBudget*4,
		GlobalMemory:     h.globalMemoryStatus(r.Context(), workspaceID),
	}
	if h.contextFiles != nil {
		status := h.contextFiles.Status(workspaceID)
		resp.ContextFiles = &status
	}
	if err := orihttp.RespondJSON(w, http.StatusOK, resp); err != nil {
		logger.Debug("Failed to write memory response", logger.Fields{"workspace_id": workspaceID, "error": err})
	}
}
