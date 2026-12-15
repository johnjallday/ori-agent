package workspace

import (
	"context"
	"crypto/hmac"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/fileparser"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/types"
)

// InboxModel is deliberately not an agent session. Send receives only a bounded
// JSON question with evidence, never a workspace, folder handle or tool set.
type InboxModel struct {
	Provider, Model, Pin string
	AppDefault           bool
	CodexCLI             bool
	Setup                *InboxModelSetup
	Send                 func(context.Context, string) (string, error)
}

// InboxModelSetup is for display only. A nonempty Reason blocks chat.
// The portrait and picker never enter the model request or the transcript.
type InboxModelSetup struct {
	Reason                string                 `json:"-"`
	Lead                  string                 `json:"lead"`
	WorkspaceCopy         bool                   `json:"workspace_copy"`
	Providers             []string               `json:"providers,omitempty"`
	ProviderID            string                 `json:"provider_id,omitempty"`
	Appearance            *types.AgentAppearance `json:"appearance,omitempty"`
	AppearanceWorkspaceID string                 `json:"appearance_workspace_id,omitempty"`
}

func (s *InboxModelSetup) Error() string { return s.Reason }

func (h *HTTPHandler) SetInboxModel(resolve func(workspaceID, lead string) InboxModel) {
	h.inboxModel = resolve
}

const (
	// InboxReplyBytes limits the accepted reply, not tokens generated remotely.
	InboxReplyBytes = 12 << 10
	inboxChatFiles  = 8
	inboxChatTurns  = 6
)

type inboxExchange struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
	Read     bool   `json:"read"`
}

type inboxChatRequest struct {
	Items        []linkedMoveBodyItem `json:"items"`
	Conversation string               `json:"conversation,omitempty"`
	Token        string               `json:"token,omitempty"`
	History      []inboxExchange      `json:"history,omitempty"`
	Question     string               `json:"question,omitempty"`
	// An old tab that disclosed only a short excerpt sends `read`, not this
	// field. Strict request decoding must never widen that older consent.
	Read bool `json:"read_documents,omitempty"`
	// A tab predating the local OCR disclosure cannot approve scan text.
	LocalPDFOCR bool `json:"local_pdf_ocr,omitempty"`
	// Old tabs did not disclose CLI processing. Never accept a turn from
	// one of them for this transport, even a metadata-only turn.
	CodexCLI bool `json:"codex_cli,omitempty"`
}

type inboxEvidence struct {
	Name     string    `json:"name"`
	Bytes    int64     `json:"bytes"`
	Modified time.Time `json:"modified"`
	Status   string    `json:"status"`
	Text     string    `json:"excerpt,omitempty"`
}

type inboxChatReview struct {
	Conversation string           `json:"conversation"`
	Token        string           `json:"token"`
	Expires      int64            `json:"expires"`
	Lead         string           `json:"lead"`
	Provider     string           `json:"provider"`
	Model        string           `json:"model"`
	AppDefault   bool             `json:"app_default,omitempty"`
	CodexCLI     bool             `json:"codex_cli,omitempty"`
	Setup        *InboxModelSetup `json:"setup,omitempty"`
	Files        []inboxEvidence  `json:"files"`
	Turn         *inboxExchange   `json:"turn,omitempty"`
}

var errInboxChatChanged = refuse(http.StatusConflict, "The selected version or conversation is no longer current. Nothing was sent.")

// DownloadChat first reviews a selection without reading or sending anything.
// Follow-ups carry the signed transcript in the dialog only; neither the
// transcript nor the extracted text is written to a session or move record.
func (h *HTTPHandler) DownloadChat(w http.ResponseWriter, r *http.Request) {
	var req inboxChatRequest
	ref, err := h.suggestionRequest(w, r, &req)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	progress := inboxProgress{w: w, cancel: cancel, enabled: req.Read && r.Header.Get("Accept") == "application/x-ndjson"}
	review, err := h.inboxQuestion(ctx, ref, req, progress.report)
	if progress.started {
		progress.finish(review, err)
		return
	}
	if setup, ok := err.(*InboxModelSetup); ok {
		writeJSON(w, http.StatusServiceUnavailable, orihttp.APIError{Code: "inbox_model_required", Message: setup.Reason, Details: setup})
		return
	}
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	writeJSON(w, http.StatusOK, review)
}

