package orchestrationhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	defaultTaskExecutionAttempts = 3
	maxTaskExecutionAttempts     = 6
)

var (
	blockedEnumeratedChoicePattern = regexp.MustCompile(`(?i)^\s*(?:[-*]\s*)?(?:(\d+)[.)]|option\s+([a-z])[:.)-]?|([a-z])[.)])\s*(.+)$`)
	blockedQuestionPromptPattern   = regexp.MustCompile(`^\s*(\d+)[.)]\s*(.+?)\s*$`)
	blockedLetteredOptionPattern   = regexp.MustCompile(`^\s*(?:[-*]\s*)?([A-Z])[.)]\s*(.+)$`)
	blockedMarkdownLinkPattern     = regexp.MustCompile(`\[(.*?)\]\((.*?)\)`)
	blockedInlineChoicePatterns    = []*regexp.Regexp{
		regexp.MustCompile(`(?i)^(?:want me to|would you like me to|do you want me to|should i)\s+(.+?)(?:,\s*|\s+)or\s+(.+?)\?\s*$`),
	}
)

type clarificationQuestionBlock struct {
	Question string
	Options  []workspace.TaskBlockedFieldOption
}

func capabilitiesWithout(capabilities []string, excluded string) []string {
	excluded = workspace.NormalizeRuntimeIdentifier(excluded)
	out := make([]string, 0, len(capabilities))
	for _, capability := range workspace.NormalizeCapabilityKeys(capabilities) {
		if capability != excluded {
			out = append(out, capability)
		}
	}
	return out
}

func fileFallbackBlocked(capability string) *workspace.TaskBlockedError {
	return &workspace.TaskBlockedError{
		CapabilityKey: capability,
		ReasonCode:    "file_fallback_unavailable",
		Reason:        "The confined project-file fallback could not be prepared or promoted safely. The workspace project was not changed.",
		Question:      "Review the workspace project before choosing how to continue.",
		Repair: &workspace.TaskRepairAction{
			Code: "review_runtime_setup", Label: "Review live-control setup",
		},
	}
}

// TaskResultsHandler retrieves results from one or more tasks
// GET /api/orchestration/task-results?task_ids=id1,id2,id3
func (th *TaskHandler) TaskResultsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodGet {
		orihttp.MethodNotAllowed(w)
		return
	}

	taskIDsStr := r.URL.Query().Get("task_ids")
	if taskIDsStr == "" {
		orihttp.BadRequest(w, "task_ids parameter required (comma-separated)")
		return
	}

	taskIDs := strings.Split(taskIDsStr, ",")
	for i := range taskIDs {
		taskIDs[i] = strings.TrimSpace(taskIDs[i])
	}

	// We need to find the workspace that contains these tasks
	// For simplicity, we'll search through all workspaces
	workspaceIDs, err := th.workspaceStore.List()
	if err != nil {
		logger.Error("Error listing workspaces", logger.Fields{"error": err})
		orihttp.InternalError(w, "Failed to retrieve workspaces")
		return
	}

	allResults := make(map[string]any)
	for _, wsID := range workspaceIDs {
		ws, err := th.workspaceStore.Get(wsID)
		if err != nil {
			logger.Error("Error getting workspace", logger.Fields{"error": wsID, "err": err})
			continue
		}

		results := ws.GetTaskResults(taskIDs)
		for taskID, result := range results {
			// Get full task info
			task, err := ws.GetTask(taskID)
			if err == nil {
				allResults[taskID] = map[string]any{
					"task_id":      task.ID,
					"description":  task.Description,
					"status":       task.Status,
					"result":       result,
					"from":         task.From,
					"to":           task.To,
					"completed_at": task.CompletedAt,
				}
			} else {
				allResults[taskID] = map[string]any{
					"task_id": taskID,
					"result":  result,
				}
			}
		}
	}

	w.WriteHeader(http.StatusOK)
	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"results": allResults,
	})
}

// StartTaskAsync starts one pending task through the same execution path as
// the manual execute endpoint: default the execution mode, persist, and run
// executeTaskWithDependencies in a goroutine. Used by the template-setup
// first-open auto-start, which stamps its consumed marker before calling this,
// so a failure here leaves the task manually startable but never auto-retried.
func (th *TaskHandler) StartTaskAsync(workspaceID, taskID string) error {
	return th.startTaskAsync(workspaceID, taskID, true)
}

// StartTaskByPerson is StartTaskAsync for a start a person asked for, such as
// Start now in Give work. It passes the manual admission check the execute
// endpoint uses, so a workspace whose automatic runs are off still runs what
// someone explicitly starts.
func (th *TaskHandler) StartTaskByPerson(workspaceID, taskID string) error {
	return th.startTaskAsync(workspaceID, taskID, false)
}

func (th *TaskHandler) startTaskAsync(workspaceID, taskID string, automatic bool) error {
	if th == nil || th.taskHandler == nil {
		return fmt.Errorf("task execution not available")
	}
	release, err := th.admissionGate.Enter()
	if err != nil {
		return err
	}
	defer release()
	if err := workspace.RequireWorkspaceExecution(context.Background(), th.workspaceStore, workspaceID, automatic); err != nil {
		return err
	}
	ws, err := th.workspaceStore.Get(workspaceID)
	if err != nil {
		return fmt.Errorf("workspace %s not found: %w", workspaceID, err)
	}
	task, err := ws.GetTask(taskID)
	if err != nil {
		return fmt.Errorf("task %s not found: %w", taskID, err)
	}
	if err := workspace.RequireTaskNotBacklog(task, "cannot start task"); err != nil {
		return err
	}
	if task.Status == workspace.TaskStatusInProgress {
		return fmt.Errorf("task %s is already in progress", taskID)
	}
	if task.ExecutionMode == "" {
		task.ExecutionMode = workspace.TaskExecutionModeAuto
		if err := ws.UpdateTask(*task); err != nil {
			return fmt.Errorf("failed to set task execution mode: %w", err)
		}
		if err := th.persistTasks(ws.ID, *task); err != nil {
			return fmt.Errorf("failed to save workspace: %w", err)
		}
	}

	return th.startTaskWork(func() {
		if err := workspace.RequireWorkspaceExecution(context.Background(), th.workspaceStore, workspaceID, automatic); err != nil {
			return
		}
		ws, err := th.workspaceStore.Get(workspaceID)
		if err != nil {
			logger.Error("Failed to reload workspace for async task start", logger.Fields{"workspace_id": workspaceID, "error": err})
			return
		}
		task, err := ws.GetTask(taskID)
		if err != nil {
			logger.Error("Task not found for async start", logger.Fields{"task_id": taskID, "error": err})
			return
		}
		if _, err := th.executeTaskWithDependencies(ws, task); err != nil {
			var blockedErr *workspace.TaskBlockedError
			if errors.As(err, &blockedErr) {
				return
			}
			logger.Error("Async task execution failed", logger.Fields{"task_id": taskID, "error": err})
		}
	})
}

// respondTaskSaveError answers a refused save of a task about to be run. A
// version conflict means another start or edit got there between this
// request's read and its save: the caller's to reload, not a server fault.
func respondTaskSaveError(w http.ResponseWriter, err error) {
	if errors.Is(err, workspace.ErrTicketVersionConflict) {
		_ = orihttp.RespondConflict(w, "This ticket changed while it was starting. Check the ticket.")
		return
	}
	logger.Error("Failed to save workspace", logger.Fields{"error": err})
	orihttp.InternalError(w, "Failed to save workspace")
}

// ExecuteTaskHandler handles manual task execution
func (th *TaskHandler) ExecuteTaskHandler(w http.ResponseWriter, r *http.Request) {
	release, ok := th.enterTaskRequest(w)
	if !ok {
		return
	}
	defer release()
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}

	var req struct {
		TaskID        string `json:"task_id"`
		ExecutionMode string `json:"execution_mode"`
		StepAction    string `json:"step_action"`
	}

	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	if req.TaskID == "" {
		orihttp.BadRequest(w, "task_id is required")
		return
	}

	requestedMode := workspace.NormalizeTaskExecutionMode(req.ExecutionMode)
	stepAction := strings.ToLower(strings.TrimSpace(req.StepAction))

	workspaceIDs, err := th.workspaceStore.List()
	if err != nil {
		logger.Error("Error listing workspaces", logger.Fields{"error": err})
		orihttp.RespondErrorWithErr(w, http.StatusInternalServerError, "Failed to list workspaces", err)
		return
	}

	var foundWorkspace *workspace.Workspace
	var foundTask *workspace.Task

	for _, wsID := range workspaceIDs {
		ws, err := th.workspaceStore.Get(wsID)
		if err != nil {
			continue
		}

		task, err := ws.GetTask(req.TaskID)
		if err == nil {
			foundWorkspace = ws
			foundTask = task
			break
		}
	}

	if foundTask == nil {
		orihttp.NotFound(w, fmt.Sprintf("Task %s not found", req.TaskID))
		return
	}

	if err := workspace.RequireWorkspaceExecution(r.Context(), th.workspaceStore, foundWorkspace.ID, false); err != nil {
		orihttp.RespondErrorWithErr(w, http.StatusConflict, "Workspace is not admitted for manual execution", err)
		return
	}
	if err := workspace.RequireTaskNotBacklog(foundTask, "cannot run task"); err != nil {
		orihttp.BadRequest(w, err.Error())
		return
	}

	subtasks := foundWorkspace.GetSubtasks(foundTask.ID)
	// A task under a host recipe is never run as a sequence of its sub-tasks:
	// they are ordinary agent tasks with tools, and their combined output would
	// be recorded as the recipe's report. Running it runs the recipe.
	if len(subtasks) > 0 && workspace.FirstTaskRecipe(foundTask) == "" {
		if foundTask.Status == workspace.TaskStatusInProgress {
			orihttp.BadRequest(w, "Task is already in progress")
			return
		}

		for _, subtask := range subtasks {
			if subtask.Status == workspace.TaskStatusInProgress {
				orihttp.BadRequest(w, "A subtask is already in progress")
				return
			}
			if subtask.To == "" || subtask.To == "unassigned" {
				orihttp.BadRequest(w, "All subtasks must be assigned to an agent before execution")
				return
			}
		}

		if th.taskHandler == nil {
			logger.Error("Task handler not set", logger.Fields{})
			orihttp.InternalError(w, "Task execution not available")
			return
		}

		if err := th.startTaskWork(func() { th.executeParentTaskSequence(foundWorkspace.ID, foundTask.ID) }); err != nil {
			respondTaskAdmissionError(w, err)
			return
		}

		logger.Info("Started manual execution of task sequence", logger.Fields{"task_id": req.TaskID})

		w.WriteHeader(http.StatusAccepted)
		orihttp.WriteJSON(w, map[string]any{
			"success": true,
			"message": "Task sequence started",
			"task_id": req.TaskID,
		})
		return
	}

	if foundTask.Status == workspace.TaskStatusCompleted {
		// Allow rerun of completed tasks by resetting status
		logger.Info("Rerunning completed task", logger.Fields{"task_id": req.TaskID})
		if err := foundTask.SetStatus(workspace.TaskStatusPending); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusConflict, "cannot reset task for rerun", err)
			return
		}
		workspace.ResetTaskRuntime(foundTask)

		// Save the reset task status
		if err := foundWorkspace.UpdateTask(*foundTask); err != nil {
			logger.Error("Failed to reset task status", logger.Fields{"task_id": foundTask.ID, "error": err})
			orihttp.InternalError(w, "Failed to reset task for rerun")
			return
		}
		if err := th.persistTasks(foundWorkspace.ID, *foundTask); err != nil {
			respondTaskSaveError(w, err)
			return
		}
	}

	if foundTask.Status == workspace.TaskStatusInProgress {
		if !workspace.IsTaskAwaitingNextStep(foundTask) {
			orihttp.BadRequest(w, "Task is already in progress")
			return
		}
		if stepAction == "" {
			stepAction = "next"
		}
	}

	if strings.TrimSpace(req.ExecutionMode) != "" {
		foundTask.ExecutionMode = requestedMode
	} else if foundTask.ExecutionMode == "" {
		foundTask.ExecutionMode = workspace.TaskExecutionModeAuto
	}
	if err := foundWorkspace.UpdateTask(*foundTask); err != nil {
		logger.Error("Failed to update task execution mode", logger.Fields{"task_id": foundTask.ID, "error": err})
		orihttp.InternalError(w, "Failed to update task execution settings")
		return
	}
	if err := th.persistTasks(foundWorkspace.ID, *foundTask); err != nil {
		respondTaskSaveError(w, err)
		return
	}

	if th.taskHandler == nil {
		logger.Error("Task handler not set", logger.Fields{})
		orihttp.InternalError(w, "Task execution not available")
		return
	}

	// Execute the task immediately in a goroutine with a timeout
	// Default timeout is 30 minutes to prevent runaway tasks
	workspaceID, taskID := foundWorkspace.ID, foundTask.ID
	if err := th.startTaskWork(func() {
		ws, err := th.workspaceStore.Get(workspaceID)
		if err != nil {
			logger.Error("Failed to reload workspace for manual task execution", logger.Fields{"workspace_id": workspaceID, "error": err})
			return
		}

		task, err := ws.GetTask(taskID)
		if err != nil {
			logger.Error("Task not found for manual execution", logger.Fields{"task_id": taskID, "error": err})
			return
		}

		if _, err := th.executeTaskWithDependencies(ws, task); err != nil {
			var blockedErr *workspace.TaskBlockedError
			if errors.As(err, &blockedErr) {
				return
			}
			logger.Error("Manual task execution failed", logger.Fields{"task_id": taskID, "error": err})
		}
	}); err != nil {
		respondTaskAdmissionError(w, err)
		return
	}

	logger.Info("Started manual execution of task", logger.Fields{"task_id": req.TaskID})

	w.WriteHeader(http.StatusAccepted)
	orihttp.WriteJSON(w, map[string]any{
		"success":        true,
		"message":        "Task execution started",
		"task_id":        req.TaskID,
		"execution_mode": foundTask.ExecutionMode,
		"step_action":    stepAction,
	})
}

