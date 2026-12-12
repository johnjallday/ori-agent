package workspace

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"sort"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// SetDownloadOwner identifies the local user for a separately approved ticket.
func (h *HTTPHandler) SetDownloadOwner(owner func(context.Context) (string, error)) {
	h.downloadOwner = owner
}

type downloadTicketRef struct {
	Key   string `json:"key"`
	Proof string `json:"proof"`
}

// The file witness stays private. The stable key survives a rename, Undo,
// restart and retry, while the listing proof expires and cannot move a file.
func (h *HTTPHandler) downloadTicketReference(ref DirectoryReference, rootID, identity string, expires int64) *downloadTicketRef {
	sum := sha256.Sum256([]byte("downloads\x00" + ref.WorkspaceID + "\x00" + ref.ID + "\x00" + identity))
	key := hex.EncodeToString(sum[:])
	return &downloadTicketRef{Key: key, Proof: h.signLinked(ref, rootID, key, "download-ticket", nil, expires)}
}

func (h *HTTPHandler) downloadTicketOwner(r *http.Request, ref DirectoryReference) string {
	if h.downloadOwner == nil || h.ownDownloads == nil || !h.ownDownloads(ref.Path) {
		return ""
	}
	owner, err := h.downloadOwner(r.Context())
	if err != nil || owner == "" {
		return ""
	}
	ws, err := h.store.Get(ref.WorkspaceID)
	if err != nil || ws == nil || ws.Status != StatusActive {
		return ""
	}
	if ws.OwnerUserID == owner || ws.OwnerUserID == "" && owner == "local" {
		return owner
	}
	return ""
}

// DownloadTicketDestinations is called only when the user opens the draft.
func (h *HTTPHandler) DownloadTicketDestinations(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.linkedDesktop || !localProposalRead(r) || r.URL.RawQuery != "" {
		orihttp.Forbidden(w, "Use Downloads on this Mac.")
		return
	}
	source, err := h.linkedFileSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil || !downloadsLink(source) || !h.validMutationFolder(source.Path) {
		orihttp.Forbidden(w, "Check the Downloads link.")
		return
	}
	owner := h.downloadTicketOwner(r, source)
	if owner == "" {
		orihttp.Forbidden(w, "Check the Downloads workspace.")
		return
	}
	active, err := ListActiveSummaries(h.store)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Ticket destinations are unavailable.")
		return
	}
	type destination struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Slug string `json:"slug"`
		HQ   bool   `json:"hq"`
	}
	choices := []destination{}
	for _, candidate := range active {
		if candidate.Kind == "group" || candidate.OwnerUserID != "" && candidate.OwnerUserID != owner {
			continue
		}
		// Only the canonical folder record carries the Personal HQ designation.
		// TicketService checks eligibility again against the live store on save.
		ws, err := h.folderWorkspaceResolver.GetFolderWorkspace(candidate.ID)
		if err == nil && InboxReviewDestination(ws, owner) && ws.ID == candidate.ID {
			choices = append(choices, destination{ID: ws.ID, Name: ws.Name, Slug: ws.FolderSlug, HQ: ws.Designation == "personal_hq"})
		}
	}
	sort.Slice(choices, func(i, j int) bool {
		if choices[i].HQ != choices[j].HQ {
			return choices[i].HQ
		}
		if choices[i].Name == choices[j].Name {
			return choices[i].Slug < choices[j].Slug
		}
		return choices[i].Name < choices[j].Name
	})
	writeJSON(w, http.StatusOK, map[string]any{"destinations": choices})
}

func (h *HTTPHandler) CreateDownloadTicket(w http.ResponseWriter, r *http.Request) {
	var draft struct {
		File        downloadTicketRef `json:"file"`
		WorkspaceID string            `json:"workspace_id"`
		Title       string            `json:"title"`
		Description string            `json:"description"`
	}
	ref, err := h.suggestionRequest(w, r, &draft)
	if err != nil {
		writeMoveRefusal(w, err)
		return
	}
	owner := h.downloadTicketOwner(r, ref)
	expires, ok := linkedExpiry(draft.File.Proof, time.Now())
	if owner == "" || !ok || len(draft.File.Key) != sha256.Size*2 {
		orihttp.Forbidden(w, "Reopen the download to review this ticket.")
		return
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		orihttp.Conflict(w, "Check the Downloads link.")
		return
	}
	_ = root.Close()
	proof := h.signLinked(ref, id, draft.File.Key, "download-ticket", nil, expires)
	if proof == "" || !hmac.Equal([]byte(proof), []byte(draft.File.Proof)) {
		orihttp.Forbidden(w, "This download changed. Review the ticket again.")
		return
	}
	service := NewTicketService(h.store)
	if h.eventBus != nil {
		service.SetEventBus(h.eventBus)
	}
	ticket, created, err := service.CreateWithKey(TicketCreateInput{
		WorkspaceID: draft.WorkspaceID, State: TicketStateBacklog, Title: draft.Title, Description: draft.Description,
		Source: TicketSourceDownload, SourceID: draft.File.Key, Actor: TicketActorUser, ActorID: owner, inboxOwner: owner,
	})
	if err != nil {
		orihttp.Conflict(w, "Check the ticket details and choose an active workspace you own.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ticket": ticket, "created": created})
}
