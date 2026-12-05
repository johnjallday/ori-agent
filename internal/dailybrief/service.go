package dailybrief

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/resetstate"
)

// ErrGenerationInProgress is returned by RequestGeneration when another
// generation is already running for the same workspace (any trigger). The
// caller should poll rather than retry immediately.
var ErrGenerationInProgress = errors.New("dailybrief: a generation is already in progress for this workspace")

// ErrGenerationFailed is returned when an identified request is replayed
// after its durable attempt failed. A caller may plan a fresh retry ID.
var ErrGenerationFailed = errors.New("dailybrief: generation failed")

// MinRetentionDays is the minimum number of distinct local dates of brief
// history retained per workspace (PRD FR67: at least 30 days).
const MinRetentionDays = 30

// GenerationResult is what a Generator produces for one attempt. Content
// synthesis itself (the grounded snapshot + prompt/response contract) is a
// separate concern layered on top of this package; GenerationResult is the
// narrow contract this package needs to persist a revision.
type GenerationResult struct {
	ContentJSON       string
	Status            GenerationStatus // succeeded | partial | failed
	FailureReason     string
	SourceWindowStart time.Time
	SourceWindowEnd   time.Time
}

// Generator produces brief content for one generation attempt.
type Generator interface {
	Generate(ctx context.Context, req GenerationRequest, cfg Config) (GenerationResult, error)
}

// Service orchestrates Daily Brief configuration and the generation
// lifecycle: claiming, invoking the Generator, persisting the revision, and
// atomically flipping the current pointer.
type Service struct {
	admissionGate *resetstate.WorkGate
	admission     func(ctx context.Context, workspaceID string, automatic bool) error
	store         Store
	generator     Generator
	// weather stores the brief's weather choice (installation-local).
	weather WeatherStore

	// mu/inFlight serializes ANY concurrent generation for the same
	// workspace regardless of trigger — stronger than the store's DB-level
	// dedup, which only covers first_open vs scheduled. Prevents two
	// simultaneous manual refreshes, or a manual refresh racing a first-open
	// request, from both invoking a (potentially slow, LLM-backed) Generator
	// at once for the same workspace (PRD 5.10).
	mu       sync.Mutex
	inFlight map[string]bool

	// onRevisionReady fires (outside any lock) after a revision successfully
	// or partially succeeds and becomes current, for any trigger. Set
	// post-construction (mirrors internal/personalhq.Service.SetOnDesignated)
	// so the server wiring layer can hook Action Center notifications
	// without this package depending on internal/workspace's opportunity
	// store.
	onRevisionReady func(cfg Config, rev *Revision)

	// activityPublisher tells the map a generation started and how it ended
	// (tasks/prd-task-run-show.md FR9). Set before the scheduler starts.
	activityPublisher ActivityPublisher

	// onWeatherEnabled fires (outside any lock) after a save leaves weather
	// turned on in a brief; onWeatherInvitationDismissed after "Not now" on the
	// guide's weather invitation is recorded. Set at wiring time; nil is a no-op.
	onWeatherEnabled             func(workspaceID string)
	onWeatherInvitationDismissed func(workspaceID string)
}

// NewService constructs a Daily Brief service.
func NewService(store Store, generator Generator) *Service {
	return &Service{store: store, generator: generator, inFlight: map[string]bool{}}
}

// SetAdmissionGate is initialization-only, before requests or scheduler ticks.
func (s *Service) SetAdmissionGate(gate *resetstate.WorkGate) { s.admissionGate = gate }

// ErrGenerationNotAdmitted means this installation has not enabled the
// workspace's routines (for example, an imported workspace not yet activated).
var ErrGenerationNotAdmitted = errors.New("daily brief generation is not enabled for this workspace")

// SetExecutionAdmission installs the installation-local workspace admission
// check (automatic=true for first-open/scheduled generation). Initialization
// only; nil keeps the previous behavior.
func (s *Service) SetExecutionAdmission(check func(ctx context.Context, workspaceID string, automatic bool) error) {
	s.admission = check
}

// CheckAdmission reports whether trigger may generate for workspaceID now,
// so a caller can answer synchronously instead of starting refused work.
func (s *Service) CheckAdmission(ctx context.Context, workspaceID string, trigger Trigger) error {
	if s.admission == nil {
		return nil
	}
	if err := s.admission(ctx, workspaceID, trigger != TriggerManual); err != nil {
		return fmt.Errorf("%w: %v", ErrGenerationNotAdmitted, err)
	}
	return nil
}