func (th *TaskHandler) handleAssistTask(w http.ResponseWriter, r *http.Request) {
	release, ok := th.enterTaskRequest(w)
	if !ok {
		return
	}
	defer release()
	if r.Method != http.MethodPost {
		orihttp.MethodNotAllowed(w)
		return
	}

	pathParts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/orchestration/tasks/"), "/")
	if len(pathParts) < 2 || strings.TrimSpace(pathParts[0]) == "" {
		orihttp.BadRequest(w, "task_id is required in URL path")
		return
	}
	taskID := strings.TrimSpace(pathParts[0])

	var req struct {
		QuestionRevision string                            `json:"question_revision"`
		BlockID          string                            `json:"block_id"`
		Action           string                            `json:"action"`
		Agent            string                            `json:"agent"`
		Message          string                            `json:"message"`
		ChoiceID         string                            `json:"choice_id"`
		ChoiceLabel      string                            `json:"choice_label"`
		ChoiceNumber     string                            `json:"choice_number"`
		FieldValues      []workspace.TaskBlockedFieldValue `json:"field_values"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}

	action := strings.ToLower(strings.TrimSpace(req.Action))
	if action == "" {
		action = "continue_with_instruction"
	}

	task, ws, err := th.getTaskWithWorkspace(taskID)
	if err != nil {
		orihttp.RespondErrorWithErr(w, http.StatusNotFound, "Task not found", err)
		return
	}

	if req.QuestionRevision != "" && (workspace.QuestionRevision(*task) != req.QuestionRevision || workspace.RequireWorkspaceExecution(r.Context(), th.workspaceStore, ws.ID, false) != nil) {
		_ = orihttp.RespondError(w, http.StatusConflict, "That question changed or is read only. Open a fresh review.")
		return
	}
	if task.Context == nil {
		task.Context = map[string]any{}
	}
	humanLoop := map[string]any{}
	if existing, ok := task.Context["human_loop"].(map[string]any); ok {
		for key, value := range existing {
			humanLoop[key] = value
		}
	}

	blockID := strings.TrimSpace(req.BlockID)
	if blockID == "" {
		if existingID, ok := humanLoop["block_id"].(string); ok {
			blockID = strings.TrimSpace(existingID)
		}
	}
	if blockID == "" {
		blockID = fmt.Sprintf("blk_%d", time.Now().UnixNano())
	}

	selectedChoice := normalizeTaskAssistChoice(req.ChoiceID, req.ChoiceLabel, req.ChoiceNumber)
	fieldValues := normalizeTaskAssistFieldValues(req.FieldValues)
	history := make([]any, 0, 4)
	if existingHistory, ok := humanLoop["history"].([]any); ok {
		history = append(history, existingHistory...)
	}
	historyEntry := map[string]any{
		"at":      time.Now().UTC().Format(time.RFC3339),
		"action":  action,
		"agent":   strings.TrimSpace(req.Agent),
		"message": strings.TrimSpace(req.Message),
	}
	if selectedChoice != nil {
		historyEntry["choice_id"] = selectedChoice.ID
		historyEntry["choice_label"] = selectedChoice.Label
		historyEntry["choice_number"] = selectedChoice.Number
	}
	if len(fieldValues) > 0 {
		historyEntry["field_values"] = fieldValues
	}
	history = append(history, historyEntry)

	humanLoop["block_id"] = blockID
	humanLoop["history"] = history
	humanLoop["updated_at"] = time.Now().UTC().Format(time.RFC3339)
	humanLoop["last_action"] = action

	if selectedChoice != nil {
		humanLoop["selected_choice"] = selectedChoice
		task.Context["user_assist_choice"] = selectedChoice
	} else {
		delete(humanLoop, "selected_choice")
		delete(task.Context, "user_assist_choice")
	}

	if len(fieldValues) > 0 {
		humanLoop["field_values"] = fieldValues
		task.Context["user_assist_fields"] = fieldValues
	} else {
		delete(humanLoop, "field_values")
		delete(task.Context, "user_assist_fields")
	}

	if msg := buildUserAssistMessage(strings.TrimSpace(req.Message), selectedChoice, fieldValues); msg != "" {
		task.Context["user_assist_message"] = msg
	} else {
		delete(task.Context, "user_assist_message")
	}

	if selectedChoice != nil && selectedChoice.ID == "use_file_fallback" {
		capability, _ := humanLoop["capability_key"].(string)
		if action != "continue_with_instruction" || !blockedWorkflowOffersChoice(humanLoop["workflow_step"], selectedChoice.ID) || !task.ApproveRuntimeFileFallback(capability, blockID, time.Now().UTC()) {
			orihttp.BadRequest(w, "project-file fallback is not available for this blocked task")
			return
		}
	}

	switch action {
	case "mark_failed":
		now := time.Now()
		// "mark_failed" is a manual user override. The task can be in any
		// prior state (Pending, Assigned, WaitingForChoice, InProgress, etc.)
		// — the user is declaring it failed regardless. ForceStatus bypasses
		// the lifecycle table by design.
		task.ForceStatus(workspace.TaskStatusFailed)
		task.CompletedAt = &now
		task.Result = ""
		workspace.ApplyTaskResultMetadata(task, "")
		if msg := strings.TrimSpace(req.Message); msg != "" {
			task.Error = fmt.Sprintf("Marked as failed by user: %s", msg)
		} else {
			task.Error = "Marked as failed by user"
		}
		humanLoop["state"] = "failed"
	case "switch_agent_retry":
		agentName := strings.TrimSpace(req.Agent)
		if agentName == "" {
			orihttp.BadRequest(w, "agent is required for switch_agent_retry")
			return
		}
		task.To = agentName
		task.AssignedNodeID = resolveAssignedNodeID(ws, agentName)
		if err := task.SetStatus(workspace.TaskStatusPending); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusConflict, "cannot retry task", err)
			return
		}
		// KeepingSteps preserves the per-step plan so PrepareTaskExecutionStepsForResume
		// can pick up from the first not-yet-completed step instead of restarting.
		// The freshly built humanLoop is re-attached below the switch.
		workspace.ResetTaskRuntimeKeepingSteps(task)
		workspace.PrepareTaskExecutionStepsForResume(task)
		humanLoop["state"] = "resumed"
	case "retry", "continue_with_instruction":
		if err := task.SetStatus(workspace.TaskStatusPending); err != nil {
			orihttp.RespondErrorWithErr(w, http.StatusConflict, "cannot retry task", err)
			return
		}
		workspace.ResetTaskRuntimeKeepingSteps(task)
		workspace.PrepareTaskExecutionStepsForResume(task)
		humanLoop["state"] = "resumed"
	default:
		orihttp.BadRequest(w, "unsupported action; use retry, continue_with_instruction, switch_agent_retry, or mark_failed")
		return
	}

	task.Context["human_loop"] = humanLoop
	if err := ws.UpdateTask(*task); err != nil {
		orihttp.RespondErrorWithErr(w, http.StatusInternalServerError, "Failed to update task", err)
		return
	}
	if req.QuestionRevision != "" {
		err = workspace.CanonicalUpdate(th.workspaceStore, ws.ID, func(fresh *workspace.Workspace) error {
			if fresh.Status == workspace.StatusActive && fresh.OwnerUserID == ws.OwnerUserID {
				for _, current := range fresh.Tasks {
					if current.ID == taskID && workspace.QuestionRevision(current) == req.QuestionRevision {
						return fresh.UpdateTask(*task)
					}
				}
			}
			return errors.New("question changed")
		})
		if err != nil {
			_ = orihttp.RespondError(w, http.StatusConflict, "Could not save that answer. Open a fresh review.")
			return
		}
	} else if err := th.persistTasks(ws.ID, *task); err != nil {
		orihttp.RespondErrorWithErr(w, http.StatusInternalServerError, "Failed to save workspace", err)
		return
	}

	if th.eventBus != nil {
		if action == "mark_failed" {
			th.eventBus.Publish(workspace.NewTaskEvent(workspace.EventTaskFailed, ws.ID, task.ID, task.To, map[string]any{
				"description": task.Description,
				"error":       task.Error,
				"manual":      true,
			}))
		} else {
			th.eventBus.Publish(workspace.NewTaskEvent(workspace.EventTaskResumed, ws.ID, task.ID, task.To, map[string]any{
				"description": task.Description,
				"action":      action,
				"block_id":    blockID,
				"message":     strings.TrimSpace(req.Message),
				"agent":       task.To,
				"manual":      true,
			}))
		}

		th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "task.assist", map[string]any{
			"task_id": task.ID,
			"status":  task.Status,
			"action":  action,
		}))
	}

	if action != "mark_failed" {
		if err := th.resumeTaskExecutionAsync(ws.ID, task.ID); err != nil {
			respondTaskAdmissionError(w, err)
			return
		}
	}

	w.WriteHeader(http.StatusOK)
	orihttp.WriteJSON(w, map[string]any{
		"success": true,
		"task_id": task.ID,
		"status":  task.Status,
		"action":  action,
	})
}

func resolveAssignedNodeID(ws *workspace.Workspace, agentName string) string {
	normalizedAgent := strings.TrimSpace(agentName)
	if ws == nil || normalizedAgent == "" {
		return ""
	}
	for _, instance := range ws.AgentInstances {
		if strings.EqualFold(strings.TrimSpace(instance.Name), normalizedAgent) && strings.TrimSpace(instance.NodeID) != "" {
			return instance.NodeID
		}
	}
	return ""
}

func (th *TaskHandler) resumeTaskExecutionAsync(workspaceID, taskID string) error {
	return th.startTaskWork(func() {
		ws, err := th.workspaceStore.Get(workspaceID)
		if err != nil {
			logger.Error("Failed to load workspace for task resume", logger.Fields{"workspace_id": workspaceID, "error": err})
			return
		}

		task, err := ws.GetTask(taskID)
		if err != nil {
			logger.Error("Failed to load task for resume", logger.Fields{"task_id": taskID, "error": err})
			return
		}

		subtasks := ws.GetSubtasks(task.ID)
		if len(subtasks) > 0 {
			th.executeParentTaskSequence(workspaceID, taskID)
			return
		}

		if _, err := th.executeTaskWithDependencies(ws, task); err != nil {
			var blockedErr *workspace.TaskBlockedError
			if errors.As(err, &blockedErr) {
				return
			}
			logger.Error("Task resume failed", logger.Fields{"task_id": taskID, "error": err})
		}
	})
}

func (th *TaskHandler) executeParentTaskSequence(workspaceID, parentTaskID string) {
	ws, err := th.workspaceStore.Get(workspaceID)
	if err != nil {
		logger.Error("Failed to load workspace for task sequence", logger.Fields{"workspace_id": workspaceID, "error": err})
		return
	}

	parentTask, err := ws.GetTask(parentTaskID)
	if err != nil {
		logger.Error("Parent task not found for task sequence", logger.Fields{"task_id": parentTaskID, "error": err})
		return
	}

	if workspace.FirstTaskRecipe(parentTask) != "" {
		logger.Warn("A recipe task is not run as a sequence of its sub-tasks", logger.Fields{"task_id": parentTaskID})
		return
	}

	subtasks := ws.GetSubtasks(parentTaskID)
	if len(subtasks) == 0 {
		logger.Warn("No subtasks found for parent task sequence", logger.Fields{"task_id": parentTaskID})
		return
	}

	subtasks = sortParentSubtasks(subtasks)

	startedAt := time.Now()
	if err := parentTask.SetStatus(workspace.TaskStatusInProgress); err != nil {
		logger.Error("Parent task in_progress transition rejected", logger.Fields{"task_id": parentTask.ID, "error": err})
		return
	}
	parentTask.StartedAt = &startedAt
	parentTask.CompletedAt = nil
	parentTask.Result = ""
	workspace.ApplyTaskResultMetadata(parentTask, "")
	parentTask.Error = ""

	if err := ws.UpdateTask(*parentTask); err != nil {
		logger.Error("Failed to update parent task status", logger.Fields{"task_id": parentTaskID, "error": err})
		return
	}
	if err := th.persistTasks(ws.ID, *parentTask); err != nil {
		logger.Error("Failed to save workspace for parent task start", logger.Fields{"workspace_id": workspaceID, "error": err})
		return
	}

	if th.eventBus != nil {
		event := workspace.NewTaskEvent(workspace.EventTaskStarted, ws.ID, parentTask.ID, parentTask.To, map[string]any{
			"description": parentTask.Description,
			"manual":      true,
		})
		th.eventBus.Publish(event)
		th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-sequence-start", map[string]any{
			"task_id": parentTask.ID,
			"status":  parentTask.Status,
		}))
	}

	var lastResult string
	var execErr error
	var blockedErr *workspace.TaskBlockedError
	var blockedSubtaskID string

	if shouldUseGraphParentExecution(parentTask, subtasks) {
		lastResult, blockedSubtaskID, execErr = th.executeParentTaskGraph(ws, subtasks)
		if execErr != nil {
			errors.As(execErr, &blockedErr)
		}
	} else {
		if err := th.prepareParentSubtasksForExecution(ws, subtasks); err != nil {
			execErr = err
		}

		for _, subtaskInfo := range subtasks {
			if execErr != nil {
				break
			}

			subtask, err := ws.GetTask(subtaskInfo.ID)
			if err != nil {
				execErr = fmt.Errorf("subtask %s not found", subtaskInfo.ID)
				break
			}

			result, err := th.executeTaskWithDependencies(ws, subtask)
			if err != nil {
				if errors.As(err, &blockedErr) {
					blockedSubtaskID = subtask.ID
				}
				execErr = err
				break
			}
			lastResult = result
		}
	}

	parentTask, err = ws.GetTask(parentTaskID)
	if err != nil {
		logger.Error("Failed to reload parent task after sequence", logger.Fields{"task_id": parentTaskID, "error": err})
		return
	}

	if execErr == nil {
		subtasks = sortParentSubtasks(ws.GetSubtasks(parentTaskID))
		aggregatedResult, aggErr := aggregateParentTaskResults(parentTask, subtasks, lastResult)
		if aggErr != nil {
			execErr = fmt.Errorf("aggregate parent task results: %w", aggErr)
		} else {
			lastResult = aggregatedResult
		}
	}

	if execErr != nil {
		if blockedErr != nil {
			extra := map[string]any{}
			if blockedSubtaskID != "" {
				extra["blocked_subtask_id"] = blockedSubtaskID
			}
			if err := th.markTaskBlocked(ws, parentTask, blockedErr, true, extra); err != nil {
				logger.Error("Failed to persist blocked parent task", logger.Fields{"task_id": parentTaskID, "error": err})
			}
			return
		}

		completedAt := time.Now()
		parentTask.CompletedAt = &completedAt
		if errors.Is(execErr, context.Canceled) {
			logger.Info("Task sequence cancelled", logger.Fields{"task_id": parentTaskID})
			if err := parentTask.SetStatus(workspace.TaskStatusCancelled); err != nil {
				logger.Error("Parent task cancelled transition rejected", logger.Fields{"task_id": parentTask.ID, "error": err})
			}
			parentTask.Error = "Cancelled by user"
			parentTask.Result = ""
			workspace.ApplyTaskResultMetadata(parentTask, "")
			if th.eventBus != nil {
				th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-sequence-cancelled", map[string]any{
					"task_id": parentTask.ID,
					"status":  parentTask.Status,
				}))
			}
		} else {
			logger.Error("Task sequence failed", logger.Fields{"task_id": parentTaskID, "error": execErr})
			if err := parentTask.SetStatus(workspace.TaskStatusFailed); err != nil {
				logger.Error("Parent task failed transition rejected", logger.Fields{"task_id": parentTask.ID, "error": err})
			}
			parentTask.Error = execErr.Error()
			parentTask.Result = ""
			workspace.ApplyTaskResultMetadata(parentTask, "")

			if th.eventBus != nil {
				event := workspace.NewTaskEvent(workspace.EventTaskFailed, ws.ID, parentTask.ID, parentTask.To, map[string]any{
					"description": parentTask.Description,
					"error":       execErr.Error(),
					"manual":      true,
				})
				th.eventBus.Publish(event)
			}
		}
	} else {
		completedAt := time.Now()
		parentTask.CompletedAt = &completedAt
		logger.Info("Task sequence completed successfully", logger.Fields{"task_id": parentTaskID})
		if err := parentTask.SetStatus(workspace.TaskStatusCompleted); err != nil {
			logger.Error("Parent task completed transition rejected", logger.Fields{"task_id": parentTask.ID, "error": err})
		}
		parentTask.Result = lastResult
		workspace.ApplyTaskResultMetadata(parentTask, lastResult)
		parentTask.Error = ""

		if th.eventBus != nil {
			event := workspace.NewTaskEvent(workspace.EventTaskCompleted, ws.ID, parentTask.ID, parentTask.To, map[string]any{
				"description": parentTask.Description,
				"result":      lastResult,
				"manual":      true,
			})
			th.eventBus.Publish(event)
		}
	}

	if err := ws.UpdateTask(*parentTask); err != nil {
		logger.Error("Failed to update parent task after sequence", logger.Fields{"task_id": parentTaskID, "error": err})
		return
	}
	if err := th.persistTasks(ws.ID, *parentTask); err != nil {
		logger.Error("Failed to save workspace after task sequence", logger.Fields{"workspace_id": workspaceID, "error": err})
		return
	}

	if th.eventBus != nil {
		th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-sequence-complete", map[string]any{
			"task_id": parentTask.ID,
			"status":  parentTask.Status,
		}))
	}
}

func (th *TaskHandler) executeTaskWithDependencies(ws *workspace.Workspace, task *workspace.Task) (string, error) {
	if err := workspace.RequireWorkspaceExecution(context.Background(), th.workspaceStore, ws.ID, false); err != nil {
		return "", err
	}
	const manual = true

	if err := workspace.RequireTaskNotBacklog(task, "cannot execute task"); err != nil {
		return "", err
	}

	if task.To == "" || task.To == "unassigned" {
		return "", fmt.Errorf("task %s has no assigned agent", task.Description)
	}

	// Connection preconditions come first: a task that needs a mailbox or live
	// runtime cannot be helped by running it, so block before a Run/provider/model
	// exists. A server-recorded one-shot file fallback removes only its exact
	// live capability; every other declared capability is still checked.
	fallbackCapability := task.ApprovedRuntimeFileFallback()
	capabilitiesToCheck := task.RequiredCapabilities
	if fallbackCapability != "" {
		capabilitiesToCheck = capabilitiesWithout(task.RequiredCapabilities, fallbackCapability)
	}
	if th.capabilityGate != nil && len(capabilitiesToCheck) > 0 {
		var blocked *workspace.TaskBlockedError
		if scoped, ok := th.capabilityGate.(workspace.TaskScopedCapabilityGate); ok {
			gateTask := *task
			gateTask.RequiredCapabilities = capabilitiesToCheck
			blocked = scoped.CheckTaskCapabilitiesForTask(ws.ID, gateTask)
		} else {
			blocked = th.capabilityGate.CheckTaskCapabilities(ws.ID, capabilitiesToCheck)
		}
		if blocked != nil {
			if task.AllowsFileFallback(blocked.CapabilityKey) {
				blocked = workspace.AddFileFallbackChoice(blocked)
			}
			if err := th.markTaskBlocked(ws, task, blocked, manual, map[string]any{
				"precondition": "capability",
			}); err != nil {
				return "", err
			}
			return "", blocked
		}
	}

	var fallbackRun workspace.TaskFileFallbackRun
	if fallbackCapability != "" {
		if th.fileFallback == nil {
			blocked := fileFallbackBlocked(fallbackCapability)
			if err := th.markTaskBlocked(ws, task, blocked, manual, map[string]any{"precondition": "file_fallback"}); err != nil {
				return "", err
			}
			return "", blocked
		}
		prepared, err := th.fileFallback.PrepareTaskFileFallback(context.Background(), ws.ID, *task, fallbackCapability)
		if err != nil {
			blocked := fileFallbackBlocked(fallbackCapability)
			if saveErr := th.markTaskBlocked(ws, task, blocked, manual, map[string]any{"precondition": "file_fallback"}); saveErr != nil {
				return "", saveErr
			}
			return "", blocked
		}
		fallbackRun = prepared
		defer fallbackRun.Abort()
		task.ConsumeRuntimeFileFallbackApproval()
	}

	if len(task.InputTaskIDs) > 0 {
		logger.Info("Task has input tasks, checking if they need execution first", logger.Fields{"task_id": task.ID, "input_count": len(task.InputTaskIDs)})
		if err := th.executeInputTasksIfNeeded(ws, task); err != nil {
			logger.Error("Failed to execute input tasks", logger.Fields{"task_id": task.ID, "error": err})
			return "", err
		}
	}

	timeout := 30 * time.Minute
	if task.Timeout > 0 {
		timeout = task.Timeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	// Exclusive claim: a second concurrent start of the same Ticket is refused
	// rather than run alongside the first (FR-26). Without this, two runs
	// mutate one record at once and the first becomes uncancellable.
	if !th.registerRunningTask(task.ID, cancel) {
		cancel()
		return "", fmt.Errorf("cannot start task: %s is already running", task.ID)
	}
	defer th.unregisterRunningTask(task.ID)

	// Refuse closed work before starting: silently re-running a Ticket the
	// user marked Done or Cancelled would erase a decision they made (FR-21).
	if err := workspace.RequireTicketRunnable(task, "cannot start task"); err != nil {
		return "", err
	}
	if task.CanonicalState() != workspace.TicketStateInProgress {
		workspace.PrepareTaskExecutionStepsForResume(task)
		// Ready → In Progress through the canonical path, so the start is
		// audited with its Run id and the waiting-for-intent marker is
		// cleared by the intent that actually arrived (FR-24, FR-26, FR-27).
		if err := task.StartTicketRun(task.CurrentRunID, workspace.TicketActorUser, time.Now()); err != nil {
			return "", fmt.Errorf("cannot start task: %w", err)
		}
	}
	now := time.Now()
	if task.StartedAt == nil || task.StartedAt.IsZero() {
		task.StartedAt = &now
	}
	task.Result = ""
	workspace.ApplyTaskResultMetadata(task, "")
	task.Error = ""
	if task.Context == nil {
		task.Context = map[string]any{}
	}
	delete(task.Context, "human_loop")
	delete(task.Context, "structured_output")
	recipe := workspace.FirstTaskRecipe(task)
	if recipe != "" {
		// A recipe run that is tried again is running again: the failure of the
		// attempt before it is no longer what the task says about itself.
		delete(task.Context, workspace.TaskContextFirstTaskFailure)
		if task.Status == workspace.TaskStatusFailed || task.Status == workspace.TaskStatusTimeout || task.Status == workspace.TaskStatusPending {
			if err := task.SetStatus(workspace.TaskStatusInProgress); err != nil {
				logger.Debug("Recipe task was not moved back to in progress", logger.Fields{"task_id": task.ID, "error": err})
			}
		}
	}

	if err := ws.UpdateTask(*task); err != nil {
		return "", fmt.Errorf("failed to update task status: %w", err)
	}
	if err := th.persistTasks(ws.ID, *task); err != nil {
		return "", fmt.Errorf("failed to save workspace: %w", err)
	}

	if th.eventBus != nil {
		event := workspace.NewTaskEvent(workspace.EventTaskStarted, ws.ID, task.ID, task.To, map[string]any{
			"description": task.Description,
			"manual":      manual,
			// Distinguish work Ori chose to repeat from work the user asked for
			// again, so history reads honestly (FR 60).
			"origin": attemptOrigin(1, manual),
		})
		th.eventBus.Publish(event)
	}

	taskForExecution := *task
	if fallbackRun != nil {
		taskForExecution = fallbackRun.PreparedTask()
	}
	var inputResults []string
	if len(task.InputTaskIDs) > 0 {
		logger.Debug("Task has input task IDs", logger.Fields{"task_id": task.ID, "input_task_count": len(task.InputTaskIDs), "input_task_ids": task.InputTaskIDs})

		taskForExecution.RuntimeInputs = ws.BuildRuntimeInputs(task)

		if taskForExecution.RuntimeInputs != nil && len(taskForExecution.RuntimeInputs.TaskResults) > 0 {
			resultsMap := taskForExecution.RuntimeInputs.TaskResults
			logger.Debug("Built runtime inputs for task", logger.Fields{"task_id": task.ID, "input_result_count": len(resultsMap)})

			for _, inputTaskID := range task.InputTaskIDs {
				if result, exists := resultsMap[inputTaskID]; exists {
					inputResults = append(inputResults, result)
					preview := result
					if len(preview) > 100 {
						preview = preview[:100] + "..."
					}
					logger.Debug("- Task result", logger.Fields{"result": inputTaskID, "preview": preview})
				}
			}
		} else {
			logger.Warn("Warning: No input results found for task despite having InputTaskIDs", logger.Fields{"task_id": task.ID})
		}

		if len(inputResults) > 0 {
			originalDesc := taskForExecution.Description
			taskForExecution.Description = substituteInputPlaceholders(taskForExecution.Description, inputResults)
			if originalDesc != taskForExecution.Description {
				logger.Debug("Substituted placeholders in description", logger.Fields{})
				logger.Debug("Original", logger.Fields{"originalDesc": originalDesc})
				logger.Debug("Processed", logger.Fields{"description": taskForExecution.Description})
			}
		}
	}

	var result string
	var execErr error
	inferredExecutionSteps := workspace.InferTaskExecutionSteps(taskForExecution)
	if recipe != "" {
		// A task under a host recipe is exactly one call, made by that recipe. It
		// is not split into steps by the words in its description, not tried again
		// because of how its answer is phrased, and not retried on an error: a
		// second attempt is the user's own click.
		result, execErr = th.executeRecipeTaskOnce(ctx, task, taskForExecution)
	} else if len(task.ExecutionSteps) > 0 && len(inferredExecutionSteps) == 0 {
		if cachedResult := strings.TrimSpace(workspace.BuildTaskExecutionSummary(task)); cachedResult != "" {
			workspace.SkipPendingExecutionSteps(task)
			result = cachedResult
		} else {
			workspace.ClearTaskExecutionSteps(task)
			result, execErr = th.executeTaskIteratively(ctx, ws, task, taskForExecution, manual)
		}
	} else if shouldUseStructuredExecution(task, taskForExecution) {
		result, execErr = th.executeTaskWithStructuredSteps(ctx, ws, task, taskForExecution, manual)
	} else {
		result, execErr = th.executeTaskIteratively(ctx, ws, task, taskForExecution, manual)
	}

	if execErr == nil && fallbackRun != nil {
		if err := fallbackRun.Commit(); err != nil {
			execErr = fileFallbackBlocked(fallbackCapability)
		} else {
			result = "Completed as an explicitly confirmed project-file change; live application state was not verified.\n\n" + strings.TrimSpace(result)
		}
	}

	var awaitingErr *taskExecutionAwaitingStepError
	// StopRun cancels the run's child context, not this manual request.
	if errors.Is(ctx.Err(), context.Canceled) || (recipe == workspace.ProjectNoteRecipe && errors.Is(execErr, context.Canceled)) {
		completedAt := time.Now()
		task.CompletedAt = &completedAt
		if err := task.SetStatus(workspace.TaskStatusCancelled); err != nil {
			logger.Error("Task cancellation transition rejected", logger.Fields{"task_id": task.ID, "error": err})
		}
		task.Error = "Cancelled by user"
		startedAt := completedAt
		if task.StartedAt != nil && !task.StartedAt.IsZero() {
			startedAt = *task.StartedAt
		}
		workspace.RecordTaskExecution(task, "cancelled", task.Error, startedAt, completedAt.Sub(startedAt))
		execErr = context.Canceled
	} else if errors.As(execErr, &awaitingErr) {
		if err := ws.UpdateTask(*task); err != nil {
			return awaitingErr.Result, fmt.Errorf("failed to update waiting task: %w", err)
		}
		if err := th.persistTasks(ws.ID, *task); err != nil {
			return awaitingErr.Result, fmt.Errorf("failed to save waiting task: %w", err)
		}
		return awaitingErr.Result, nil
	}

	if task.Status != workspace.TaskStatusCancelled {
		if execErr != nil {
			var blockedErr *workspace.TaskBlockedError
			if errors.As(execErr, &blockedErr) {
				if err := th.markTaskBlocked(ws, task, blockedErr, manual, buildStructuredExecutionExtra(task)); err != nil {
					return "", fmt.Errorf("failed to persist blocked task state: %w", err)
				}
				return "", blockedErr
			}

			completedAt := time.Now()
			task.CompletedAt = &completedAt
			logger.Error("Task failed", logger.Fields{"task_id": task.ID, "execErr": execErr})
			if err := task.SetStatus(workspace.TaskStatusFailed); err != nil {
				logger.Error("Task failed transition rejected", logger.Fields{"task_id": task.ID, "error": err})
			}
			task.Error = execErr.Error()
			startedAt := completedAt
			if task.StartedAt != nil && !task.StartedAt.IsZero() {
				startedAt = *task.StartedAt
			}
			workspace.RecordTaskExecution(task, "failed", execErr.Error(), startedAt, completedAt.Sub(startedAt))
		} else {
			completedAt := time.Now()
			task.CompletedAt = &completedAt
			logger.Info("Task completed successfully", logger.Fields{"task_id": task.ID})
			// A successful Run sends the Ticket to REVIEW, never to Done —
			// acceptance is an explicit human action (FR-28, FR-29, FR-30).
			// ApplyRunOutcome is a no-op when the Ticket has already moved on,
			// so a late or duplicate callback cannot overwrite a state the
			// user chose in the meantime (FR-134).
			moved := task.ApplyRunOutcome(workspace.TicketRunResult{
				Outcome: workspace.TicketRunSucceeded,
				RunID:   task.CurrentRunID,
				Actor:   workspace.TicketActorRun,
				At:      completedAt,
			})
			if !moved {
				// Either the Ticket was not In Progress (late callback) or the
				// transition was refused. Keep the legacy projection honest for
				// compatibility consumers without touching canonical state.
				if err := task.SetStatus(workspace.TaskStatusCompleted); err != nil {
					logger.Debug("Task completed transition not applied", logger.Fields{"task_id": task.ID, "error": err})
				}
			}
			task.Result = result
			workspace.ApplyTaskResultMetadata(task, result)
			task.Error = ""
			startedAt := completedAt
			if task.StartedAt != nil && !task.StartedAt.IsZero() {
				startedAt = *task.StartedAt
			}
			workspace.RecordTaskExecution(task, "success", result, startedAt, completedAt.Sub(startedAt))

			var assistant workspace.TaskOutputSpecAssistant
			if candidate, ok := th.taskHandler.(workspace.TaskOutputSpecAssistant); ok {
				assistant = candidate
			}
			workspace.AutoStoreResultWithAssistant(ctx, ws, task, result, th.workspaceStore, assistant)
		}
	}

	if err := ws.UpdateTask(*task); err != nil {
		return result, fmt.Errorf("failed to update task: %w", err)
	}
	if err := th.persistTasks(ws.ID, *task); err != nil {
		return result, fmt.Errorf("failed to save workspace: %w", err)
	}

	if th.eventBus != nil {
		if task.Status == workspace.TaskStatusCancelled {
			th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-execution-cancelled", map[string]any{
				"task_id": task.ID,
				"status":  task.Status,
			}))
		} else if execErr != nil {
			event := workspace.NewTaskEvent(workspace.EventTaskFailed, ws.ID, task.ID, task.To, map[string]any{
				"description": task.Description,
				"error":       execErr.Error(),
				"manual":      manual,
			})
			th.eventBus.Publish(event)
		} else {
			// A Run started from the UI still produces real Farm output when the
			// task has an enabled recurring schedule, so it is classified the
			// same way a scheduled run is (city-economy FR8, FR10). manual says
			// who pressed the button; scheduled says what kind of task ran.
			event := workspace.NewTaskEvent(workspace.EventTaskCompleted, ws.ID, task.ID, task.To, map[string]any{
				"description": task.Description,
				"result":      result,
				"manual":      manual,
				"scheduled":   task.ScheduleEnabled && workspace.IsRecurringSchedule(task.Schedule),
				"run_id":      strings.TrimSpace(task.CurrentRunID),
			})
			th.eventBus.Publish(event)
		}

		th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-execution", map[string]any{
			"task_id": task.ID,
			"status":  task.Status,
		}))

		traceStartedAt := time.Now()
		if task.StartedAt != nil && !task.StartedAt.IsZero() {
			traceStartedAt = *task.StartedAt
		}
		traceCompletedAt := time.Now()
		if task.CompletedAt != nil && !task.CompletedAt.IsZero() {
			traceCompletedAt = *task.CompletedAt
		}
		workspace.RecordTaskExecutionTraceFromEventBus(task, th.eventBus, ws.ID, task.ID, traceStartedAt, traceCompletedAt)
		if len(task.ExecutionTrace) > 0 {
			if err := ws.UpdateTask(*task); err != nil {
				logger.Error("Failed to persist task execution trace", logger.Fields{"task_id": task.ID, "error": err})
			} else if err := th.persistTasks(ws.ID, *task); err != nil {
				logger.Error("Failed to save task execution trace", logger.Fields{"task_id": task.ID, "error": err})
			}
		}
	}

	return result, execErr
}

// persistTasks writes the given tasks, and nothing else, to the workspace on
// disk: it re-reads the workspace under its lock and replaces only these tasks.
// Callers keep updating the snapshot they hold too, because the rest of the run
// reads its tasks from it.
//
// It never saves that snapshot. A task run is asynchronous and long-lived: by
// the time it writes, the workspace on disk may have gained bindings, directory
// references, a Home library or settings the snapshot never had.
//   - On an ordinary workspace, writing the whole snapshot back silently erased
//     them. Downloads Janitor lost its folder grant mid-apply: the first file
//     moved, and every later one failed with "Ori could not move this file".
//   - An Assistant Home or a song in it refuses a stale write instead. The run
//     then failed, and its failure could not be recorded either, so the task
//     showed In progress forever.
func (th *TaskHandler) persistTasks(workspaceID string, tasks ...workspace.Task) error {
	return workspace.CanonicalUpdate(th.workspaceStore, workspaceID, func(fresh *workspace.Workspace) error {
		for _, task := range tasks {
			if err := fresh.MutateTask(task.ID, func(current *workspace.Task) error {
				return current.SaveExecutionSnapshot(task)
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

func (th *TaskHandler) markTaskBlocked(ws *workspace.Workspace, task *workspace.Task, blockedErr *workspace.TaskBlockedError, manual bool, extra map[string]any) error {
	if ws == nil || task == nil {
		return fmt.Errorf("workspace and task are required")
	}

	now := time.Now()
	preflightOnly := extra["precondition"] == "capability" || extra["precondition"] == "file_fallback"
	// Re-blocking an already-blocked task is a legitimate outcome: the user
	// retried before the precondition was actually repaired. The status machine
	// rejects waiting_for_choice → waiting_for_choice, so skip the transition and
	// go straight to refreshing the reason — otherwise the task would keep
	// showing the STALE block while the real one went unrecorded.
	if task.Status != workspace.TaskStatusWaitingForChoice {
		if preflightOnly {
			// Capability preflight intentionally runs before a Run starts. The
			// ordinary lifecycle reaches WaitingForChoice only from InProgress,
			// so this server-owned pre-run intervention uses the same explicit
			// override as other manual/system lifecycle decisions without first
			// manufacturing a misleading running state.
			task.ForceStatus(workspace.TaskStatusWaitingForChoice)
		} else if err := task.SetStatus(workspace.TaskStatusWaitingForChoice); err != nil {
			return fmt.Errorf("cannot mark task waiting for choice: %w", err)
		}
	}
	task.CompletedAt = nil
	task.Error = ""
	task.Result = ""
	workspace.ApplyTaskResultMetadata(task, "")
	startedAt := now
	if task.StartedAt != nil && !task.StartedAt.IsZero() {
		startedAt = *task.StartedAt
	}
	if !preflightOnly {
		workspace.RecordTaskExecution(task, "blocked", blockedExecutionSummary(blockedErr), startedAt, now.Sub(startedAt))
	}

	humanLoop := buildTaskBlockedContext(task, blockedErr, extra)
	if err := ws.UpdateTask(*task); err != nil {
		return fmt.Errorf("failed to update blocked task: %w", err)
	}
	if err := th.persistTasks(ws.ID, *task); err != nil {
		return fmt.Errorf("failed to save blocked task: %w", err)
	}

	if th.eventBus != nil {
		payload := map[string]any{
			"description": task.Description,
			"manual":      manual,
			"human_loop":  humanLoop,
			"status":      task.Status,
			"updated_at":  now.UTC().Format(time.RFC3339),
		}
		if blockedErr != nil && strings.TrimSpace(blockedErr.RawResponse) != "" {
			payload["agent_response"] = blockedErr.RawResponse
		}
		event := workspace.NewTaskEvent(workspace.EventTaskBlocked, ws.ID, task.ID, task.To, payload)
		th.eventBus.Publish(event)

		th.eventBus.Publish(workspace.NewWorkspaceEvent(workspace.EventWorkspaceUpdated, ws.ID, "manual-execution-blocked", map[string]any{
			"task_id": task.ID,
			"status":  task.Status,
		}))

		if !preflightOnly {
			workspace.RecordTaskExecutionTraceFromEventBus(task, th.eventBus, ws.ID, task.ID, startedAt, now)
		}
		if !preflightOnly && len(task.ExecutionTrace) > 0 {
			if err := ws.UpdateTask(*task); err != nil {
				logger.Error("Failed to persist blocked task execution trace", logger.Fields{"task_id": task.ID, "error": err})
			} else if err := th.persistTasks(ws.ID, *task); err != nil {
				logger.Error("Failed to save blocked task execution trace", logger.Fields{"task_id": task.ID, "error": err})
			}
		}
	}

	logger.Warn("Task blocked awaiting user assistance", logger.Fields{
		"task_id":     task.ID,
		"reason_code": blockedErrReasonCode(blockedErr),
	})

	return nil
}

func blockedErrReasonCode(blockedErr *workspace.TaskBlockedError) string {
	if blockedErr == nil {
		return "blocked"
	}
	code := strings.TrimSpace(blockedErr.ReasonCode)
	if code == "" {
		return "blocked"
	}
	return code
}

func buildTaskBlockedContext(task *workspace.Task, blockedErr *workspace.TaskBlockedError, extra map[string]any) map[string]any {
	if task.Context == nil {
		task.Context = map[string]any{}
	}

	blockID := fmt.Sprintf("blk_%d", time.Now().UnixNano())
	if existing, ok := task.Context["human_loop"].(map[string]any); ok {
		if prior, ok := existing["block_id"].(string); ok && strings.TrimSpace(prior) != "" {
			blockID = strings.TrimSpace(prior)
		}
	}

	humanLoop := map[string]any{
		"state":       "waiting_for_choice",
		"block_id":    blockID,
		"reason_code": blockedErrReasonCode(blockedErr),
		"updated_at":  time.Now().UTC().Format(time.RFC3339),
	}
	if blockedErr != nil {
		if capability := workspace.NormalizeRuntimeIdentifier(blockedErr.CapabilityKey); capability != "" {
			humanLoop["capability_key"] = capability
		}
		if reason := strings.TrimSpace(blockedErr.Reason); reason != "" {
			humanLoop["reason"] = reason
		}
		if question := strings.TrimSpace(blockedErr.Question); question != "" {
			humanLoop["question"] = question
		}
		if len(blockedErr.SuggestedActions) > 0 {
			humanLoop["suggested_actions"] = blockedErr.SuggestedActions
		}
		if raw := strings.TrimSpace(blockedErr.RawResponse); raw != "" {
			humanLoop["agent_response"] = raw
		}
		// A structured repair marks the block as repair-gated: the UI offers this
		// action instead of a Retry that would just reproduce the same block.
		if blockedErr.Repair != nil && strings.TrimSpace(blockedErr.Repair.Label) != "" {
			humanLoop["repair"] = blockedErr.Repair
		}
		if workflowStep := workspace.PrepareTaskBlockedWorkflowStep(blockedErr.WorkflowStep, blockedErrReasonCode(blockedErr)); workflowStep != nil && (len(workflowStep.Choices) > 0 || len(workflowStep.Fields) > 0) {
			humanLoop["workflow_step"] = workflowStep
		}
	}
	for key, value := range extra {
		humanLoop[key] = value
	}

	task.Context["human_loop"] = humanLoop
	return humanLoop
}

func blockedWorkflowOffersChoice(raw any, choiceID string) bool {
	choiceID = strings.TrimSpace(choiceID)
	if choiceID == "" {
		return false
	}
	switch step := raw.(type) {
	case *workspace.TaskBlockedWorkflowStep:
		if step == nil {
			return false
		}
		for _, choice := range step.Choices {
			if strings.TrimSpace(choice.ID) == choiceID {
				return true
			}
		}
	case workspace.TaskBlockedWorkflowStep:
		return blockedWorkflowOffersChoice(&step, choiceID)
	case map[string]any:
		choices, _ := step["choices"].([]any)
		for _, candidate := range choices {
			choice, _ := candidate.(map[string]any)
			id, _ := choice["id"].(string)
			if strings.TrimSpace(id) == choiceID {
				return true
			}
		}
	}
	return false
}

func normalizeTaskAssistChoice(choiceID, choiceLabel, choiceNumber string) *workspace.TaskBlockedChoice {
	id := strings.TrimSpace(choiceID)
	label := cleanBlockedChoiceText(choiceLabel)
	number := strings.TrimSpace(choiceNumber)
	if id == "" && label == "" {
		return nil
	}
	if label == "" {
		label = id
	}
	if id == "" {
		id = buildBlockedChoiceID(number, label)
	}
	return &workspace.TaskBlockedChoice{
		ID:     id,
		Label:  label,
		Number: number,
	}
}

func normalizeTaskAssistFieldValues(values []workspace.TaskBlockedFieldValue) []workspace.TaskBlockedFieldValue {
	if len(values) == 0 {
		return nil
	}

	normalized := make([]workspace.TaskBlockedFieldValue, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, item := range values {
		id := strings.TrimSpace(item.ID)
		label := strings.TrimSpace(item.Label)
		value := strings.TrimSpace(item.Value)
		if id == "" && label == "" {
			continue
		}
		if value == "" {
			continue
		}
		if id == "" {
			id = fmt.Sprintf("field_%d", len(normalized)+1)
		}
		key := strings.ToLower(id)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		if label == "" {
			label = id
		}
		normalized = append(normalized, workspace.TaskBlockedFieldValue{
			ID:    id,
			Label: label,
			Value: value,
		})
	}
	if len(normalized) == 0 {
		return nil
	}
	return normalized
}

func buildUserAssistMessage(message string, selectedChoice *workspace.TaskBlockedChoice, fieldValues []workspace.TaskBlockedFieldValue) string {
	trimmedMessage := strings.TrimSpace(message)
	parts := make([]string, 0, 3)

	if selectedChoice != nil {
		selectedLabel := cleanBlockedChoiceText(selectedChoice.Label)
		if selectedLabel == "" {
			selectedLabel = strings.TrimSpace(selectedChoice.ID)
		}
		if selectedLabel != "" {
			parts = append(parts, fmt.Sprintf("Selected next step: %s.", selectedLabel))
		}
	}

	if len(fieldValues) > 0 {
		lines := make([]string, 0, len(fieldValues)+1)
		lines = append(lines, "Provided details:")
		for _, field := range fieldValues {
			label := cleanBlockedChoiceText(field.Label)
			if label == "" {
				label = strings.TrimSpace(field.ID)
			}
			value := strings.TrimSpace(field.Value)
			if label == "" || value == "" {
				continue
			}
			lines = append(lines, fmt.Sprintf("- %s: %s", label, value))
		}
		if len(lines) > 1 {
			parts = append(parts, strings.Join(lines, "\n"))
		}
	}

	if trimmedMessage != "" {
		prefix := "Additional guidance: "
		if len(parts) == 0 {
			prefix = ""
		}
		parts = append(parts, fmt.Sprintf("%s%s", prefix, trimmedMessage))
	}

	return strings.TrimSpace(strings.Join(parts, "\n"))
}

func (th *TaskHandler) executeTaskIteratively(ctx context.Context, ws *workspace.Workspace, persistedTask *workspace.Task, taskForExecution workspace.Task, manual bool) (string, error) {
	// A task under a host recipe is one call, whoever asks for it. It has no
	// attempts to spend: the loop below reads an answer's wording to decide the
	// model "needs input" and runs it again.
	if workspace.FirstTaskRecipe(persistedTask) != "" {
		return th.executeRecipeTaskOnce(ctx, persistedTask, taskForExecution)
	}
	maxAttempts := resolveTaskExecutionAttempts(persistedTask)
	retryPolicy := llm.DefaultRetryPolicy()
	baseContext := cloneTaskContext(taskForExecution.Context)
	attemptHistory := make([]map[string]any, 0, maxAttempts)
	ctx = workspace.WithTaskPictureBudget(ctx, taskForExecution.ID)

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if errors.Is(ctx.Err(), context.Canceled) {
			return "", context.Canceled
		}

		currentTask := taskForExecution
		currentTask.Context = cloneTaskContext(baseContext)
		currentTask.OutputSpec = workspace.SnapshotTaskOutputSpec(currentTask.OutputSpec)
		if currentTask.OutputSpec != nil {
			currentTask.OutputSchema = currentTask.OutputSpec.Schema
			currentTask.OutputContract = currentTask.OutputSpec.Contract
		}
		applyIterationContext(&currentTask, attempt, maxAttempts, attemptHistory)

		if attempt > 1 && th.eventBus != nil {
			th.eventBus.Publish(workspace.NewTaskEvent(workspace.EventTaskThinking, ws.ID, persistedTask.ID, persistedTask.To, map[string]any{
				"message":      fmt.Sprintf("Retrying task autonomously (%d/%d)...", attempt, maxAttempts),
				"attempt":      attempt,
				"max_attempts": maxAttempts,
				"manual":       manual,
				"origin":       attemptOriginAutomatic,
			}))
		}

		attemptStartedAt := time.Now().UTC()
		taskRun, execErr := workspace.ExecuteTaskWithRunMetadata(ctx, th.taskHandler, currentTask.To, currentTask)
		result := taskRun.Result
		if taskRun.RunID != "" {
			persistedTask.CurrentRunID = taskRun.RunID
			currentTask.CurrentRunID = taskRun.RunID
		}
		attemptCompletedAt := time.Now().UTC()
		if errors.Is(ctx.Err(), context.Canceled) {
			return "", context.Canceled
		}
		if execErr != nil {
			var blockedErr *workspace.TaskBlockedError
			if errors.As(execErr, &blockedErr) {
				attemptHistory = append(attemptHistory, map[string]any{
					"attempt":    attempt,
					"outcome":    "blocked",
					"summary":    summarizeExecutionText(blockedErr.Error()),
					"created_at": time.Now().UTC().Format(time.RFC3339),
				})
				recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "blocked")
				return "", blockedErr
			}

			// Classify before deciding anything. A deterministic failure gets no
			// automatic retry however much budget remains, and an attempt that
			// already mutated something is never replayed automatically (FR 46-55).
			evidence := th.collectTaskExecutionEvidence(ws.ID, persistedTask.ID, attemptStartedAt, attemptCompletedAt)
			verdict := decideRetry(retryPolicy, execErr, attempt, remainingDeadline(ctx), evidence)
			logRetryDecision(persistedTask.ID, attempt, attemptOrigin(attempt, manual), verdict)

			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"origin":     attemptOrigin(attempt, manual),
				"outcome":    "error",
				"category":   string(verdict.Category),
				"summary":    summarizeExecutionText(execErr.Error()),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})

			if verdict.Retry && attempt < maxAttempts {
				if !waitBeforeRetry(ctx, verdict.Delay) {
					return "", context.Canceled
				}
				continue
			}

			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, verdict.ReasonCode)
			return "", &workspace.TaskBlockedError{
				ReasonCode:       verdict.ReasonCode,
				Reason:           verdict.Reason,
				Question:         verdict.Reason,
				SuggestedActions: retrySuggestedActions(verdict),
				Repair:           verdict.Action,
				RawResponse:      execErr.Error(),
			}
		}

		if responseNeedsUserInput(result) {
			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"outcome":    "needs_input",
				"summary":    summarizeExecutionText(result),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})
			if attempt < maxAttempts {
				continue
			}

			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "needs_user_confirmation")
			return "", &workspace.TaskBlockedError{
				ReasonCode: "needs_user_confirmation",
				Reason:     fmt.Sprintf("Ticket still needs confirmation after %d autonomous attempts", maxAttempts),
				Question:   extractClarificationQuestion(result),
				SuggestedActions: []string{
					"continue_with_instruction",
					"retry",
					"switch_agent_retry",
					"mark_failed",
				},
				RawResponse:  result,
				WorkflowStep: extractClarificationWorkflowStep(result),
			}
		}

		if blockedErr := classifyToolAccessBlockedResponse(result); blockedErr != nil {
			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"outcome":    "blocked",
				"summary":    summarizeExecutionText(result),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})
			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "blocked")
			return "", blockedErr
		}

		if blockedErr := classifyInvalidTaskCompletionResponse(currentTask, result); blockedErr != nil {
			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"outcome":    "invalid_result",
				"summary":    summarizeExecutionText(blockedErr.Reason),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})
			if attempt < maxAttempts {
				continue
			}

			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "invalid_result")
			return "", blockedErr
		}

		evidence := th.collectTaskExecutionEvidence(ws.ID, persistedTask.ID, attemptStartedAt, attemptCompletedAt)
		if blockedErr := classifyFilesystemListingVerificationFailure(currentTask, result, evidence); blockedErr != nil {
			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"outcome":    "unverified",
				"summary":    summarizeExecutionText(blockedErr.Reason),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})
			if attempt < maxAttempts {
				continue
			}

			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "blocked")
			return "", blockedErr
		}
		if blockedErr := classifyFilesystemListingIncompleteResponse(currentTask, result, evidence); blockedErr != nil {
			attemptHistory = append(attemptHistory, map[string]any{
				"attempt":    attempt,
				"outcome":    "incomplete",
				"summary":    summarizeExecutionText(blockedErr.Reason),
				"created_at": time.Now().UTC().Format(time.RFC3339),
			})
			if attempt < maxAttempts {
				continue
			}

			recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "blocked")
			return "", blockedErr
		}

		if currentTask.OutputSpec == nil {
			parsedStructuredOutput, validationErr := workspace.ValidateTaskStructuredOutput(currentTask.OutputSchema, result)
			if validationErr != nil {
				if persistedTask.Context != nil {
					delete(persistedTask.Context, "structured_output")
				}
				attemptHistory = append(attemptHistory, map[string]any{
					"attempt":    attempt,
					"outcome":    "invalid_structured_output",
					"summary":    summarizeExecutionText(validationErr.Error()),
					"created_at": time.Now().UTC().Format(time.RFC3339),
				})
				if attempt < maxAttempts {
					continue
				}

				recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "structured_output_invalid")
				return "", &workspace.TaskBlockedError{
					ReasonCode: "structured_output_invalid",
					Reason:     fmt.Sprintf("Ticket did not return valid structured output after %d attempts", maxAttempts),
					Question:   "The ticket result did not match the required JSON schema. Should I retry, revise the schema, or continue with your guidance?",
					SuggestedActions: []string{
						"continue_with_instruction",
						"retry",
						"mark_failed",
					},
					RawResponse: result,
				}
			}
			if parsedStructuredOutput != nil {
				if persistedTask.Context == nil {
					persistedTask.Context = map[string]any{}
				}
				persistedTask.Context["structured_output"] = parsedStructuredOutput
			} else if persistedTask.Context != nil {
				delete(persistedTask.Context, "structured_output")
			}
		}

		attemptHistory = append(attemptHistory, map[string]any{
			"attempt":    attempt,
			"outcome":    "success",
			"summary":    summarizeExecutionText(result),
			"created_at": time.Now().UTC().Format(time.RFC3339),
		})
		recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "success")
		return result, nil
	}

	recordIterationHistory(persistedTask, maxAttempts, attemptHistory, "retry_exhausted")
	return "", &workspace.TaskBlockedError{
		ReasonCode: "retry_exhausted",
		Reason:     fmt.Sprintf("Ticket failed after %d attempts", maxAttempts),
		Question:   "I could not complete this ticket autonomously. Should I retry, switch agents, or continue with your guidance?",
		SuggestedActions: []string{
			"continue_with_instruction",
			"retry",
			"switch_agent_retry",
			"mark_failed",
		},
	}
}

func cloneTaskContext(src map[string]any) map[string]any {
	if len(src) == 0 {
		return map[string]any{}
	}
	cloned := make(map[string]any, len(src))
	for key, value := range src {
		cloned[key] = value
	}
	return cloned
}

func resolveTaskExecutionAttempts(task *workspace.Task) int {
	attempts := defaultTaskExecutionAttempts
	if task == nil || task.Context == nil {
		return attempts
	}

	keys := []string{"max_iterations", "max_attempts", "retry_attempts", "execution_max_attempts"}
	for _, key := range keys {
		raw, ok := task.Context[key]
		if !ok {
			continue
		}
		if parsed, ok := parsePositiveInt(raw); ok {
			attempts = parsed
			break
		}
	}

	if attempts < 1 {
		attempts = 1
	}
	if attempts > maxTaskExecutionAttempts {
		attempts = maxTaskExecutionAttempts
	}
	return attempts
}

func parsePositiveInt(raw any) (int, bool) {
	switch value := raw.(type) {
	case int:
		if value > 0 {
			return value, true
		}
	case int8:
		if value > 0 {
			return int(value), true
		}
	case int16:
		if value > 0 {
			return int(value), true
		}
	case int32:
		if value > 0 {
			return int(value), true
		}
	case int64:
		if value > 0 {
			return int(value), true
		}
	case uint:
		if value > 0 {
			return int(value), true
		}
	case uint8:
		if value > 0 {
			return int(value), true
		}
	case uint16:
		if value > 0 {
			return int(value), true
		}
	case uint32:
		if value > 0 {
			return int(value), true
		}
	case uint64:
		if value > 0 {
			return int(value), true
		}
	case float64:
		if value > 0 {
			return int(value), true
		}
	case float32:
		if value > 0 {
			return int(value), true
		}
	case string:
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return 0, false
		}
		if parsed, err := strconv.Atoi(trimmed); err == nil && parsed > 0 {
			return parsed, true
		}
	}
	return 0, false
}

func applyIterationContext(task *workspace.Task, attempt, maxAttempts int, history []map[string]any) {
	if task == nil {
		return
	}
	if task.Context == nil {
		task.Context = map[string]any{}
	}

	task.Context["execution_attempt"] = attempt
	task.Context["execution_max_attempts"] = maxAttempts

	if len(history) == 0 {
		return
	}

	last := history[len(history)-1]
	previousOutcome, _ := last["outcome"].(string)
	previousSummary, _ := last["summary"].(string)

	task.Context["execution_previous_attempts"] = history
	task.Context["execution_retry_guidance"] = buildRetryGuidance(task, previousOutcome)
	if strings.TrimSpace(previousSummary) != "" {
		task.Context["execution_previous_summary"] = previousSummary
	}
}

func buildRetryGuidance(task *workspace.Task, previousOutcome string) string {
	trimmedOutcome := strings.TrimSpace(previousOutcome)
	if trimmedOutcome == "invalid_structured_output" {
		return "Previous attempt returned output that did not match the required JSON schema. Return ONLY a valid JSON object matching the required fields and types. Do not include markdown fences, commentary, or extra text before or after the JSON."
	}
	if task != nil && (trimmedOutcome == "unverified" || trimmedOutcome == "incomplete") && workspace.IsReadOnlyFilesystemListingIntent(task.Description) {
		task.Context["execution_require_filesystem_verification"] = true
		task.Context["execution_required_filesystem_tools"] = []string{
			"list_directory",
			"list_directory_with_sizes",
			"search_files",
			"get_file_info",
			"read_file",
		}
		if trimmedOutcome == "incomplete" {
			return "Previous attempt did not return the requested file list. The user already asked for the list, so do not ask a follow-up question or offer to provide it later. If you locate the named folder inside a parent directory, call a filesystem tool on that folder itself and return its contents directly. Use a filesystem tool to verify the folder contents if needed, then answer directly with the actual verified file list or state clearly that the folder is empty."
		}
		return "Previous attempt returned an unverified filesystem listing. You must use a filesystem tool to verify the folder contents before answering. If you locate the named folder inside a parent directory, call a filesystem tool on that folder itself instead of stopping at the parent listing. Do not answer from the workspace snapshot, prior summaries, or assumptions alone. Call a filesystem verification tool first, then return only the verified file list."
	}
	if task != nil && (trimmedOutcome == "invalid_result" || trimmedOutcome == "needs_input") && taskLooksForFreshPublicInformation(task.Description) {
		return "Previous attempt did not produce a valid final answer for this public-information task. Do not ask the user what to do next unless all reasonable public sources are truly blocked. Use web_search first instead of guessing direct source URLs. If search results are empty, broaden the query, remove site-specific filters, and try multiple public sources instead of stopping. Verify that any fetched source page matches the requested location before using it. If a source says no locations found or shows a different city/ZIP, discard it and search for another source. Do not return raw Tool Results; synthesize a concise answer with source names or URLs."
	}

	return fmt.Sprintf(
		"Previous attempt was '%s'. Continue autonomously with reasonable assumptions and provide a concrete best-effort result. Only ask for user confirmation if absolutely necessary.",
		trimmedOutcome,
	)
}

func recordIterationHistory(task *workspace.Task, maxAttempts int, history []map[string]any, finalOutcome string) {
	if task == nil {
		return
	}
	if task.Context == nil {
		task.Context = map[string]any{}
	}

	task.Context["execution_retry"] = map[string]any{
		"max_attempts":  maxAttempts,
		"attempts_used": len(history),
		"final_outcome": strings.TrimSpace(finalOutcome),
		"updated_at":    time.Now().UTC().Format(time.RFC3339),
		"history":       history,
	}
}

func summarizeExecutionText(value string) string {
	trimmed := strings.TrimSpace(value)
	if len(trimmed) <= 260 {
		return trimmed
	}
	return strings.TrimSpace(trimmed[:260]) + "..."
}

type taskExecutionEvidence struct {
	SuccessfulToolNames               []string
	SuccessfulFilesystemReadToolNames []string
	// Attempts records EVERY observed tool call — successful or not — with its
	// replay-relevant side-effect classification. Unlike the two lists above,
	// which answer "did the agent verify its claim?", this answers "is it safe to
	// simply run this again?" (FR 55).
	Attempts []workspace.ToolAttempt
}

// askedAboutPictures reports whether the attempt asked to look at pictures in a
// linked folder, refused or not. "What is in the photo" reads like a request
// for a folder listing, but its answer is not one.
func (e taskExecutionEvidence) askedAboutPictures() bool {
	for _, attempt := range e.Attempts {
		if attempt.Name == "workspace_directory_look_at_pictures" {
			return true
		}
	}
	return false
}

// replaySafety is the verdict on whether this attempt may be repeated.
func (e taskExecutionEvidence) replaySafety() workspace.ReplaySafety {
	return workspace.TaskAttemptEvidence{Attempts: e.Attempts}.EvaluateReplaySafety()
}

func (th *TaskHandler) collectTaskExecutionEvidence(workspaceID, taskID string, startedAt, completedAt time.Time) taskExecutionEvidence {
	if th == nil || th.eventBus == nil || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(taskID) == "" {
		return taskExecutionEvidence{}
	}

	events := th.eventBus.GetHistory(func(event workspace.Event) bool {
		if event.Type != workspace.EventTaskToolResult || event.WorkspaceID != workspaceID {
			return false
		}
		if !startedAt.IsZero() && event.Timestamp.Before(startedAt) {
			return false
		}
		if !completedAt.IsZero() && event.Timestamp.After(completedAt) {
			return false
		}
		return eventDataString(event.Data, "task_id") == taskID
	}, 256)

	evidence := taskExecutionEvidence{
		SuccessfulToolNames:               make([]string, 0, len(events)),
		SuccessfulFilesystemReadToolNames: make([]string, 0, len(events)),
		Attempts:                          make([]workspace.ToolAttempt, 0, len(events)),
	}

	seenTools := make(map[string]struct{}, len(events))
	seenFilesystemTools := make(map[string]struct{}, len(events))
	seenAttempts := make(map[string]int, len(events))
	for _, event := range events {
		succeeded := eventDataBool(event.Data, "success")
		// Record the attempt BEFORE the success filter: a mutating call that
		// failed partway through is exactly the ambiguous case replay safety has
		// to see. Recording only successes would make it invisible.
		if attemptName := strings.ToLower(strings.TrimSpace(eventDataString(event.Data, "tool_name"))); attemptName != "" {
			if idx, seen := seenAttempts[attemptName]; seen {
				// One completion is enough to mark the tool as having completed.
				evidence.Attempts[idx].Completed = evidence.Attempts[idx].Completed || succeeded
			} else {
				seenAttempts[attemptName] = len(evidence.Attempts)
				evidence.Attempts = append(evidence.Attempts, workspace.ToolAttempt{
					Name:      attemptName,
					Class:     workspace.ClassifyToolSideEffect(attemptName, toolSideEffectFromEvent(event)),
					Completed: succeeded,
				})
			}
		}

		if !succeeded {
			continue
		}

		toolName := strings.ToLower(strings.TrimSpace(eventDataString(event.Data, "tool_name")))
		if toolName == "" {
			continue
		}
		if _, ok := seenTools[toolName]; !ok {
			seenTools[toolName] = struct{}{}
			evidence.SuccessfulToolNames = append(evidence.SuccessfulToolNames, toolName)
		}
		if isFilesystemReadVerificationTool(toolName) {
			if _, ok := seenFilesystemTools[toolName]; !ok {
				seenFilesystemTools[toolName] = struct{}{}
				evidence.SuccessfulFilesystemReadToolNames = append(evidence.SuccessfulFilesystemReadToolNames, toolName)
			}
		}
	}

	sort.Strings(evidence.SuccessfulToolNames)
	sort.Strings(evidence.SuccessfulFilesystemReadToolNames)
	sort.Slice(evidence.Attempts, func(i, j int) bool {
		return evidence.Attempts[i].Name < evidence.Attempts[j].Name
	})
	return evidence
}

// toolSideEffectFromEvent reads the side-effect classification the tool runtime
// published on the event, when it published one. An event without it falls back
// to name-based classification, which fails closed on anything unrecognized.
func toolSideEffectFromEvent(event workspace.Event) workspace.SideEffect {
	return workspace.SideEffect(strings.ToLower(strings.TrimSpace(eventDataString(event.Data, "side_effect"))))
}

func eventDataString(data map[string]any, key string) string {
	if len(data) == 0 {
		return ""
	}
	value, ok := data[key]
	if !ok {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	default:
		return strings.TrimSpace(fmt.Sprint(typed))
	}
}

func eventDataBool(data map[string]any, key string) bool {
	if len(data) == 0 {
		return false
	}
	value, ok := data[key]
	if !ok {
		return false
	}
	switch typed := value.(type) {
	case bool:
		return typed
	case string:
		return strings.EqualFold(strings.TrimSpace(typed), "true")
	default:
		return false
	}
}

func extractClarificationQuestions(result string) []string {
	normalized := strings.Join(strings.Fields(strings.TrimSpace(result)), " ")
	if normalized == "" {
		return nil
	}

	rawParts := strings.Split(normalized, "?")
	if len(rawParts) < 2 {
		return nil
	}

	questions := make([]string, 0, len(rawParts)-1)
	seen := make(map[string]struct{}, len(rawParts)-1)
	for _, part := range rawParts[:len(rawParts)-1] {
		question := strings.TrimSpace(strings.Trim(part, " \t\r\n-*"))
		if len(question) < 5 || len(question) > 220 {
			continue
		}

		key := strings.ToLower(question)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		questions = append(questions, question+"?")
	}

	return questions
}

func buildClarificationField(question string, index int) (workspace.TaskBlockedField, bool) {
	cleanedQuestion := strings.TrimSpace(strings.TrimSuffix(question, "?"))
	cleanedQuestion = cleanBlockedChoiceText(cleanedQuestion)
	if cleanedQuestion == "" {
		return workspace.TaskBlockedField{}, false
	}

	lower := strings.ToLower(cleanedQuestion)
	field := workspace.TaskBlockedField{
		ID:          fmt.Sprintf("field_%d", index+1),
		Label:       cleanedQuestion,
		Description: strings.TrimSpace(question),
		Type:        "text",
		Required:    true,
	}

	switch {
	case strings.Contains(lower, "freestanding") && (strings.Contains(lower, "wall-mounted") || strings.Contains(lower, "wall mounted")):
		field.ID = "mounting_type"
		field.Label = "Mounting type"
		field.Type = "select"
		field.Options = []workspace.TaskBlockedFieldOption{
			{Value: "freestanding", Label: "Freestanding"},
			{Value: "wall-mounted", Label: "Wall-mounted"},
		}
	case strings.Contains(lower, "specific room") || strings.Contains(lower, "which room") || strings.Contains(lower, "what room") || strings.Contains(lower, " room"):
		field.ID = "room"
		field.Label = "Room"
		field.Placeholder = extractClarificationPlaceholder(question, "Bathroom, kitchen, living room")
	case strings.Contains(lower, "tools"):
		field.ID = "available_tools"
		field.Label = "Available tools"
		field.Type = "textarea"
		field.Placeholder = extractClarificationPlaceholder(question, "Saw, drill, square")
	case strings.Contains(lower, "how many") && strings.Contains(lower, "shel"):
		field.ID = "shelf_count"
		field.Label = "Shelf count"
		field.Type = "number"
		field.Placeholder = "3"
	case strings.Contains(lower, "material"):
		field.ID = "material"
		field.Label = "Material"
		field.Placeholder = extractClarificationPlaceholder(question, "Plywood, pine, MDF")
	case strings.Contains(lower, "what's it holding") || strings.Contains(lower, "what is it holding") || strings.Contains(lower, "what will it hold"):
		field.ID = "intended_load"
		field.Label = "What it will hold"
		field.Placeholder = "Books, decor, kitchen items"
	default:
		if options := extractClarificationSelectOptions(cleanedQuestion); len(options) >= 2 {
			field.Type = "select"
			field.Options = options
			field.Label = "Select an option"
		}
	}

	return field, true
}

func extractClarificationPlaceholder(question, fallback string) string {
	start := strings.Index(question, "(")
	end := strings.Index(question, ")")
	if start >= 0 && end > start+1 {
		return strings.TrimSpace(question[start+1 : end])
	}
	return fallback
}

func extractClarificationSelectOptions(question string) []workspace.TaskBlockedFieldOption {
	if strings.Count(strings.ToLower(question), " or ") != 1 {
		return nil
	}

	lower := strings.ToLower(question)
	parts := strings.SplitN(lower, " or ", 2)
	if len(parts) != 2 {
		return nil
	}

	left := cleanBlockedChoiceText(parts[0])
	right := cleanBlockedChoiceText(parts[1])
	if left == "" || right == "" {
		return nil
	}
	if strings.Contains(left, "should i") || strings.Contains(left, "want me to") {
		return nil
	}

	return []workspace.TaskBlockedFieldOption{
		{Value: strings.ReplaceAll(left, " ", "_"), Label: left},
		{Value: strings.ReplaceAll(right, " ", "_"), Label: right},
	}
}

func fieldHasExplicitOptions(field workspace.TaskBlockedField) bool {
	return field.Type == "select" && len(field.Options) > 0
}

func cleanBlockedChoiceText(value string) string {
	cleaned := strings.TrimSpace(value)
	cleaned = blockedMarkdownLinkPattern.ReplaceAllString(cleaned, "$1")
	cleaned = strings.NewReplacer("**", "", "__", "", "`", "", "*", "", "_", "", "#", "", ">", "").Replace(cleaned)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	cleaned = strings.Trim(cleaned, " \t\r\n,;:.!?")
	return cleaned
}

func buildBlockedChoiceID(number, label string) string {
	normalized := normalizeBlockedChoiceToken(label)
	if normalized == "" {
		normalized = "choice"
	}
	if trimmedNumber := strings.TrimSpace(number); trimmedNumber != "" {
		return fmt.Sprintf("choice-%s-%s", trimmedNumber, normalized)
	}
	return "choice-" + normalized
}

func normalizeBlockedChoiceToken(value string) string {
	cleaned := strings.ToLower(cleanBlockedChoiceText(value))
	var builder strings.Builder
	lastHyphen := false
	for _, r := range cleaned {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if isAlphaNum {
			builder.WriteRune(r)
			lastHyphen = false
			continue
		}
		if builder.Len() == 0 || lastHyphen {
			continue
		}
		builder.WriteRune('-')
		lastHyphen = true
	}
	return strings.Trim(builder.String(), "-")
}

// executeInputTasksIfNeeded recursively executes any pending/unassigned input tasks
// before executing the main task. This ensures fresh results for all inputs.
func (th *TaskHandler) executeInputTasksIfNeeded(ws *workspace.Workspace, task *workspace.Task) error {
	if len(task.InputTaskIDs) == 0 {
		return nil
	}
	// A task under a host recipe starts nothing else. Its recipe is given what
	// the host collects, not other tasks' results, so running its inputs would
	// only spend other agents' tools and tokens on a click that asked for none.
	if workspace.FirstTaskRecipe(task) != "" {
		logger.Info("Recipe task has input tasks; none is run for it", logger.Fields{"task_id": task.ID, "input_count": len(task.InputTaskIDs)})
		return nil
	}

	logger.Info("Checking input tasks for execution", logger.Fields{"task_id": task.ID, "input_count": len(task.InputTaskIDs)})

	for _, inputTaskID := range task.InputTaskIDs {
		inputTask, err := ws.GetTask(inputTaskID)
		if err != nil {
			logger.Warn("Input task not found, skipping", logger.Fields{"input_task_id": inputTaskID})
			continue
		}

		// A task under a host recipe runs when the user starts it and at no other
		// time. Another task that lists it as an input does not start it; one
		// that is finished is used like any other finished input.
		if workspace.FirstTaskRecipe(inputTask) != "" && inputTask.Status != workspace.TaskStatusCompleted {
			return fmt.Errorf("cannot auto-execute input task %s: it is a first assessment, which runs only when you start it yourself", inputTaskID)
		}

		// A Backlog input task must be promoted before it can be auto-executed
		// as a dependency (FR7-8) — reject explicitly rather than letting the
		// SetStatus(InProgress) call below fail with an opaque transition error.
		if err := workspace.RequireTaskNotBacklog(inputTask, fmt.Sprintf("cannot auto-execute input task %s", inputTaskID)); err != nil {
			return err
		}

		// Check if input task needs execution
		needsExecution := inputTask.Status == workspace.TaskStatusPending ||
			inputTask.Status == "" ||
			inputTask.To == "unassigned" ||
			inputTask.To == "" ||
			inputTask.Status == workspace.TaskStatusFailed

		if !needsExecution {
			logger.Debug("Input task already completed, skipping", logger.Fields{"input_task_id": inputTaskID, "status": inputTask.Status})
			continue
		}

		logger.Info("Auto-executing input task", logger.Fields{"input_task_id": inputTaskID, "description": inputTask.Description})

		// Recursively execute this input task's inputs first
		if err := th.executeInputTasksIfNeeded(ws, inputTask); err != nil {
			return fmt.Errorf("failed to execute nested input task %s: %w", inputTaskID, err)
		}

		// Auto-assign unassigned input tasks to the parent task's agent
		if inputTask.To == "unassigned" || inputTask.To == "" {
			if task.To == "unassigned" || task.To == "" {
				logger.Error("Cannot auto-execute input task: both input and parent are unassigned", logger.Fields{"input_task_id": inputTaskID})
				return fmt.Errorf("input task %s is unassigned and parent task has no agent to inherit", inputTaskID)
			}

			logger.Info("Auto-assigning input task to parent's agent", logger.Fields{
				"input_task_id": inputTaskID,
				"agent":         task.To,
				"assigned_node": task.AssignedNodeID,
			})

			inputTask.To = task.To
			inputTask.AssignedNodeID = task.AssignedNodeID
			if err := inputTask.SetStatus(workspace.TaskStatusPending); err != nil {
				return fmt.Errorf("cannot auto-assign input task to pending: %w", err)
			}

			// Save the assignment
			if err := ws.UpdateTask(*inputTask); err != nil {
				return fmt.Errorf("failed to auto-assign input task: %w", err)
			}
			if err := th.persistTasks(ws.ID, *inputTask); err != nil {
				return fmt.Errorf("failed to save workspace after auto-assignment: %w", err)
			}
		}

		// Execute the input task synchronously with a timeout
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()

		// Update status to in_progress
		if err := inputTask.SetStatus(workspace.TaskStatusInProgress); err != nil {
			return fmt.Errorf("cannot start input task: %w", err)
		}
		now := time.Now()
		inputTask.StartedAt = &now

		if err := ws.UpdateTask(*inputTask); err != nil {
			return fmt.Errorf("failed to update input task status: %w", err)
		}
		if err := th.persistTasks(ws.ID, *inputTask); err != nil {
			return fmt.Errorf("failed to save workspace: %w", err)
		}

		// Build runtime inputs for this execution. Persisted Context is left
		// alone — runtime data lives in inputTask.RuntimeInputs.
		if len(inputTask.InputTaskIDs) > 0 {
			inputTask.RuntimeInputs = ws.BuildRuntimeInputs(inputTask)
		}

		// Execute the task (iterative best-effort)
		logger.Debug("Executing input task", logger.Fields{"input_task_id": inputTaskID, "agent": inputTask.To})
		result, err := th.executeTaskIteratively(ctx, ws, inputTask, *inputTask, false)

		// Update task with result
		completed := time.Now()
		inputTask.CompletedAt = &completed

		if err != nil {
			logger.Error("Input task execution failed", logger.Fields{"input_task_id": inputTaskID, "error": err})
			if statusErr := inputTask.SetStatus(workspace.TaskStatusFailed); statusErr != nil {
				logger.Error("Input task failed transition rejected", logger.Fields{"input_task_id": inputTaskID, "error": statusErr})
			}
			inputTask.Error = err.Error()
		} else {
			logger.Info("Input task completed successfully", logger.Fields{"input_task_id": inputTaskID})
			if statusErr := inputTask.SetStatus(workspace.TaskStatusCompleted); statusErr != nil {
				logger.Error("Input task completed transition rejected", logger.Fields{"input_task_id": inputTaskID, "error": statusErr})
			}
			inputTask.Result = result
			workspace.ApplyTaskResultMetadata(inputTask, result)
		}

		// Save updated task
		if err := ws.UpdateTask(*inputTask); err != nil {
			return fmt.Errorf("failed to save input task result: %w", err)
		}
		if err := th.persistTasks(ws.ID, *inputTask); err != nil {
			return fmt.Errorf("failed to save workspace after input task: %w", err)
		}

		// Publish events
		if th.eventBus != nil {
			if inputTask.Status == workspace.TaskStatusFailed {
				event := workspace.NewTaskEvent(workspace.EventTaskFailed, ws.ID, inputTask.ID, inputTask.To, map[string]any{
					"description": inputTask.Description,
					"error":       inputTask.Error,
					"auto":        true,
				})
				th.eventBus.Publish(event)
			} else {
				event := workspace.NewTaskEvent(workspace.EventTaskCompleted, ws.ID, inputTask.ID, inputTask.To, map[string]any{
					"description": inputTask.Description,
					"result":      inputTask.Result,
					"auto":        true,
				})
				th.eventBus.Publish(event)
			}
		}

		// If input task failed, don't continue
		if inputTask.Status == workspace.TaskStatusFailed {
			return fmt.Errorf("input task %s failed: %s", inputTaskID, inputTask.Error)
		}
	}

	logger.Info("All input tasks executed successfully", logger.Fields{"task_id": task.ID})
	return nil
}
