package server

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The conversation is a projection, not another delivery queue. Only the exact
// retained execution can supply a result; never substitute the ticket's latest.
type chatRun struct {
	Key    string    `json:"key"`
	At     time.Time `json:"at"`
	Status string    `json:"status"`
}

func runKey(run workspace.TaskExecution) string {
	return fmt.Sprintf("%s:%d", run.RunID, run.ExecutedAt.UnixNano())
}

func chatState(t *workspace.Task, a workspace.ChatAssignment) string {
	switch workspace.TaskAttentionState(*t) {
	case "needs_input":
		return "Needs input"
	case "blocked":
		return "Blocked"
	case "running":
		return "Running"
	case "failed", "timed_out":
		return "Failed"
	case "completed":
		return "Finished"
	case "cancelled":
		return "Cancelled"
	case "backlog":
		return "Backlog"
	}
	if t.Status == workspace.TaskStatusAssigned && !t.AwaitingExecutionIntent && t.CanonicalState() == workspace.TicketStateInProgress {
		return "Queued"
	}
	if t.Schedule != nil {
		if t.ScheduleEnabled {
			return "Scheduled"
		}
		return "Paused"
	}
	if a.Schedule != nil {
		return "Cancelled"
	}
	if mark := t.AssistantOperationRun; mark != nil {
		if mark.Pending {
			return "Starting"
		}
		if mark.ExecutedAt == nil {
			return "Interrupted"
		}
	}
	return "Saved"
}

func chatReceipt(ws *workspace.Workspace, t *workspace.Task, reason string) map[string]any {
	a, _ := workspace.ChatAssignmentOf(t)
	runs := make([]chatRun, 0, len(t.ExecutionHistory))
	for _, run := range t.ExecutionHistory {
		runs = append(runs, chatRun{runKey(run), run.ExecutedAt, run.Status})
	}
	state := chatState(t, a)
	if state == "Failed" && t.Error != "" {
		reason = t.Error
	}
	if state == "Needs input" || state == "Blocked" {
		loop, _ := t.Context["human_loop"].(map[string]any)
		why, _ := loop["reason"].(string)
		question, _ := loop["question"].(string)
		reason = strings.TrimSpace(why + " " + question + " Open the ticket to respond.")
	}
	if state == "Saved" && reason == "" {
		reason = "No run confirmed. Open the saved ticket to check or start it."
	}
	return map[string]any{
		"ticket": t.ID, "workspace": ws.ID, "slug": ws.FolderSlug, "title": t.Description, "agent": t.To,
		"status": state, "reason": reason, "runs": runs, "updated": t.UpdatedAt,
		"message": a.Message, "conversation": a.Conversation, "manager": a.Manager,
		"schedule": t.Schedule, "scheduled": a.Schedule != nil, "enabled": t.ScheduleEnabled, "next": t.NextRun, "version": t.ChatScheduleVersion(),
	}
}

func (h *chatDelegation) activity(w http.ResponseWriter, r *http.Request, user string) {
	st := h.server.Storage
	ids, err := st.WorkspaceStore.List()
	if err != nil {
		orihttp.Conflict(w, "Could not refresh work.")
		return
	}
	rows := []map[string]any{}
	// A long-lived thread can have many assignments; check its owner once.
	allowed := make(map[string]bool)
	for _, id := range ids {
		ws, err := st.WorkspaceStore.Get(id)
		if err != nil || !workspace.InboxReviewDestination(ws, user) {
			continue
		}
		for i := range ws.Tasks {
			t := &ws.Tasks[i]
			a, ok := workspace.ChatAssignmentOf(t)
			if !ok || a.Owner != user {
				continue
			}
			if a.Manager != "" {
				sess, err := st.SessionStore.GetSession(r.Context(), a.Conversation)
				if err != nil || sess == nil || sess.AgentName != a.Manager || sess.FolderID != ws.ID || ws.EntryAgentName() != a.Manager {
					continue
				}
			} else {
				if _, checked := allowed[a.Conversation]; !checked {
					allowed[a.Conversation] = h.assistant.HireConversationAllowed(r.Context(), user, a.Conversation)
				}
				if !allowed[a.Conversation] {
					continue
				}
			}
			rows = append(rows, chatReceipt(ws, t, ""))
		}
	}
	orihttp.WriteJSON(w, map[string]any{"work": rows})
}

func (h *chatDelegation) result(w http.ResponseWriter, q chatRequest, user, id string) {
	ws, err := h.server.Storage.WorkspaceStore.Get(q.Workspace)
	if err == nil && workspace.InboxReviewDestination(ws, user) {
		t, _ := ws.GetTask(id)
		if a, ok := workspace.ChatAssignmentOf(t); ok && a.Owner == user && a.Message == q.Message && a.Conversation == q.Conversation && a.Manager == q.Manager {
			for _, run := range t.ExecutionHistory {
				if runKey(run) != q.Run {
					continue
				}
				body := run.Result
				if body == "" {
					body = run.Error
				}
				if body != "" {
					orihttp.WriteJSON(w, map[string]string{"result": body})
					return
				}
			}
		}
	}
	orihttp.Conflict(w, "This run’s result is no longer available.")
}
