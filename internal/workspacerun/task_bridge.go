package workspacerun

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// TaskRunBridge adapts the existing workspace.TaskHandler contract onto
// Workspace Runs so task callers keep their legacy result API while execution
// becomes durable and inspectable through the harness.
type TaskRunBridge struct {
	store          Store
	service        *Service
	workspaceStore workspace.Store
	reserveRun     func(context.Context, workspace.Task, string) error
}

// SetRunReservation installs a compiled owner's durable attempt admission.
// Configure before execution. It runs before canonical Run creation, so an
// interrupted cross-store write cannot later adopt an unrelated attempt.
// Refusals create/execute nothing; ordinary owners can return nil unchanged.
func (b *TaskRunBridge) SetRunReservation(fn func(context.Context, workspace.Task, string) error) {
	b.reserveRun = fn
}

func NewTaskRunBridge(store Store, service *Service, workspaceStore workspace.Store) *TaskRunBridge {
	return &TaskRunBridge{
		store:          store,
		service:        service,
		workspaceStore: workspaceStore,
	}
}

func (b *TaskRunBridge) ExecuteTask(ctx context.Context, agentName string, task workspace.Task) (string, error) {
	result, err := b.ExecuteTaskRun(ctx, agentName, task)
	return result.Result, err
}

func (b *TaskRunBridge) ExecuteTaskRun(ctx context.Context, agentName string, task workspace.Task) (workspace.TaskRunResult, error) {
	if b == nil || b.store == nil || b.service == nil {
		return workspace.TaskRunResult{}, fmt.Errorf("workspace run task bridge is not configured")
	}
	// A copied run payload cannot erase a persisted task's restriction.
	persisted := false
	if b.workspaceStore != nil {
		ws, err := b.workspaceStore.Get(task.WorkspaceID)
		if err != nil || ws == nil {
			return workspace.TaskRunResult{}, fmt.Errorf("canonical task policy is unavailable")
		}
		for _, saved := range ws.Tasks {
			if saved.ID == task.ID {
				persisted = true
				if workspace.FirstTaskRecipe(&saved) != "" {
					task = saved
				}
				break
			}
		}
	}
	payload, err := json.Marshal(task)
	if err != nil {
		return workspace.TaskRunResult{}, fmt.Errorf("marshal workspace task payload: %w", err)
	}
	rawPayload := RawConfig(payload)
	cfgPayload, err := json.Marshal(OriAgentExecutorConfig{TaskPayload: &rawPayload})
	if err != nil {
		return workspace.TaskRunResult{}, fmt.Errorf("marshal ori_agent executor config: %w", err)
	}
	rawConfig := RawConfig(cfgPayload)

	policy := Policy{Mutation: PolicyMutationAllowed, Approval: PolicyApprovalNone}
	contextPlan := DefaultTaskContextPlan()
	if workspace.FirstTaskRecipe(&task) != "" {
		policy.Mutation, policy.ExternalEffects = PolicyMutationDenied, PolicyExternalEffectsDenied
		if workspace.FirstTaskRecipe(&task) == workspace.ProjectNoteRecipe {
			policy.Mutation = PolicyMutationAllowed // host saves the selected note
		}
		contextPlan = ContextPlan{Strategy: "host_recipe"}
	}
	reservedID := ""
	if b.reserveRun != nil {
		reservedID = uuid.NewString()
		if err := b.reserveRun(ctx, task, reservedID); err != nil {
			return workspace.TaskRunResult{}, err
		}
	}
	run, err := b.service.CreateRun(ctx, task.WorkspaceID, CreateRunRequest{
		HostRunID: reservedID,
		ProfileID: ProfileGeneral,
		Executor: Executor{
			Kind:   ExecutorKindOriAgent,
			Ref:    agentName,
			Config: &rawConfig,
		},
		Prompt:       task.Description,
		ReferenceURL: task.ReferenceURL,
		Scope: Scope{
			TargetTaskID: task.ID,
		},
		Policy:            policy,
		ContextPlan:       contextPlan,
		ValidationRequest: &ValidationRequest{Profile: ValidationProfileNone},
	})
	if err != nil {
		return workspace.TaskRunResult{}, err
	}
	if persisted {
		// Never begin tool execution against a previous attempt's identity.
		if err := b.persistCurrentRunID(task.WorkspaceID, task.ID, run.ID); err != nil {
			_ = b.service.failRun(ctx, run, err)
			return workspace.TaskRunResult{}, fmt.Errorf("record ticket run: %w", err)
		}
		ctx = workspace.WithTicketRun(ctx, task.WorkspaceID, task.ID, run.ID)
	}

	if err := b.service.ExecuteRun(ctx, task.WorkspaceID, run.ID); err != nil {
		return workspace.TaskRunResult{RunID: run.ID}, err
	}
	artifacts, err := b.store.ListArtifacts(ctx, task.WorkspaceID, run.ID)
	if err != nil {
		return workspace.TaskRunResult{RunID: run.ID}, err
	}
	result, ok := taskResultFromArtifacts(artifacts)
	if !ok {
		return workspace.TaskRunResult{RunID: run.ID}, fmt.Errorf("workspace run %s completed without a task result artifact", run.ID)
	}
	return workspace.TaskRunResult{Result: result, RunID: run.ID}, nil
}

func (b *TaskRunBridge) persistCurrentRunID(workspaceID, taskID, runID string) error {
	return b.workspaceStore.Update(workspaceID, func(ws *workspace.Workspace) error {
		return ws.MutateTask(taskID, func(task *workspace.Task) error {
			task.CurrentRunID = runID
			return nil
		})
	})
}

func taskResultFromArtifacts(artifacts []Artifact) (string, bool) {
	for i := len(artifacts) - 1; i >= 0; i-- {
		artifact := artifacts[i]
		if artifact.Kind != ArtifactFile {
			continue
		}
		role, _ := artifact.Metadata["role"].(string)
		if role != oriAgentTaskResultRole {
			continue
		}
		return string(artifact.Inline), true
	}
	return "", false
}

var _ workspace.RunAwareTaskHandler = (*TaskRunBridge)(nil)
