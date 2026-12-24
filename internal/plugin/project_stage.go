package plugin

import (
	"context"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// HostContextProjectStage is the one name an operation's host_context may hold.
// It is also the name the stage has in the context the operation is called with.
const HostContextProjectStage = "project_stage"

// ProjectStageReader answers the stage the owner gave a workspace's own project
// in its Base, or "" when there is none to tell. It has no error to return: a
// stage that cannot be read is left out, and the operation runs without it.
type ProjectStageReader func(workspaceID string) string

func (c *SurfaceContribution) asksForHostContext() bool {
	return slices.ContainsFunc(c.Services, func(service ContributedService) bool {
		return slices.ContainsFunc(service.Operations, func(operation ContributedOperation) bool {
			return operation.HostContext != nil
		})
	})
}

// validateHostContext keeps the stage on the owner's screen. Only an operation
// that a capability's surface names may ask for it, and never one that an agent
// can call, so the host tells an assistant's call nothing of it. The host's own
// calls (a runtime provider's, or one for no workspace) are told none either.
func validateHostContext(c *SurfaceContribution) error {
	for _, service := range c.Services {
		for _, operation := range service.Operations {
			if operation.HostContext == nil {
				continue
			}
			component := "operation:" + operation.ID
			if !slices.Equal(operation.HostContext, []string{HostContextProjectStage}) {
				return contributionError(CodeContributionInvalid, component, "host_context", "host_context may only name project_stage, once", nil)
			}
			onSurface := false
			for _, capability := range c.Capabilities {
				if capability.ServiceID != service.ID {
					continue
				}
				if slices.Contains(capability.AgentOperations, operation.ID) {
					return contributionError(CodeOperationPolicyInvalid, component, "host_context", "an agent operation may not ask for project_stage", nil)
				}
				onSurface = onSurface || slices.ContainsFunc(capability.Surfaces, func(surface ContributedSurface) bool {
					return slices.Contains(surface.Operations, operation.ID)
				})
			}
			if !onSurface {
				return contributionError(CodeOperationPolicyInvalid, component, "host_context", "only an operation of a capability's surface may ask for project_stage", nil)
			}
		}
	}
	return nil
}

func stageOperations(operations []ContributedOperation) map[string]bool {
	asking := map[string]bool{}
	for _, operation := range operations {
		if slices.Contains(operation.HostContext, HostContextProjectStage) {
			asking[operation.ID] = true
		}
	}
	return asking
}

// projectStageWait is how long a call waits for the stage. The wait comes out of
// the operation's own time, 3 seconds for a fast one, so a Base on a slow disk
// costs the call its stage and not its answer.
const projectStageWait = 750 * time.Millisecond

// stageFor is what one call is told. It is read for each call and kept nowhere,
// and it is read at all only for an operation that asks. Calls that wait for the
// same workspace at the same time share one read, so a read that hangs is not
// joined by another at every poll.
func (r *serviceRuntime) stageFor(ctx context.Context, operation, workspaceID string) string {
	if r.projectStage == nil || !r.stageOperations[operation] {
		return ""
	}
	read := r.stageReads.DoChan(workspaceID, func() (any, error) { return r.projectStage(workspaceID), nil })
	wait := time.NewTimer(projectStageWait)
	defer wait.Stop()
	select {
	case result := <-read:
		if stage, _ := result.Val.(string); projecttemplates.KnownProjectStage(stage) {
			return stage
		}
	case <-wait.C:
	case <-ctx.Done():
	}
	return ""
}
