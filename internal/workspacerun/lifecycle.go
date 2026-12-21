package workspacerun

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacemanager"
)

type WorkspaceRootResolver func(workspaceID string) []string
type TaskReferenceURLResolver func(ctx context.Context, workspaceID, taskID string) (string, error)

type Service struct {
	managerGuard            workspacemanager.WorkGuard
	admissionGate           *resetstate.WorkGate
	store                   Store
	profiles                *ProfileRegistry
	executors               *ExecutorRegistry
	environments            EnvironmentManager
	validator               *Validator
	resolveRoots            WorkspaceRootResolver
	resolveTaskReferenceURL TaskReferenceURLResolver
	mu                      sync.Mutex
	running                 map[string]activeRun
	approvalPermits         map[string]func()
}

type CreateRunRequest struct {
	// HostRunID is reserved by a compiled owner before cross-store creation.
	// It cannot be supplied by JSON. A retry must reconcile this exact ID,
	// never allocate another attempt when the creation outcome is unknown.
	HostRunID         string             `json:"-"`
	ParentRunID       string             `json:"parent_run_id,omitempty"`
	ProfileID         string             `json:"profile_id"`
	Executor          Executor           `json:"executor"`
	Prompt            string             `json:"prompt"`
	ReferenceURL      string             `json:"reference_url,omitempty"`
	Scope             Scope              `json:"scope"`
	Policy            Policy             `json:"policy"`
	Environment       Environment        `json:"environment"`
	ContextPlan       ContextPlan        `json:"context_plan,omitempty"`
	ValidationRequest *ValidationRequest `json:"validation_request,omitempty"`
	// OriginType marks why the run was created (e.g. OriginMission for
	// workspace mission triggers). Empty for normal runs.
	OriginType OriginType `json:"origin_type,omitempty"`
	// CycleOrdinal is meaningful only when OriginType == OriginMission; it
	// records which mission cycle this run is (1 = baseline).
	CycleOrdinal int `json:"cycle_ordinal,omitempty"`
}

func NewService(store Store, profiles *ProfileRegistry, executors *ExecutorRegistry, environments EnvironmentManager, validator *Validator, resolveRoots WorkspaceRootResolver) *Service {
	if profiles == nil {
		profiles = NewProfileRegistry()
	}
	if executors == nil {
		executors = NewExecutorRegistry()
	}
	if environments == nil {
		environments = NewLocalEnvironmentManager("")
	}
	if validator == nil {
		validator = NewValidator()
	}
	return &Service{
		store:           store,
		profiles:        profiles,
		executors:       executors,
		environments:    environments,
		validator:       validator,
		resolveRoots:    resolveRoots,
		running:         make(map[string]activeRun),
		approvalPermits: make(map[string]func()),
	}
}

// SetAdmissionGate is initialization-only, before run operations.
func (s *Service) SetAdmissionGate(gate *resetstate.WorkGate) { s.admissionGate = gate }

func (s *Service) SetManagerGuard(check workspacemanager.WorkGuard) { s.managerGuard = check }

func (s *Service) enterMutation() (func(), error) { return s.admissionGate.Enter() }

func (s *Service) SetTaskReferenceURLResolver(fn TaskReferenceURLResolver) {
	if s == nil {
		return
	}
	s.resolveTaskReferenceURL = fn
}

