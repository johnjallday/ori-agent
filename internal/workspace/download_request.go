package workspace

import (
	"context"
	"crypto/hmac"
	"encoding/json"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// A request about one file, from its card. It shares the Inbox chat's version
// checks, readers and tool-free model call, but not its conversation: there a
// grant to read lasts for six questions, here a permission is for one request
// about one file and is spent by its first use.

const (
	downloadAnswer       = "answer"
	downloadDraftEmail   = "draft"
	downloadRequestBytes = 4096

	// The request behind Draft an email on an answer. The person typed none.
	summaryDraftRequest = "Draft an email about this file from this summary."
)

type downloadRequestBody struct {
	Manager        *ManagerAssignment `json:"manager,omitempty"`
	currentManager func(string) bool
	Item           linkedMoveBodyItem `json:"item"`
	Task           string             `json:"task"`
	Request        string             `json:"request"`
	// Summary is what a draft uses in place of the file.
	Summary string `json:"summary,omitempty"`
	// Partial says that the summary was written from a partial read.
	Partial bool `json:"partial,omitempty"`
	// Without an id this asks for a review: nothing is read or sent.
	ID    string `json:"id,omitempty"`
	Token string `json:"token,omitempty"`
	Read  bool   `json:"read,omitempty"`
}

// downloadPermission is what one token stands for, besides the file's version,
// the agent and the model. A token is only ever issued for a choice the person
// is offered, so a client cannot turn reading on by itself.
type downloadPermission struct {
	ID, Task, Request, Summary string
	Partial                    bool
	Read                       bool
}

type downloadDraft struct {
	Subject string `json:"subject"`
	Message string `json:"message"`
}

// downloadDraftGrant is one draft from exactly the answer it came with.
type downloadDraftGrant struct {
	ID      string `json:"id"`
	Token   string `json:"token"`
	Request string `json:"request"`
}

type downloadRequestReply struct {
	ID         string           `json:"id,omitempty"`
	Allow      string           `json:"allow,omitempty"`   // read this file, for this request
	Without    string           `json:"without,omitempty"` // the same request without reading
	Expires    int64            `json:"expires"`
	Lead       string           `json:"lead"`
	Provider   string           `json:"provider"`
	Model      string           `json:"model"`
	AppDefault bool             `json:"app_default,omitempty"`
	CodexCLI   bool             `json:"codex_cli,omitempty"`
	Setup      *InboxModelSetup `json:"setup,omitempty"`
	File       inboxEvidence    `json:"file"`
	Unreadable string           `json:"unreadable,omitempty"` // known from type and size alone
	Partial    bool             `json:"partial,omitempty"`

	Answer     string              `json:"answer,omitempty"`
	DraftFrom  *downloadDraftGrant `json:"draft_from,omitempty"`
	EmailDraft *downloadDraft      `json:"draft,omitempty"`
}

var (
	errDownloadRequestChanged = refuse(http.StatusConflict, "The file, the agent or this review is no longer current. Nothing was sent.")
	errDownloadRequestUsed    = &moveRefusal{status: http.StatusConflict, code: "permission_used", message: "This permission was already used. Nothing was sent again."}
)

// usedPermissions refuses a second use. It keeps ids and times only, until the
// permission would have expired. A restart forgets both these and the key
// every permission is signed with.
type usedPermissions struct {
	mu   sync.Mutex
	used map[string]int64
}

func (p *usedPermissions) spend(id string, expires int64, now time.Time) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for old, until := range p.used {
		if until <= now.Unix() {
			delete(p.used, old)
		}
	}
	if _, spent := p.used[id]; spent {
		return false
	}
	if p.used == nil {
		p.used = map[string]int64{}
	}
	p.used[id] = expires
	return true
}