// Only immediate, previously listed Inbox files are eligible. A move, Open or
// preview token is not a chat capability. Check all versions before any read.
func (h *HTTPHandler) inboxChatVersions(ref DirectoryReference, items []linkedMoveBodyItem) (string, []SourceVersion, int64, error) {
	fresh, err := h.linkedFileSource(ref.WorkspaceID, ref.ID)
	if err != nil || fresh != ref || h.ownDownloads == nil || !h.ownDownloads(ref.Path) || !desktopWriteAccess(ref.Path) || !h.validMutationFolder(ref.Path) || len(h.linkedSelectionKey) == 0 {
		return "", nil, 0, errInboxChatChanged
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		return "", nil, 0, errInboxChatChanged
	}
	defer func() { _ = root.Close() }()
	expires := time.Now().Add(linkedSelectionTTL).Unix()
	versions := make([]SourceVersion, len(items))
	for i, item := range items {
		exp, valid := linkedExpiry(item.Selection, time.Now())
		info, err := root.Lstat(item.Path)
		if !valid || err != nil || !info.Mode().IsRegular() {
			return "", nil, 0, errInboxChatChanged
		}
		v := sourceVersion(info)
		token := h.signLinked(ref, id, item.Path, "inbox-chat-file", v, exp)
		if v.Placeholder || v.Links != 1 || v.Identity == "" || !hmac.Equal([]byte(token), []byte(item.Selection)) {
			return "", nil, 0, errInboxChatChanged
		}
		expires = min(expires, exp)
		versions[i] = v
	}
	return id, versions, expires, nil
}

func (h *HTTPHandler) inboxRecipient(id string) (string, InboxModel, error) {
	ws, err := h.store.Get(id)
	if err != nil || ws == nil || ws.EntryAgentName() == "" || h.inboxModel == nil {
		return "", InboxModel{}, refuse(http.StatusServiceUnavailable, "No workspace lead is available. Review the files manually.")
	}
	lead := ws.EntryAgentName()
	model := h.inboxModel(id, lead)
	if model.Setup != nil && model.Setup.Reason != "" {
		return "", InboxModel{}, model.Setup
	}
	if model.Send == nil || model.Pin == "" || model.Provider == "" || model.Model == "" {
		return "", InboxModel{}, refuse(http.StatusServiceUnavailable, lead+" is unavailable. Check the workspace lead or review the files manually.")
	}
	return lead, model, nil
}

