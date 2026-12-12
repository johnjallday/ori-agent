package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/assistantops"
	"github.com/johnjallday/ori-agent/internal/delegation"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// One in-process review per stored reply. Losing it can require another review,
// never another write. After confirmation the ticket itself is the receipt.
type chatDelegation struct {
	server    *Server
	assistant *agenthttp.HomeAssistantAskHandler
	mu        sync.Mutex
	reviews   map[string]chatReview
}
type chatReview struct {
	token  string
	until  time.Time
	digest [32]byte
}
type chatRequest struct {
	Action       string                 `json:"action"`
	Conversation string                 `json:"conversation"`
	Message      string                 `json:"message"`
	Manager      string                 `json:"manager"`
	Workspace    string                 `json:"workspace"`
	Instance     string                 `json:"instance"`
	Brief        string                 `json:"brief"`
	Directory    string                 `json:"directory"`
	Files        []string               `json:"files"`
	Token        string                 `json:"token"`
	Cadence      workspace.ScheduleType `json:"cadence"`
	Clock        string                 `json:"clock"`
	Zone         string                 `json:"zone"`
	Day          int                    `json:"day"`
	Version      string                 `json:"version"`
}
type chatChoice struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type chatDestination struct {
	Downloads string `json:"downloads,omitempty"`
	chatChoice
	Agents  []chatChoice `json:"agents"`
	Folders []chatChoice `json:"folders"`
}

func (h *chatDelegation) original(ctx context.Context, user string, q chatRequest) (string, *delegation.Offer) {
	st := h.server.Storage
	if q.Conversation == "" || q.Message == "" {
		return "", nil
	}
	if q.Manager != "" {
		sess, err := st.SessionStore.GetSession(ctx, q.Conversation)
		if err != nil || sess == nil || sess.AgentName != q.Manager || sess.FolderID != q.Workspace {
			return "", nil
		}
		ws, err := st.WorkspaceStore.Get(sess.FolderID)
		if err != nil || !workspace.InboxReviewDestination(ws, user) || ws.EntryAgentName() != q.Manager {
			return "", nil
		}
	} else if !h.assistant.HireConversationAllowed(ctx, user, q.Conversation) {
		return "", nil
	}
	messages, err := st.SessionStore.GetMessages(ctx, q.Conversation)
	if err != nil {
		return "", nil
	}
	for i, m := range messages {
		if m.ID == q.Message && m.Role == session.RoleAssistant && i > 0 && messages[i-1].Role == session.RoleUser {
			prompt := messages[i-1].Content
			offer := delegation.Recognize(prompt)
			if offer != nil && !offer.Clarify && m.Content == offer.Answer() {
				return prompt, offer
			}
		}
	}
	return "", nil
}