// DownloadRequest first reviews one request about one file, then carries it out
// once. The request, the file's text and the answer are never stored or logged.
func (h *HTTPHandler) DownloadRequest(w http.ResponseWriter, r *http.Request) {
	var req downloadRequestBody
	ref, err := h.suggestionRequest(w, r, &req)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	if req.Manager != nil {
		req.currentManager = func(root string) bool {
			m, ok := h.assignedManager(r, *req.Manager)
			return ok && m.Root == root && req.Manager.Idea == "summarize" && strings.EqualFold(filepath.Ext(req.Item.Path), ".pdf")
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	progress := inboxProgress{w: w, cancel: cancel, enabled: req.ID != "" && r.Header.Get("Accept") == "application/x-ndjson"}
	reply, err := h.downloadRequest(ctx, ref, req, progress.report)
	var files []inboxEvidence
	if reply != nil {
		files = []inboxEvidence{reply.File}
	}
	progress.respond(reply, files, err)
}

func validDownloadRequest(req downloadRequestBody) bool {
	if req.Task != downloadAnswer && req.Task != downloadDraftEmail ||
		strings.TrimSpace(req.Request) == "" || len(req.Request) > downloadRequestBytes || len(req.Summary) > InboxReplyBytes {
		return false
	}
	// A draft from a summary never reads the file again.
	if req.Summary != "" && (req.Task != downloadDraftEmail || req.Read) || req.Summary == "" && req.Partial {
		return false
	}
	return (req.ID == "") == (req.Token == "") && (req.ID != "" || !req.Read)
}

func (h *HTTPHandler) downloadRequest(ctx context.Context, ref DirectoryReference, req downloadRequestBody, progress func(string)) (*downloadRequestReply, error) {
	items := []linkedMoveBodyItem{req.Item}
	if parent, err := selectionParent(items); err != nil || parent != "" {
		return nil, refuse(http.StatusBadRequest, "Choose one loose file in Downloads.")
	}
	if !validDownloadRequest(req) {
		return nil, refuse(http.StatusBadRequest, "Use a shorter request about this file.")
	}
	rootID, versions, expires, err := h.inboxChatVersions(ref, items)
	if err != nil {
		return nil, errDownloadRequestChanged
	}
	// Model setup can change the recipient's settings. Protect it just
	// like reading a file, even when no model has been configured.
	if req.Manager != nil && (req.currentManager == nil || !req.currentManager(rootID)) {
		return nil, errDownloadRequestChanged
	}
	lead, model, err := h.inboxRecipient(ref.WorkspaceID)
	if req.Manager != nil && !req.currentManager(rootID) {
		return nil, errDownloadRequestChanged
	}
	if setup, ok := err.(*InboxModelSetup); ok && req.Manager != nil && setup.Lead != req.Manager.Name {
		return nil, errDownloadRequestChanged
	}
	if err != nil {
		if req.ID != "" {
			return nil, errDownloadRequestChanged
		}
		return nil, err
	}
	// Recheck the exact hire before reading, and again before delivery.
	if req.Manager != nil && lead != req.Manager.Name {
		return nil, errDownloadRequestChanged
	}
	sign := func(lead string, m InboxModel, p downloadPermission) string {
		return h.signLinked(ref, rootID, p.ID, "download-request", []any{lead, m.Provider, m.Model, m.Pin, m.AppDefault, m.CodexCLI, req.Item, p, req.Manager}, expires)
	}
	file := inboxEvidence{Name: req.Item.Path, Bytes: versions[0].Bytes, Modified: time.Unix(0, versions[0].Modified).UTC(), Status: "Not read"}
	reply := &downloadRequestReply{
		Expires: expires, Lead: lead, Provider: model.Provider, Model: model.Model,
		AppDefault: model.AppDefault, CodexCLI: model.CodexCLI, File: file,
	}
	permission := downloadPermission{ID: req.ID, Task: req.Task, Request: req.Request, Summary: req.Summary, Partial: req.Partial, Read: req.Read}

	if req.ID == "" {
		reply.Setup = model.Setup
		reply.Unreadable = downloadUnreadable(file)
		permission.ID = uuid.NewString()
		reply.ID = permission.ID
		// Issue only what the person is offered. Both share one id, so using
		// either spends the other.
		if req.Summary == "" && reply.Unreadable == "" {
			permission.Read = true
			reply.Allow = sign(lead, model, permission)
			permission.Read = false
		}
		if req.Task == downloadDraftEmail {
			reply.Without = sign(lead, model, permission)
		}
		return reply, nil
	}

	if !hmac.Equal([]byte(req.Token), []byte(sign(lead, model, permission))) {
		return nil, errDownloadRequestChanged
	}
	// Spent before the file is opened: a double press, a replay and the other
	// choice of the same review all end here.
	if !h.downloadPermissions.spend(req.ID, expires, time.Now()) {
		return nil, errDownloadRequestUsed
	}
	if req.Read {
		evidence := []inboxEvidence{file}
		readInboxDocuments(ctx, ref, rootID, versions, evidence, progress)
		file = evidence[0]
	} else if req.Partial {
		file.Status = "Not read again. The summary covers only part of this file"
	}
	payload, err := downloadPayload(req, file)
	readable := file.Text != ""
	file.Text = "" // the page gets a receipt, not an extraction endpoint
	reply.File = file
	reply.Partial = req.Partial || readable && !strings.HasPrefix(file.Status, "Read · extracted text")
	if err != nil {
		return reply, refuse(http.StatusBadRequest, "This request is too long.")
	}
	if ctx.Err() == context.DeadlineExceeded {
		return reply, refuse(http.StatusServiceUnavailable, "Reading this file took too long, so nothing was sent.")
	}
	if !req.Read || readable {
		progress("Waiting for " + lead + "…")
	}
	// Reading can take seconds. Check the link, the agent, the model, the expiry
	// and the file once more, right before anything leaves this Mac.
	currentLead, current, err := h.inboxRecipient(ref.WorkspaceID)
	if err != nil || !hmac.Equal([]byte(req.Token), []byte(sign(currentLead, current, permission))) {
		return nil, errDownloadRequestChanged
	}
	if _, _, _, err := h.inboxChatVersions(ref, items); err != nil || ctx.Err() != nil || (req.Manager != nil && !req.currentManager(rootID)) {
		return nil, errDownloadRequestChanged
	}
	if req.Read && !readable {
		return reply, refuse(http.StatusUnprocessableEntity, lead+" found no readable text, so nothing was sent. "+file.Status+".")
	}
	ask := current.Send
	if req.Task == downloadDraftEmail {
		ask = current.Draft
	}
	if ask == nil {
		return reply, refuse(http.StatusServiceUnavailable, lead+" is unavailable. Check the workspace lead or review the file yourself.")
	}
	answer, err := ask(ctx, string(payload))
	answer = strings.TrimSpace(answer)
	if err != nil || answer == "" || !utf8.ValidString(answer) || len(answer) > InboxReplyBytes {
		// Never expose a provider error: it can carry the request. A failure
		// does not mean the model received nothing.
		message := lead + " could not answer. It may have received this request. Ori won’t send it again by itself."
		if current.CodexCLI {
			message = "Codex couldn’t return a complete reply. It may have received this request. Check your sign-in and model before asking again."
		}
		return reply, refuse(http.StatusServiceUnavailable, message)
	}
	if req.Task == downloadDraftEmail {
		draft, ok := parseDownloadDraft(answer)
		if !ok {
			return reply, refuse(http.StatusServiceUnavailable, lead+" didn’t return a usable draft. Ask again or draft the email yourself.")
		}
		reply.EmailDraft = draft
		return reply, nil
	}
	reply.Answer = answer
	next := downloadPermission{ID: uuid.NewString(), Task: downloadDraftEmail, Request: summaryDraftRequest, Summary: answer, Partial: reply.Partial}
	reply.DraftFrom = &downloadDraftGrant{ID: next.ID, Token: sign(lead, model, next), Request: next.Request}
	return reply, nil
}

// downloadPayload is everything the model receives besides Ori's instructions.
func downloadPayload(req downloadRequestBody, file inboxEvidence) ([]byte, error) {
	if req.Task == downloadAnswer {
		return json.Marshal(struct {
			Question       string          `json:"question"`
			Files          []inboxEvidence `json:"files"`
			ReadingAllowed bool            `json:"reading_allowed"`
		}{req.Request, []inboxEvidence{file}, req.Read})
	}
	return json.Marshal(struct {
		Request string        `json:"request"`
		File    inboxEvidence `json:"file"`
		Summary string        `json:"summary,omitempty"`
	}{req.Request, file, req.Summary})
}

// downloadUnreadable says before anyone is asked what type and size already
// show. Only a read can find the rest, such as a protected or an empty PDF.
func downloadUnreadable(file inboxEvidence) string {
	switch {
	case !fileparser.SupportsReviewFile(file.Name):
		kind := strings.ToUpper(strings.TrimPrefix(filepath.Ext(file.Name), "."))
		if kind == "" {
			return "Ori can’t read this type of file."
		}
		return "Ori can’t read " + kind + " files."
	case file.Bytes > fileparser.InboxFileBytes:
		return "This file is over 16 MiB, more than Ori reads."
	case file.Bytes == 0:
		return "This file is empty."
	}
	return ""
}

// A model can leave a blank for a name it was told not to invent.
var draftNameBlank = regexp.MustCompile(`(?i)\n+\[[^\]\n]*\bname\b[^\]\n]*\]\s*$`)

// parseDownloadDraft accepts a subject and a message and nothing else. An
// address or a sender the model adds has nowhere to go.
func parseDownloadDraft(reply string) (*downloadDraft, bool) {
	from, to := strings.IndexByte(reply, '{'), strings.LastIndexByte(reply, '}')
	if from < 0 || to < from {
		return nil, false
	}
	var draft downloadDraft
	if json.Unmarshal([]byte(reply[from:to+1]), &draft) != nil {
		return nil, false
	}
	draft.Subject = strings.Join(strings.Fields(draft.Subject), " ")
	draft.Message = strings.TrimSpace(strings.ReplaceAll(draft.Message, "\r\n", "\n"))
	draft.Message = strings.TrimSpace(draftNameBlank.ReplaceAllString(draft.Message, ""))
	return &draft, draft.Subject != "" && draft.Message != ""
}