func (h *HTTPHandler) inboxQuestion(ctx context.Context, ref DirectoryReference, req inboxChatRequest, progress func(string)) (*inboxChatReview, error) {
	parent, err := selectionParent(req.Items)
	if err != nil || parent != "" || len(req.Items) > inboxChatFiles {
		return nil, refuse(http.StatusBadRequest, "Choose 1–8 different loose files in Downloads.")
	}
	if req.LocalPDFOCR && !req.Read {
		return nil, errInboxChatChanged
	}
	for _, item := range req.Items {
		if req.Read && !req.LocalPDFOCR && strings.EqualFold(filepath.Ext(item.Path), ".pdf") {
			return nil, refuse(http.StatusBadRequest, "Refresh the Inbox to review local PDF reading. Nothing was sent.")
		}
	}
	initial := req.Conversation == ""
	if initial {
		if req.Token != "" || req.Question != "" || req.History != nil || req.Read || req.CodexCLI {
			return nil, errInboxChatChanged
		}
		req.Conversation = uuid.NewString()
	} else if len(req.History) >= inboxChatTurns || strings.TrimSpace(req.Question) == "" || len(req.Question) > 4096 {
		return nil, refuse(http.StatusBadRequest, "Use a shorter question or start a new conversation.")
	}
	id, versions, expires, err := h.inboxChatVersions(ref, req.Items)
	if err != nil {
		return nil, err
	}
	lead, model, err := h.inboxRecipient(ref.WorkspaceID)
	if err != nil {
		if !initial {
			return nil, errInboxChatChanged
		}
		return nil, err
	}
	// A changed destination, added file, edited transcript or cross-conversation
	// replay invalidates the review. Never extend the original expiry.
	sign := func(lead string, m InboxModel) string {
		return h.signLinked(ref, id, req.Conversation, "inbox-chat", []any{lead, m.Provider, m.Model, m.Pin, m.AppDefault, m.CodexCLI, req.Items, req.History}, expires)
	}
	review := &inboxChatReview{Conversation: req.Conversation, Token: sign(lead, model), Expires: expires, Lead: lead, Provider: model.Provider, Model: model.Model, AppDefault: model.AppDefault, CodexCLI: model.CodexCLI}
	if !initial && (req.CodexCLI != model.CodexCLI || !hmac.Equal([]byte(req.Token), []byte(review.Token))) {
		return nil, errInboxChatChanged
	}
	if len(req.History) > 0 && req.History[len(req.History)-1].Read && !req.Read {
		return nil, refuse(http.StatusConflict, "Start a new conversation to ask without sharing contents.")
	}
	for i, item := range req.Items {
		v := versions[i]
		file := inboxEvidence{Name: item.Path, Bytes: v.Bytes, Modified: time.Unix(0, v.Modified).UTC(), Status: "Metadata only"}
		review.Files = append(review.Files, file)
	}
	if initial {
		review.Setup = model.Setup
		return review, nil
	}
	if req.Read {
		readInboxDocuments(ctx, ref, id, versions, review.Files, progress)
	}
	payload, err := json.Marshal(struct {
		Question       string          `json:"question"`
		Files          []inboxEvidence `json:"files"`
		History        []inboxExchange `json:"history,omitempty"`
		ReadingAllowed bool            `json:"reading_allowed"`
	}{req.Question, review.Files, req.History, req.Read})
	if err != nil || len(payload) > 512<<10 {
		return nil, refuse(http.StatusBadRequest, "This conversation is too long. Start a new one.")
	}
	hasText := false
	for i := range review.Files {
		hasText = hasText || review.Files[i].Text != ""
		review.Files[i].Text = "" // the UI gets a read receipt, not an extraction endpoint
	}
	if hasText {
		progress("Checking the versions and waiting for the lead…")
	}
	// Extraction and progress writes can take seconds. Check the link, recipient, expiry and all
	// versions again, without holding a move lock across parsing or inference.
	currentLead, current, err := h.inboxRecipient(ref.WorkspaceID)
	if err != nil || sign(currentLead, current) != review.Token {
		return nil, errInboxChatChanged
	}
	if _, _, _, err := h.inboxChatVersions(ref, req.Items); err != nil || ctx.Err() != nil {
		return nil, errInboxChatChanged
	}
	if req.Read && !hasText {
		// Permission was granted, but there is nothing to ground an answer.
		// Keep the draft and grant; do not invite the model to ask for either.
		return review, refuse(http.StatusUnprocessableEntity, "No readable text. Nothing was sent."+inboxReceipts(review.Files))
	}
	answer, err := current.Send(ctx, string(payload))
	if err != nil || strings.TrimSpace(answer) == "" || !utf8.ValidString(answer) || len(answer) > InboxReplyBytes {
		// A failed response does not mean the processor received nothing.
		// Keep the receipt visible, but never expose a provider error or payload.
		message := "The lead could not answer. Try again or continue manual review."
		if current.CodexCLI {
			message = "Codex couldn’t return a complete reply. Check your sign-in and model, ask for a shorter answer or choose Edit model."
		}
		if req.Read {
			message += inboxReceipts(review.Files)
		}
		return review, refuse(http.StatusServiceUnavailable, message)
	}
	review.Turn = &inboxExchange{Question: req.Question, Answer: answer, Read: req.Read}
	req.History = append(req.History, *review.Turn)
	review.Token = sign(lead, model)
	return review, nil
}