func (h *chatDelegation) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !workspace.ExactLocalOrigin(r) {
		orihttp.Forbidden(w, "Review work on this computer.")
		return
	}
	var q chatRequest
	r.Body = http.MaxBytesReader(w, r.Body, 32768)
	if !orihttp.ParseJSONBody(w, r, &q) {
		return
	}
	s := h.server
	st := s.Storage
	if st == nil || st.UserProvider == nil || st.SessionStore == nil || st.WorkspaceStore == nil || s.Workflow == nil || s.Workflow.chatExecutor == nil || s.Handlers.Orchestration == nil {
		orihttp.Conflict(w, "Work is unavailable right now.")
		return
	}
	release, err := s.resetWork.Enter()
	if err != nil {
		orihttp.Conflict(w, "Ori is resetting.")
		return
	}
	defer release()
	user, err := st.UserProvider.CurrentUserID(r.Context())
	if err != nil || user == "" {
		orihttp.Forbidden(w, "Reopen this conversation.")
		return
	}
	// Serialize only confirmation with other confirmations and checks, including
	// two tabs choosing different destinations for the same message.
	if q.Action == "confirm" || q.Action == "check" {
		h.mu.Lock()
		defer h.mu.Unlock()
	}
	prompt, offer := h.original(r.Context(), user, q)
	if offer == nil {
		orihttp.Conflict(w, "This conversation changed. Ask again to review the new request.")
		return
	}
	id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("ori:chat:"+q.Message)).String()
	config := &workspace.ScheduleConfig{Type: q.Cadence, TimeOfDay: q.Clock, DayOfWeek: q.Day, TimeZone: q.Zone}
	next := workspace.NextChatRun(*config, time.Now())
	if q.Action == "edit" || q.Action == "pause" || q.Action == "resume" || q.Action == "cancel" || q.Action == "timing" {
		if q.Action == "timing" {
			if next == nil {
				orihttp.BadRequest(w, "Choose a valid time and time zone.")
				return
			}
			orihttp.WriteJSON(w, map[string]any{"next": next})
			return
		}
		if err := workspace.ChangeChatSchedule(st.WorkspaceStore, q.Workspace, id, user, q.Message, q.Version, q.Action, config); err != nil {
			orihttp.Conflict(w, err.Error())
			return
		}
		q.Action = "check"
	}
	if q.Action == "check" || q.Action == "confirm" || q.Action == "choices" {
		ids, err := st.WorkspaceStore.List()
		if err != nil {
			orihttp.Conflict(w, "Could not check for saved work.")
			return
		}
		var choices []chatDestination
		for _, wid := range ids {
			ws, err := st.WorkspaceStore.Get(wid)
			if err != nil || ws == nil {
				orihttp.Conflict(w, "Could not check for saved work. Try again.")
				return
			}
			if !workspace.InboxReviewDestination(ws, user) || (q.Manager != "" && wid != q.Workspace) {
				continue
			}
			if t, _ := ws.GetTask(id); t != nil {
				a, ok := workspace.ChatAssignmentOf(t)
				if !ok || a.Message != q.Message || a.Owner != user || a.Conversation != q.Conversation || a.Manager != q.Manager {
					orihttp.Conflict(w, "The ticket could not be verified.")
					return
				}
				orihttp.WriteJSON(w, chatReceipt(ws, t, ""))
				return
			}
			if q.Action != "choices" {
				continue
			}
			dest := chatDestination{chatChoice: chatChoice{wid, ws.Name}, Downloads: workspace.DownloadsLink(ws)}
			for _, agent := range ws.GetAgentInstances() {
				if agent.ID != "" && agent.Name != "" {
					dest.Agents = append(dest.Agents, chatChoice{agent.ID, agent.Name})
				}
			}
			for _, dir := range ws.DirectoryReferences {
				if dir.Purpose == "" && dir.WorkspaceID == ws.ID {
					dest.Folders = append(dest.Folders, chatChoice{dir.ID, dir.Name})
				}
			}
			if len(dest.Agents) > 0 {
				choices = append(choices, dest)
			}
		}
		if q.Action != "confirm" {
			orihttp.WriteJSON(w, map[string]any{"choices": choices, "brief": prompt})
			return
		}
	}
	ws, err := st.WorkspaceStore.Get(q.Workspace)
	if err != nil || !workspace.InboxReviewDestination(ws, user) {
		orihttp.Conflict(w, "Choose an active workspace.")
		return
	}
	if q.Action == "files" {
		names, err := workspace.ChatFileChoices(ws, q.Directory)
		if err != nil {
			orihttp.Conflict(w, "The folder is unavailable. Check Files.")
			return
		}
		orihttp.WriteJSON(w, map[string]any{"files": names})
		return
	}
	if q.Action != "preview" && q.Action != "confirm" {
		orihttp.BadRequest(w, "Review the assignment first.")
		return
	}
	q.Brief = strings.TrimSpace(q.Brief)
	if (offer.Cadence != "" && next == nil) || (offer.Cadence == "" && q.Cadence != "") || q.Brief == "" || utf8.RuneCountInString(q.Brief) > 4000 {
		orihttp.BadRequest(w, "Review the outcome and timing first.")
		return
	}
	a := workspace.ChatAssignment{Owner: user, Message: q.Message, Conversation: q.Conversation, Manager: q.Manager, Workspace: q.Workspace, Instance: q.Instance, Directory: q.Directory, Files: q.Files}
	for _, instance := range ws.GetAgentInstances() {
		if instance.ID == q.Instance {
			a.Node, a.Agent = instance.NodeID, instance.Name
		}
	}
	if offer.Cadence != "" {
		a.Schedule = config
		a.FirstRun = next
	}
	a.Downloads = downloadsRequest(prompt) || downloadsRequest(q.Brief) || (a.Directory != "" && a.Directory == workspace.DownloadsLink(ws))
	if err := a.Review(ws, q.Brief); err != nil {
		orihttp.Conflict(w, err.Error())
		return
	}
	candidate := workspace.Task{ID: id, WorkspaceID: ws.ID, To: a.Agent, AssignedNodeID: a.Node, Context: map[string]any{workspace.TaskContextFirstTaskRecipe: workspace.ChatRecipe}}
	model := ""
	if a.Downloads {
		a.Executor = "local-downloads-v1"
	} else {
		executor, reason := s.Workflow.chatExecutor.RecipeExecutorDisclosure(candidate)
		if reason != "" || executor == nil {
			orihttp.Conflict(w, "Choose an agent with a model that can run without tools.")
			return
		}
		a.Executor = executor.Digest
		model = executor.Provider + " · " + executor.Model
	}
	raw, _ := json.Marshal([]any{a, ws.Name})
	digest := sha256.Sum256(raw)
	if q.Action == "preview" {
		token := uuid.NewString()
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.reviews == nil {
			h.reviews = make(map[string]chatReview)
		}
		now := time.Now()
		for key, review := range h.reviews {
			if now.After(review.until) {
				delete(h.reviews, key)
			}
		}
		if len(h.reviews) >= 128 {
			orihttp.Conflict(w, "Too many open reviews. Try again later.")
			return
		}
		h.reviews[id] = chatReview{token, now.Add(10 * time.Minute), digest}
		orihttp.WriteJSON(w, map[string]any{"token": token, "model": model, "next": a.FirstRun, "downloads": a.Downloads})
		return
	}
	review, ok := h.reviews[id]
	if !ok || review.token != q.Token || review.digest != digest || time.Now().After(review.until) {
		orihttp.Conflict(w, "The review expired or changed. Check it again.")
		return
	}
	delete(h.reviews, id)
	tickets := workspace.NewTicketService(st.WorkspaceStore)
	tickets.SetEventBus(s.Workflow.EventBus)
	_, created, err := tickets.CreateChatTicket(id, q.Brief, a)
	if err != nil {
		orihttp.Conflict(w, "Could not verify the save. Check this request before retrying.")
		return
	}
	reason := ""
	if created && a.Schedule == nil {
		// A response lost after the write is resolved by the receipt above. Never
		// translate replay, reload or an ambiguous error into a second Start.
		if err := s.Handlers.Orchestration.OperationTaskHost().Start(context.WithoutCancel(r.Context()), ws.ID, id); err != nil {
			reason = "Start could not be verified. Check the saved ticket before trying again."
			var refused *assistantops.StartRefusal
			if errors.As(err, &refused) {
				reason = refused.Reason
			}
		}
	}
	fresh, err := st.WorkspaceStore.Get(ws.ID)
	if err != nil || fresh == nil {
		orihttp.Conflict(w, "Check the saved ticket.")
		return
	}
	task, err := fresh.GetTask(id)
	if err != nil {
		orihttp.Conflict(w, "Check the saved ticket.")
		return
	}
	orihttp.WriteJSON(w, chatReceipt(fresh, task, reason))
}

func chatReceipt(ws *workspace.Workspace, t *workspace.Task, reason string) map[string]any {
	a, _ := workspace.ChatAssignmentOf(t)
	return map[string]any{"ticket": t.ID, "workspace": ws.ID, "slug": ws.FolderSlug, "title": t.Description, "agent": t.To, "status": t.Status, "reason": reason, "runs": t.ExecutionHistory,
		"message": a.Message, "conversation": a.Conversation, "manager": a.Manager, "schedule": t.Schedule, "scheduled": a.Schedule != nil, "enabled": t.ScheduleEnabled, "next": t.NextRun, "version": t.ChatScheduleVersion()}
}

func downloadsRequest(text string) bool {
	text = strings.ToLower(text)
	return strings.Contains(text, "downloads") || strings.Contains(text, "cleanup") || strings.Contains(text, "clean up")
}