func (s *Service) CreateRun(ctx context.Context, workspaceID string, req CreateRunRequest) (*Run, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	if req.HostRunID != "" {
		if _, err := uuid.Parse(req.HostRunID); err != nil {
			return nil, fmt.Errorf("invalid host-reserved run identity")
		}
	}
	if s.store == nil {
		return nil, fmt.Errorf("workspace run store is nil")
	}
	referenceURL, err := workspace.NormalizeReferenceURL(req.ReferenceURL)
	if err != nil {
		return nil, err
	}
	req.Executor.Kind = NormalizeExecutorKind(string(req.Executor.Kind))
	if _, err := s.executors.Get(req.Executor.Kind); err != nil {
		return nil, err
	}
	profile, err := s.profiles.Snapshot(req.ProfileID)
	if err != nil {
		return nil, err
	}
	if err := s.managerGuard.Check(workspaceID); err != nil {
		return nil, err
	}
	policy := MergePolicy(profile.DefaultPolicy, req.Policy)
	scope := req.Scope
	if s.resolveRoots != nil {
		scope, err = CanonicalizeScope(req.Scope, s.resolveRoots(workspaceID))
		if err != nil {
			return nil, err
		}
	}
	if referenceURL == "" && strings.TrimSpace(scope.TargetTaskID) != "" && s.resolveTaskReferenceURL != nil {
		inherited, inheritErr := s.resolveTaskReferenceURL(ctx, workspaceID, scope.TargetTaskID)
		if inheritErr != nil {
			return nil, inheritErr
		}
		referenceURL, err = workspace.NormalizeReferenceURL(inherited)
		if err != nil {
			return nil, err
		}
	}
	if referenceURL != "" {
		allowlistHost, hostErr := workspace.ReferenceURLAllowlistHost(referenceURL)
		if hostErr != nil {
			return nil, hostErr
		}
		scope.NetworkAllowlist = appendUniqueString(scope.NetworkAllowlist, allowlistHost)
	}
	run := &Run{
		ID:                req.HostRunID,
		WorkspaceID:       workspaceID,
		ParentRunID:       req.ParentRunID,
		OriginType:        req.OriginType,
		CycleOrdinal:      req.CycleOrdinal,
		ProfileID:         profile.ID,
		ProfileVersion:    profile.Version,
		ProfileSnapshot:   profile,
		Executor:          req.Executor,
		Scope:             scope,
		Policy:            policy,
		Environment:       req.Environment,
		ContextPlan:       req.ContextPlan,
		ReferenceURL:      referenceURL,
		Prompt:            req.Prompt,
		Status:            RunStatusPending,
		CreatedAt:         time.Now(),
		ValidationRequest: req.ValidationRequest,
	}
	if err := s.store.CreateRun(ctx, run); err != nil {
		return nil, err
	}
	_ = s.appendStatusTrace(ctx, run.WorkspaceID, run.ID, RunStatusPending, "Run created")
	return s.store.GetRun(ctx, workspaceID, run.ID)
}

func appendUniqueString(values []string, value string) []string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return cloneStrings(values)
	}
	out := make([]string, 0, len(values)+1)
	seen := false
	added := map[string]bool{}
	for _, existing := range values {
		existing = strings.TrimSpace(existing)
		if existing == "" {
			continue
		}
		if added[existing] {
			continue
		}
		if existing == trimmed {
			seen = true
		}
		added[existing] = true
		out = append(out, existing)
	}
	if seen {
		return out
	}
	return append(out, trimmed)
}