func (s *Service) enterMutation() (func(), error) { return s.admissionGate.Enter() }

// SetOnRevisionReady registers a callback fired whenever a generation
// succeeds or partially succeeds and becomes the current revision,
// regardless of trigger. The callback decides whether/how to notify (e.g.
// only for TriggerScheduled, per PRD FR63).
func (s *Service) SetOnRevisionReady(fn func(cfg Config, rev *Revision)) {
	s.onRevisionReady = fn
}

// GetConfig returns the current config for workspaceID, or ErrConfigNotFound
// if the HQ has never been configured.
func (s *Service) GetConfig(ctx context.Context, workspaceID string) (*Config, error) {
	return s.store.GetConfig(ctx, workspaceID)
}

// UpdateConfig validates/defaults cfg and persists it, bumping
// ConfigRevision. Source/schedule changes affect only future generations —
// this never rewrites prior revisions.
func (s *Service) UpdateConfig(ctx context.Context, cfg Config) (*Config, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	normalized, err := NormalizeConfig(cfg)
	if err != nil {
		return nil, err
	}
	if err := s.store.UpsertConfig(ctx, &normalized); err != nil {
		return nil, err
	}
	return s.store.GetConfig(ctx, normalized.WorkspaceID)
}

// TodayLocalDate returns the current local date key for cfg's timezone.
func TodayLocalDate(cfg Config) (string, error) {
	loc, err := ResolveTimezone(cfg.Timezone)
	if err != nil {
		return "", err
	}
	return LocalDateKey(time.Now().In(loc)), nil
}

// RequestGenerationNow resolves "today" from cfg's timezone and requests a
// generation for it. Used by first-open and manual refresh.
func (s *Service) RequestGenerationNow(ctx context.Context, workspaceID, userID string, trigger Trigger) (*Revision, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	cfg, err := s.store.GetConfig(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	localDate, err := TodayLocalDate(*cfg)
	if err != nil {
		return nil, err
	}
	return s.requestGeneration(ctx, *cfg, userID, trigger, localDate, "")
}

// RequestGeneration claims and (if newly claimed) runs a generation for
// (cfg.WorkspaceID, localDate). When a first-open/scheduled claim already
// exists for that date, this returns the outcome of that existing claim
// instead of starting a duplicate (PRD FR55/FR59):
//   - if it already succeeded/partial, the current revision is returned;
//   - if it is still pending/running, ErrGenerationInProgress is returned
//     so the caller polls rather than duplicating work.
//
// Manual refresh (Trigger=TriggerManual) always creates a new revision.
func (s *Service) RequestGeneration(ctx context.Context, cfg Config, userID string, trigger Trigger, localDate string) (*Revision, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	return s.requestGeneration(ctx, cfg, userID, trigger, localDate, "")
}

// PlanFirstAssignmentBrief chooses first-open only when today's HQ lifecycle
// has no generation/revision claim; otherwise newly confirmed records require
// a manual refresh.
func (s *Service) PlanFirstAssignmentBrief(ctx context.Context, workspaceID string) (*Config, Trigger, error) {
	cfg, err := s.store.GetConfig(ctx, workspaceID)
	if err != nil {
		return nil, "", err
	}
	localDate, err := TodayLocalDate(*cfg)
	if err != nil {
		return nil, "", err
	}
	latest, err := s.store.GetLatestClaim(ctx, workspaceID, localDate)
	if err != nil {
		return nil, "", err
	}
	trigger := TriggerFirstOpen
	if latest != nil {
		trigger = TriggerManual
	}
	return cfg, trigger, nil
}

// GenerateFirstAssignmentBrief executes one preplanned trigger using a stable
// claim ID, making even a manual refresh restart-safe.
func (s *Service) GenerateFirstAssignmentBrief(ctx context.Context, cfg Config, userID string, trigger Trigger, requestID string) (*GenerationRequest, *Revision, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, nil, err
	}
	defer release()
	localDate, err := TodayLocalDate(cfg)
	if err != nil {
		return nil, nil, err
	}
	revision, generationErr := s.requestGeneration(ctx, cfg, userID, trigger, localDate, requestID)
	claim, claimErr := s.store.GetGenerationRequest(ctx, requestID)
	if claimErr != nil {
		return nil, revision, generationErr
	}
	return claim, revision, generationErr
}