func readInboxDocuments(ctx context.Context, ref DirectoryReference, rootID string, versions []SourceVersion, files []inboxEvidence, progress func(string)) {
	docs := make([]fileparser.InboxDocument, len(files))
	var readable []int
	for i, v := range versions {
		f := &files[i]
		switch {
		case !fileparser.SupportsReviewFile(f.Name):
			f.Status = "Skipped · unsupported format"
			continue
		case v.Bytes > fileparser.InboxFileBytes:
			f.Status = "Skipped · over 16 MiB"
			continue
		case ctx.Err() != nil:
			return // the caller refuses a cancelled turn before sending
		}
		progress(fmt.Sprintf("Reading file %d of %d on this Mac…", i+1, len(files)))
		file, err := ReadVersionedFile(ref.Path, f.Name, fileparser.InboxFileBytes, rootID, v)
		if err != nil {
			f.Status = "Skipped · cannot read file"
			continue
		}
		docs[i] = fileparser.ReadInboxDocumentWithProgress(ctx, f.Name, file.Data, func(page, total int) {
			progress(fmt.Sprintf("File %d of %d · Local OCR on page %d of %d…", i+1, len(files), page, total))
		})
		if docs[i].Text == "" {
			f.Status = inboxReadStatus(docs[i])
			continue
		}
		readable = append(readable, i)
	}
	// Give short documents their full text, then split what remains fairly
	// between long ones. Keep the selection and receipt in their original order.
	sort.SliceStable(readable, func(i, j int) bool {
		return len(docs[readable[i]].Text) < len(docs[readable[j]].Text)
	})
	remaining := fileparser.InboxTextBytes
	for n, i := range readable {
		doc := docs[i]
		doc.Limit(remaining / (len(readable) - n))
		remaining -= len(doc.Text)
		files[i].Text = doc.Text
		files[i].Status = inboxReadStatus(doc)
	}
}

func inboxReceipts(files []inboxEvidence) string {
	var receipts strings.Builder
	for _, file := range files {
		receipts.WriteString("\n" + file.Name + ": " + file.Status)
	}
	return receipts.String()
}

func inboxReadStatus(doc fileparser.InboxDocument) string {
	status := "Read · extracted text"
	switch {
	case doc.Text == "":
		status = "Skipped · no readable text"
	case doc.Truncated:
		status = "Read · truncated"
	case doc.Missing+doc.Unprocessed > 0:
		status = "Partial read"
	}
	if doc.Pages > 0 {
		status += fmt.Sprintf(" · %d PDF pages total · %d native", doc.Pages, doc.Native)
	}
	if len(doc.OCR) > 0 {
		var numbers []string
		for _, page := range doc.OCR {
			numbers = append(numbers, strconv.Itoa(page))
		}
		status += fmt.Sprintf(" · %d OCR (p. %s)", len(doc.OCR), strings.Join(numbers, ", "))
	}
	if doc.Missing > 0 {
		status += fmt.Sprintf(" · %d without readable text", doc.Missing)
	}
	if doc.Unprocessed > 0 {
		status += fmt.Sprintf(" · %d unprocessed", doc.Unprocessed)
	}
	if doc.Omitted > 0 {
		status += fmt.Sprintf(" · %d omitted by text limit", doc.Omitted)
	}
	if doc.Problem == fileparser.PDFProtected {
		return "Skipped · protected PDF · locked or copying restricted"
	}
	if doc.Problem != "" {
		status += " · " + doc.Problem
	}
	return status
}