func (s *Service) ExecuteRun(ctx context.Context, workspaceID, runID string) error {
	release, err := s.enterMutation()
	if err != nil {
		return err
	}
	retainForApproval := false
	defer func() {
		if !retainForApproval {
			release()
		}
	}()
	run, err := s.store.GetRun(ctx, workspaceID, runID)
	if err != nil {
		return err
	}
	if err := s.managerGuard.Check(workspaceID); err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	runner, err := s.executors.Get(run.Executor.Kind)
	if err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	runCtx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.running[runKey(workspaceID, runID)] = activeRun{run.Scope.TargetTaskID, runCtx, cancel}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.running, runKey(workspaceID, runID))
		s.mu.Unlock()
		cancel()
	}()

	if err := s.transition(ctx, run, RunStatusPreparing, "Preparing run environment"); err != nil {
		return err
	}
	env, err := s.environments.Prepare(runCtx, run)
	if err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	if env != nil {
		run.Environment = *env
		_ = s.store.UpdateEnvironment(ctx, workspaceID, runID, *env)
	}
	teardown := true
	defer func() {
		if teardown {
			_ = s.environments.TearDown(context.Background(), run, env)
		}
	}()

	if preparer, ok := runner.(ContextPreparer); ok {
		if err := s.transition(ctx, run, RunStatusPreparingContext, "Preparing run context"); err != nil {
			return err
		}
		prepared, err := preparer.PrepareContext(runCtx, run)
		if err != nil {
			_ = s.failRun(ctx, run, err)
			return err
		}
		if prepared != nil {
			run.PreparedContext = prepared
			if err := s.store.SetPreparedContext(ctx, workspaceID, runID, *prepared); err != nil {
				_ = s.failRun(ctx, run, err)
				return err
			}
		}
	}

	if err := s.transition(ctx, run, RunStatusExecuting, "Executing run"); err != nil {
		return err
	}
	err = runner.Execute(runCtx, run)
	// StopRun owns the terminal state when it cancels the child executor.
	// Neither an error nor a late successful return may supersede that stop.
	if runCtx.Err() != nil && ctx.Err() == nil {
		return runCtx.Err()
	}
	if err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	if emitter, ok := runner.(TraceEmitter); ok {
		traceEvents, traceErr := emitter.TraceEvents(ctx, run)
		if traceErr != nil {
			_ = s.failRun(ctx, run, traceErr)
			return traceErr
		}
		for _, event := range traceEvents {
			_, _ = s.store.AppendTrace(ctx, workspaceID, runID, event)
		}
	}
	artifacts, err := runner.Artifacts(ctx, run)
	if err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	for _, artifact := range artifacts {
		stored, addErr := s.store.AddArtifact(ctx, workspaceID, runID, artifact)
		if addErr == nil {
			_, _ = s.store.AppendTrace(ctx, workspaceID, runID, ArtifactCapturedTrace(runID, stored.ID, stored.Kind))
		}
	}
	if run.Cost != nil {
		_ = s.store.SetCost(ctx, workspaceID, runID, *run.Cost)
	}

	if err := s.transition(ctx, run, RunStatusValidating, "Validating run"); err != nil {
		return err
	}
	validation, validationArtifacts, err := s.validator.Validate(ctx, run, artifacts)
	if err != nil {
		_ = s.failRun(ctx, run, err)
		return err
	}
	for _, artifact := range validationArtifacts {
		stored, addErr := s.store.AddArtifact(ctx, workspaceID, runID, artifact)
		if addErr == nil {
			_, _ = s.store.AppendTrace(ctx, workspaceID, runID, ArtifactCapturedTrace(runID, stored.ID, stored.Kind))
		}
	}
	if validation != nil {
		_ = s.store.SetValidationResult(ctx, workspaceID, runID, *validation)
		for _, check := range validation.Checks {
			_, _ = s.store.AppendTrace(ctx, workspaceID, runID, ValidationTrace(runID, check.Name, check.Status))
		}
	}
	allArtifacts, _ := s.store.ListArtifacts(ctx, workspaceID, runID)
	report := NewReport("Run completed", allArtifacts, validation)
	_ = s.store.SetReport(ctx, workspaceID, runID, report)

	if !ValidationAcceptable(validation) {
		_ = s.store.SetError(ctx, workspaceID, runID, "validation failed")
		return s.transition(ctx, run, RunStatusFailed, "Validation failed")
	}
	if run.Policy.Approval == PolicyApprovalFinalOnly || run.Policy.Approval == PolicyApprovalPerTool {
		teardown = false
		if err := s.transition(ctx, run, RunStatusAwaitingApproval, "Awaiting final approval"); err != nil {
			return err
		}
		if !s.holdApprovalPermit(workspaceID, runID, release) {
			teardown = true
			return fmt.Errorf("run %s already awaits approval", runID)
		}
		retainForApproval = true
		return nil
	}
	return s.transition(ctx, run, RunStatusSucceeded, "Run succeeded")
}

type activeRun struct {
	ticketID string
	ctx      context.Context
	cancel   context.CancelFunc
}

// TicketRunActive requires a live, uncancelled executor for this exact
// attempt. Persisted statuses can outlive the process that wrote them.
func (s *Service) TicketRunActive(workspaceID, ticketID, runID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	active, ok := s.running[runKey(workspaceID, runID)]
	return ok && active.ticketID == ticketID && active.ctx.Err() == nil
}

// TicketRunSucceeded checks durable outcome, including a stop that raced
// the executor's final return. Do not load a run's prompt or artifacts.
func (s *Service) TicketRunSucceeded(ctx context.Context, workspaceID, ticketID, runID string) bool {
	reader, ok := s.store.(OutcomeMetadataReader)
	if !ok {
		return false
	}
	out, err := reader.OutcomeMetadata(ctx, workspaceID, runID)
	return err == nil && out.TicketID == ticketID && out.Status == RunStatusSucceeded
}