func (s *Service) requestGeneration(ctx context.Context, cfg Config, userID string, trigger Trigger, localDate, requestID string) (*Revision, error) {
	if s.admission != nil {
		// First-open and scheduled briefs are background work: an imported
		// workspace runs them only after the user enables routines here.
		// A manual refresh is an explicit request and needs manual admission.
		if err := s.admission(ctx, cfg.WorkspaceID, trigger != TriggerManual); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrGenerationNotAdmitted, err)
		}
	}
	if !s.tryLockWorkspace(cfg.WorkspaceID) {
		return nil, ErrGenerationInProgress
	}
	defer s.unlockWorkspace(cfg.WorkspaceID)

	claim, isNew, err := s.store.ClaimGeneration(ctx, &GenerationRequest{
		ID:          requestID,
		WorkspaceID: cfg.WorkspaceID,
		UserID:      userID,
		LocalDate:   localDate,
		Trigger:     trigger,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to claim daily brief generation: %w", err)
	}
	if !isNew {
		switch claim.Status {
		case GenerationSucceeded, GenerationPartial:
			if claim.RevisionID != "" {
				return s.store.GetRevision(ctx, claim.RevisionID)
			}
			return s.store.GetCurrentRevision(ctx, cfg.WorkspaceID)
		case GenerationFailed:
			if claim.RevisionID != "" {
				revision, _ := s.store.GetRevision(ctx, claim.RevisionID)
				return revision, ErrGenerationFailed
			}
			return nil, ErrGenerationFailed
		default:
			return nil, ErrGenerationInProgress
		}
	}

	return s.runGeneration(ctx, cfg, claim)
}

func (s *Service) runGeneration(ctx context.Context, cfg Config, claim *GenerationRequest) (*Revision, error) {
	// Bounded, field-only observable event (PRD FR138) — trigger/workspace
	// id/local date only, never prompt content or brief prose.
	logger.Info("dailybrief: generation requested", logger.Fields{
		"workspace_id": cfg.WorkspaceID, "trigger": string(claim.Trigger), "local_date": claim.LocalDate,
	})
	if err := s.store.UpdateGenerationStatus(ctx, claim.ID, GenerationRunning, "", ""); err != nil {
		logger.Warn("dailybrief: failed to mark generation running", logger.Fields{"claim_id": claim.ID, "error": err})
	}

	// The map hears that a brief is being prepared, and then — on every way
	// out of this function — how it ended. Nothing in between (FR12).
	activity := Activity{
		WorkspaceID: cfg.WorkspaceID,
		ActivityID:  claim.ID,
		Trigger:     claim.Trigger,
		LocalDate:   claim.LocalDate,
	}
	started := activity
	started.Phase = ActivityStarted
	s.publishActivity(started)
	finalStatus := GenerationFailed
	revisionID := ""
	defer func() {
		finished := activity
		finished.Phase = ActivityFinished
		finished.Outcome = activityOutcome(finalStatus)
		finished.RevisionID = revisionID
		s.publishActivity(finished)
	}()

	if s.generator == nil {
		failMsg := "no brief generator configured"
		_ = s.store.UpdateGenerationStatus(ctx, claim.ID, GenerationFailed, "", failMsg)
		return nil, errors.New("dailybrief: " + failMsg)
	}

	result, genErr := s.generator.Generate(ctx, *claim, cfg)
	if genErr != nil {
		result = GenerationResult{Status: GenerationFailed, FailureReason: genErr.Error()}
	}
	if result.Status == "" {
		result.Status = GenerationFailed
	}

	revisionNumber, err := s.store.NextRevisionNumber(ctx, cfg.WorkspaceID, claim.LocalDate)
	if err != nil {
		_ = s.store.UpdateGenerationStatus(ctx, claim.ID, GenerationFailed, "", err.Error())
		return nil, fmt.Errorf("failed to compute next revision number: %w", err)
	}
	rev := &Revision{
		WorkspaceID:       cfg.WorkspaceID,
		UserID:            claim.UserID,
		LocalDate:         claim.LocalDate,
		RevisionNumber:    revisionNumber,
		Trigger:           claim.Trigger,
		Status:            result.Status,
		ConfigRevision:    cfg.ConfigRevision,
		ContentJSON:       result.ContentJSON,
		SourceWindowStart: result.SourceWindowStart,
		SourceWindowEnd:   result.SourceWindowEnd,
		FailureReason:     result.FailureReason,
		GeneratedAt:       time.Now().UTC(),
	}
	if err := s.store.CreateRevision(ctx, rev); err != nil {
		_ = s.store.UpdateGenerationStatus(ctx, claim.ID, GenerationFailed, "", err.Error())
		return nil, fmt.Errorf("failed to persist daily brief revision: %w", err)
	}
	finalStatus = rev.Status
	revisionID = rev.ID

	if rev.Status == GenerationSucceeded || rev.Status == GenerationPartial {
		// Preserve the last successful brief on failure: current is only
		// ever flipped forward on a successful/partial result (PRD 5.12).
		if err := s.store.SetCurrentRevision(ctx, cfg.WorkspaceID, rev.ID); err != nil {
			logger.Warn("dailybrief: failed to set current revision", logger.Fields{"revision_id": rev.ID, "error": err})
		} else {
			rev.IsCurrent = true
			if s.onRevisionReady != nil {
				s.onRevisionReady(cfg, rev)
			}
		}
	}

	if err := s.store.UpdateGenerationStatus(ctx, claim.ID, rev.Status, rev.ID, rev.FailureReason); err != nil {
		logger.Warn("dailybrief: failed to finalize generation status", logger.Fields{"claim_id": claim.ID, "error": err})
	}

	logger.Info("dailybrief: generation finished", logger.Fields{
		"workspace_id": cfg.WorkspaceID, "trigger": string(claim.Trigger), "status": string(rev.Status), "revision_id": rev.ID,
	})

	if genErr != nil {
		return rev, genErr
	}
	return rev, nil
}

// GetCurrent returns the current revision for workspaceID, or
// ErrRevisionNotFound if no brief has ever been generated.
func (s *Service) GetCurrent(ctx context.Context, workspaceID string) (*Revision, error) {
	return s.store.GetCurrentRevision(ctx, workspaceID)
}

// GetRevision returns one stable revision for bounded result projections.
func (s *Service) GetRevision(ctx context.Context, revisionID string) (*Revision, error) {
	return s.store.GetRevision(ctx, revisionID)
}

// GetHistory returns up to limit collapsed per-date history entries.
func (s *Service) GetHistory(ctx context.Context, workspaceID string, limit int) ([]HistorySummary, error) {
	return s.store.ListHistory(ctx, workspaceID, limit)
}

// PruneHistory prunes workspaceID's history down to MinRetentionDays,
// never touching another workspace or the current revision.
func (s *Service) PruneHistory(ctx context.Context, workspaceID string) error {
	release, err := s.enterMutation()
	if err != nil {
		return err
	}
	defer release()
	return s.store.PruneHistory(ctx, workspaceID, MinRetentionDays)
}

// GetActiveGeneration returns today's most recently claimed generation
// attempt for workspaceID (first-open, scheduled, or manual), or nil if none
// has been claimed yet — used by the HTTP layer to let a client poll
// generation status, including a manual refresh, without blocking on it
// synchronously (PRD FR56/FR57/task 7.4).
func (s *Service) GetActiveGeneration(ctx context.Context, workspaceID string) (*GenerationRequest, error) {
	cfg, err := s.store.GetConfig(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	localDate, err := TodayLocalDate(*cfg)
	if err != nil {
		return nil, err
	}
	return s.store.GetLatestClaim(ctx, workspaceID, localDate)
}

// RecordNotificationIfEnabled creates an Action Center notification record
// for rev, but only when cfg has opted in AND rev came from a scheduled
// trigger (PRD FR63: manual/first-open generations never notify) AND rev
// succeeded. Idempotent per revision (PRD FR65). Returns whether a
// notification should be surfaced to the user (the Action Center item
// itself is created by the caller — task 7's integration layer).
func (s *Service) RecordNotificationIfEnabled(ctx context.Context, cfg Config, rev *Revision) (bool, error) {
	release, err := s.enterMutation()
	if err != nil {
		return false, err
	}
	defer release()
	if !cfg.NotifyOnReady || rev == nil || rev.Trigger != TriggerScheduled {
		return false, nil
	}
	if rev.Status != GenerationSucceeded && rev.Status != GenerationPartial {
		return false, nil
	}
	return s.store.RecordNotification(ctx, rev.ID, cfg.WorkspaceID)
}

func (s *Service) tryLockWorkspace(workspaceID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inFlight[workspaceID] {
		return false
	}
	s.inFlight[workspaceID] = true
	return true
}

func (s *Service) unlockWorkspace(workspaceID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.inFlight, workspaceID)
}