func (s *Service) StopRun(ctx context.Context, workspaceID, runID string) error {
	release, err := s.enterMutation()
	if err != nil {
		return err
	}
	defer release()
	key := runKey(workspaceID, runID)
	s.mu.Lock()
	if active, ok := s.running[key]; ok {
		active.cancel()
	}
	s.mu.Unlock()
	run, err := s.store.GetRun(ctx, workspaceID, runID)
	if err != nil {
		return err
	}
	if runner, err := s.executors.Get(run.Executor.Kind); err == nil {
		_ = runner.Cancel(ctx, run)
	}
	if approvalRelease := s.takeApprovalPermit(workspaceID, runID); approvalRelease != nil {
		defer approvalRelease()
		defer func() { _ = s.environments.TearDown(context.Background(), run, &run.Environment) }()
	}
	return s.transition(ctx, run, RunStatusCancelled, "Run cancelled")
}

func (s *Service) ApproveRun(ctx context.Context, workspaceID, runID string) error {
	release, err := s.enterMutation()
	if err != nil {
		return err
	}
	defer release()
	run, err := s.store.GetRun(ctx, workspaceID, runID)
	if err != nil {
		return err
	}
	if run.Status != RunStatusAwaitingApproval {
		return fmt.Errorf("run %s is not awaiting approval", runID)
	}
	if approvalRelease := s.takeApprovalPermit(workspaceID, runID); approvalRelease != nil {
		defer approvalRelease()
	}
	defer func() { _ = s.environments.TearDown(context.Background(), run, &run.Environment) }()
	return s.transition(ctx, run, RunStatusSucceeded, "Run approved")
}

func (s *Service) RejectRun(ctx context.Context, workspaceID, runID, reason string) error {
	release, err := s.enterMutation()
	if err != nil {
		return err
	}
	defer release()
	run, err := s.store.GetRun(ctx, workspaceID, runID)
	if err != nil {
		return err
	}
	if runner, err := s.executors.Get(run.Executor.Kind); err == nil {
		_ = runner.Cancel(ctx, run)
	}
	_ = s.store.SetError(ctx, workspaceID, runID, reason)
	if approvalRelease := s.takeApprovalPermit(workspaceID, runID); approvalRelease != nil {
		defer approvalRelease()
	}
	defer func() { _ = s.environments.TearDown(context.Background(), run, &run.Environment) }()
	return s.transition(ctx, run, RunStatusRejected, "Run rejected")
}

func (s *Service) holdApprovalPermit(workspaceID, runID string, release func()) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := runKey(workspaceID, runID)
	if _, exists := s.approvalPermits[key]; exists {
		return false
	}
	s.approvalPermits[key] = release
	return true
}

func (s *Service) takeApprovalPermit(workspaceID, runID string) func() {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := runKey(workspaceID, runID)
	release := s.approvalPermits[key]
	delete(s.approvalPermits, key)
	return release
}

func (s *Service) transition(ctx context.Context, run *Run, status RunStatus, message string) error {
	if err := s.store.UpdateStatus(ctx, run.WorkspaceID, run.ID, status, ""); err != nil {
		return err
	}
	run.Status = status
	return s.appendStatusTrace(ctx, run.WorkspaceID, run.ID, status, message)
}

func (s *Service) failRun(ctx context.Context, run *Run, err error) error {
	if err == nil {
		return nil
	}
	_ = s.store.SetError(ctx, run.WorkspaceID, run.ID, err.Error())
	_ = s.store.UpdateStatus(ctx, run.WorkspaceID, run.ID, RunStatusFailed, "")
	_, _ = s.store.AppendTrace(ctx, run.WorkspaceID, run.ID, ErrorTrace(run.ID, "lifecycle", err.Error()))
	return err
}

func (s *Service) appendStatusTrace(ctx context.Context, workspaceID, runID string, status RunStatus, message string) error {
	_, err := s.store.AppendTrace(ctx, workspaceID, runID, StatusTrace(runID, status, message))
	return err
}
