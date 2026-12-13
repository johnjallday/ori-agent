package server

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/dailybriefhttp"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/personalassistanthttp"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// sessionSourceAdapter adapts session.HybridStore.ListSessions (which
// returns a paginated *session.ListResult) to dailybrief.SessionSource
// (which only needs the bounded item list — Daily Brief always requests a
// small, fixed Limit and never paginates).
type sessionSourceAdapter struct {
	store session.HybridStore
}

func (a *sessionSourceAdapter) ListSessions(ctx context.Context, filter *session.SessionFilter, opts *session.ListOptions) ([]session.SessionListItem, error) {
	result, err := a.store.ListSessions(ctx, filter, opts)
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, nil
	}
	return result.Sessions, nil
}

// dailyBriefSchedulerPollInterval balances catch-up promptness (a user who
// opens the app well after their scheduled time should see a fresh brief
// soon) against needless churn; the schedule itself is date/time-grained,
// not sub-minute, so a coarser poll than the 1-minute task scheduler is fine.
const dailyBriefSchedulerPollInterval = 5 * time.Minute

// systemModelChatCompleter adapts the configured system model to
// dailybrief.ChatCompleter, resolving the provider/model fresh on every call
// (not cached at server startup) so a user changing the system model in
// Settings takes effect on the next generation without a restart.
type systemModelChatCompleter struct {
	configManager *config.Manager
	llmFactory    *llm.Factory
}

// personalAssistantModelReader reports capability only; it never returns model
// names, credentials, or provider errors through the PAF API.
type personalAssistantModelReader struct {
	configManager *config.Manager
	llmFactory    *llm.Factory
}

func (r *personalAssistantModelReader) PersonalAssistantModelAvailability() personalassistant.SourceAvailability {
	if r == nil || r.configManager == nil || r.llmFactory == nil {
		return personalassistant.SourceAvailability{
			Status: personalassistant.AvailabilityDependencyError, Reason: "service_unavailable",
		}
	}
	if !r.configManager.IsSystemModelConfigured() {
		return personalassistant.SourceAvailability{
			Status: personalassistant.AvailabilityNotConfigured, Reason: "model_not_configured",
		}
	}
	providerName, modelName := r.configManager.GetSystemModel()
	result, err := r.llmFactory.GetSystemModelProvider(providerName, modelName)
	if err != nil || result.Provider == nil {
		return personalassistant.SourceAvailability{
			Status: personalassistant.AvailabilityUnavailable, Reason: "configured_model_unavailable",
		}
	}
	if checker, ok := result.Provider.(llm.ModelPresenceChecker); ok && !checker.HasModel(result.Model) {
		return personalassistant.SourceAvailability{
			Status: personalassistant.AvailabilityUnavailable, Reason: "configured_model_unavailable",
		}
	}
	return personalassistant.SourceAvailability{Available: true, Status: personalassistant.AvailabilityAvailable}
}

func (c *systemModelChatCompleter) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	if c.configManager == nil || c.llmFactory == nil {
		return nil, fmt.Errorf("dailybrief: system model is not configured")
	}
	providerName, modelName := c.configManager.GetSystemModel()
	result, err := c.llmFactory.GetSystemModelProvider(providerName, modelName)
	if err != nil {
		return nil, err
	}
	req.Model = result.Model
	return result.Provider.Chat(ctx, req)
}

// personalHQWorkspaceLister adapts internal/personalhq to
// dailybrief.WorkspaceLister: in v1 there is at most one designated HQ per
// user, and only when it currently resolves (never a stale/invalid
// designation — that's the personalhq repair flow's job, not the
// scheduler's).
type personalHQWorkspaceLister struct {
	service      *personalhq.Service
	relationship personalassistant.Store
}

func (l *personalHQWorkspaceLister) ListScheduledWorkspaces(ctx context.Context) ([]dailybrief.ScheduledWorkspace, error) {
	if l.service == nil {
		return nil, nil
	}
	status, err := l.service.Status(ctx, userprofile.LocalUserID)
	if err != nil {
		return nil, err
	}
	if !status.Valid {
		return nil, nil
	}
	if l.relationship != nil {
		state, stateErr := l.relationship.GetState(ctx, userprofile.LocalUserID)
		if stateErr == nil &&
			(state.Status != personalassistant.StatusActive || state.RenameStep != personalassistant.RenameNone) {
			return nil, nil
		}
		if errors.Is(stateErr, personalassistant.ErrNotFound) {
			return nil, nil
		}
		if stateErr != nil {
			return nil, stateErr
		}
	}
	return []dailybrief.ScheduledWorkspace{{WorkspaceID: status.WorkspaceID, UserID: userprofile.LocalUserID}}, nil
}

// initializeDailyBrief wires the Daily Brief domain (tasks 5/6) into the
// running server: durable storage, a Synthesizer backed by the configured
// system model (falling back to deterministic content when none is
// configured or it fails), a background scheduler driven by the current
// Personal HQ designation, the HTTP handler, and the Action Center
// notification hook. Requires the session store, workspace store, and
// Personal HQ service to already be wired; a no-op otherwise.
func (b *ServerBuilder) initializeDailyBrief() {
	if b.sessionStore == nil || b.workspaceStore == nil || b.personalHQService == nil {
		return
	}
	store := dailybrief.NewSQLiteStore(b.sessionStore.DB())
	opportunityStore := workspace.NewOpportunityStore(b.workspaceStore)
	sessionSource := &sessionSourceAdapter{store: b.sessionStore}
	workspaceStore := b.workspaceStore
	workspaceSource := dailybrief.WorkspaceSource(workspaceStore)
	if b.workspaceFileStore != nil {
		// Template provenance and canonical navigation slugs live in the folder
		// record. Follow-up owner authorization must read that hydrated source,
		// not the lean SQLite projection used for other workspace services.
		workspaceSource = b.workspaceFileStore
	}

	// Today's meetings (Issue #533), read through the Calendar Ops handler
	// wired at Phase 18, for both brief generation and Today. Left nil (not a
	// typed-nil interface) when there is no handler, so neither surface reads.
	var calendarSource *dailyBriefCalendarSource
	var briefCalendar dailybrief.CalendarSource
	if b.calendarOpsHandler != nil {
		calendarSource = newDailyBriefCalendarSource(b.calendarOpsHandler)
		briefCalendar = calendarSource
	}

	weatherProvider := briefWeatherProvider{configManager: b.configManager}
	resolver := func(ctx context.Context, req dailybrief.GenerationRequest, cfg dailybrief.Config) (dailybrief.Snapshot, *dailybrief.Revision, error) {
		sources := dailybrief.SnapshotSources{
			Workspaces:    workspaceSource,
			Opportunities: opportunityStore,
			Sessions:      sessionSource,
			// Read lazily off the builder: the mailbox source is wired during
			// vault init, which runs before this resolver is ever invoked.
			Mailbox:   b.dailyBriefMailbox,
			FollowUps: b.followUpService,
			Calendar:  briefCalendar,
			Backups:   dailyBriefBackupSource{reader: b.backupRecoveryService},
		}
		now := time.Now()
		snap := dailybrief.BuildSnapshot(ctx, sources, cfg, req.UserID, now)
		// Off means no request at all; on, the brief's own day and window.
		snap.Weather = briefWeatherReport(ctx, store, weatherProvider, req, cfg, now)
		previous, err := store.GetCurrentRevision(ctx, cfg.WorkspaceID)
		if err != nil {
			previous = nil // ErrRevisionNotFound just means no prior brief yet.
		}
		return snap, previous, nil
	}

	synthesizer := &dailybrief.Synthesizer{
		Chat:     &systemModelChatCompleter{configManager: b.configManager, llmFactory: b.llmFactory},
		Resolver: resolver,
	}
	briefService := dailybrief.NewService(store, synthesizer)
	briefService.SetAdmissionGate(b.resetWork)
	briefService.SetWeatherStore(store)
	if b.continuityLocal != nil {
		briefService.SetExecutionAdmission(b.continuityLocal.CheckExecution)
	}
	if b.eventBus != nil {
		// The map shows a brief being prepared (task-run-show FR9). Bound here,
		// where the service exists, before its scheduler can start a run.
		briefService.SetActivityPublisher(briefActivityPublisher{bus: b.eventBus})
	}

	// Action Center notification: fires only for a successful/partial
	// scheduled revision when the user opted in (PRD FR63/FR65). The
	// title embeds the local date so each day's notification is a distinct
	// Action Center item rather than merging into yesterday's via the
	// title-based dedup key (internal/workspace/opportunities.go DedupKey).
	briefService.SetOnRevisionReady(func(cfg dailybrief.Config, rev *dailybrief.Revision) {
		created, err := briefService.RecordNotificationIfEnabled(context.Background(), cfg, rev)
		if err != nil {
			logger.Warn("dailybrief: failed to record notification", logger.Fields{"revision_id": rev.ID, "error": err})
			return
		}
		if !created {
			return
		}
		opp := workspace.Opportunity{
			WorkspaceID:       cfg.WorkspaceID,
			Title:             fmt.Sprintf("Daily Brief ready — %s", rev.LocalDate),
			Summary:           "Your scheduled Daily Brief has been generated.",
			Priority:          "medium",
			Status:            workspace.OpportunityNew,
			RecommendedAction: "Open My HQ to view your Daily Brief.",
			// The Action Center links the item to the Daily Brief station,
			// where the brief is read. A workspace whose route cannot be read
			// gets no link rather than a guessed one.
			SourceURL: b.briefStationURLFor(cfg.WorkspaceID),
		}
		if _, _, err := opportunityStore.Upsert(opp); err != nil {
			logger.Warn("dailybrief: failed to create action center notification", logger.Fields{"revision_id": rev.ID, "error": err})
			return
		}
		// Bounded, field-only observable event (PRD FR138) — IDs only, no
		// brief prose/summary content.
		logger.Info("dailybrief: notified", logger.Fields{"workspace_id": cfg.WorkspaceID, "revision_id": rev.ID})
	})

	b.dailyBriefService = briefService
	b.dailyBriefHandler = dailybriefhttp.NewHandler(briefService, b.personalHQService, b.userProvider)
	b.dailyBriefHandler.SetAdmissionGate(b.resetWork)
	b.dailyBriefHandler.SetWeatherPlaces(weatherProvider)

	// PAF reads aggregate the relationship, HQ, Daily Brief configuration, and
	// model capability through narrow interfaces. Construction happens here so
	// it reuses this exact Daily Brief store rather than creating a parallel
	// routine source.
	b.personalAssistantStore = personalassistant.NewSQLiteStore(b.sessionStore.DB())
	profileReader := personalassistant.NewAgentStoreProfileReader(b.st)
	if b.continuityLocal != nil {
		// An imported (adopted) assistant's profile is its HQ workspace's own
		// copy; read exactly that one, never a same-named global agent.
		profileReader = personalassistant.NewContinuityAgentStoreProfileReader(b.st, b.continuityLocal)
	}
	recovery := personalassistant.NewRecoveryCoordinator(
		b.personalAssistantStore, profileReader,
		personalassistant.NewSessionRecoveryWorkspaceReader(b.sessionStore),
		b.personalHQService, store,
	)
	// Fixes for records that disagree: the session handler edits ownership
	// markers in both workspace stores and on profiles; designation and Daily
	// Brief settings go through their canonical owners.
	if b.sessionHandler != nil && b.personalHQService != nil {
		recovery.WithResolver(b.sessionHandler, b.personalHQService, briefService, profileReader)
	}
	b.personalAssistantService = personalassistant.NewService(
		b.personalAssistantStore,
		b.personalHQService,
		store,
		&personalAssistantModelReader{configManager: b.configManager, llmFactory: b.llmFactory},
	).WithProfileReader(profileReader).WithRecoveryInspector(recovery)
	// The session handler implements both creation seams: the profile-only one a
	// fresh hire uses, and the combined HQ one that only finishes operations
	// persisted before hiring and HQ creation were split.
	b.personalAssistantHire = personalassistant.NewHireCoordinator(
		b.personalAssistantStore, b.sessionHandler, b.sessionHandler,
		b.personalHQService, briefService,
	)
	// The guided Map quest's consequence. It reuses this exact Daily Brief
	// service and Personal HQ service, so there is one canonical owner of the
	// schedule and one owner of the designation.
	b.personalAssistantHQSetup = personalassistant.NewHQSetupCoordinator(
		b.personalAssistantStore, b.sessionHandler,
		b.personalHQService, briefService, profileReader,
	)
	b.personalAssignment = personalassistant.NewAssignmentService(b.personalAssistantStore)
	assignmentTickets := workspace.NewTicketService(b.workspaceStore)
	assignmentTickets.SetEventBus(b.eventBus)
	assignmentWriter := personalassistant.NewCanonicalWriter(assignmentTickets)
	assignmentWriter.SetFollowUpService(b.followUpService)
	b.personalAssignment.SetCanonicalWriter(assignmentWriter)
	b.personalAssignment.SetBriefService(briefService)
	b.personalAssistantHandler = personalassistanthttp.NewHandler(b.personalAssistantService, b.userProvider)
	if b.chatHandler != nil {
		b.chatHandler.SetPersonalAssistantProfileReader(activePersonalAssistantProfile(b.personalAssistantService, b.userProvider))
	}
	// The hire preset picks the model the assistant thinks with; the hire saves
	// it as the Default model through the same write an agent edit uses.
	if b.configManager != nil {
		var providers agenthttp.ProviderAvailability
		if b.llmFactory != nil {
			providers = b.llmFactory
		}
		b.personalAssistantHandler.SetDefaultModelWriter(b.configManager, providers, b.st)
	}
	b.personalAssistantHandler.SetHireService(b.personalAssistantHire)
	b.personalAssistantHandler.SetFirstLookActions(firstLookActionsHost{builder: b})
	b.personalAssistantHandler.SetHireLookActions(hireLookActionsHost{builder: b})
	b.personalAssistantHandler.SetRecoveryService(recovery)
	b.personalAssistantHandler.SetHQSetupService(b.personalAssistantHQSetup)
	b.personalAssistantHandler.SetAssignmentService(b.personalAssignment)
	continuity := personalassistant.NewContinuityService(
		b.personalAssistantStore, b.personalHQService, briefService, b.personalAssistantService,
	)
	b.personalAssistantMemory = personalassistant.NewMemoryService(
		b.personalAssistantStore, b.personalHQService, b.userStore, workspace.NewMemoryStore(b.workspaceFileStore),
	)
	var rememberedReader *personalassistant.KnowledgeLearningService
	var interviewReader *personalassistant.KnowledgeInterviewService
	if b.onboardingMgr != nil && b.workspaceFileStore != nil && b.userStore != nil {
		resolver := personalassistant.NewKnowledgeResolver(b.personalAssistantStore, b.personalHQService, profileReader)
		knowledge := personalassistant.NewKnowledgeStore(resolver, b.workspaceFileStore)
		b.wireFolderDigest(knowledge)
		b.wireSecondBrain(knowledge)
		b.wireWorkspaceBuild(knowledge)
		var janitorEvidence *janitorKnowledgeReader
		if b.fileJanitorService != nil {
			janitorEvidence = &janitorKnowledgeReader{
				bindings: resolver, briefs: briefService, workspaces: b.workspaceFileStore,
				janitor: b.fileJanitorService, now: time.Now,
			}
		}
		authority := scopedKnowledgeAuthority{
			apps: personalassistant.NewSavedAppAuthority(b.onboardingMgr), janitor: janitorEvidence,
		}
		if b.personalAssistantFolderDigest != nil {
			authority.folderScan = &folderScanAuthority{
				digest: b.personalAssistantFolderDigest, files: b.workspaceFileStore, validate: validateShownFolder,
			}
		}
		if b.personalAssistantSecondBrain != nil {
			authority.secondBrain = &secondBrainAuthority{brain: b.personalAssistantSecondBrain}
		}
		memoryStore := workspace.NewMemoryStore(b.workspaceFileStore)
		learning := personalassistant.NewKnowledgeLifecycleService(knowledge, memoryStore, authority)
		b.personalAssistantLearning = learning
		if b.personalAssistantFolderDigest != nil {
			// A yes on a project is the review: the fact is proposed and
			// approved in the same request, tool candidates wait in the queue.
			b.personalAssistantFolderDigest.SetOnResolved(personalassistant.NewFolderScanProducer(learning).LearnFromOffer)
		}
		if b.personalAssistantSecondBrain != nil {
			// Connecting the notes folder is the review of where the user keeps
			// notes; disconnecting sends that fact back to review (FR16, FR37).
			notes := personalassistant.NewSecondBrainKnowledge(learning)
			b.personalAssistantSecondBrain.OnConnected(notes.Learn)
			b.personalAssistantSecondBrain.OnDisconnected(notes.Unlearn)
			// Every approval reaches the notes, after its own write has succeeded.
			learning.OnChanged(func(userID string) { b.personalAssistantSecondBrain.SyncSoon(userID, "knowledge") })
			b.wireSecondBrainTriggers()
		}
		b.personalAssistantMemory.SetReviewedHQWriter(learning)
		rememberedReader = learning
		if cas, ok := b.userStore.(personalassistant.ProfileCASStore); ok {
			learning.SetProfileCAS(cas)
		}
		b.personalAssistantHandler.SetKnowledgeReview(learning)
		// What the user's approved filing taught Ori: the card that answers it,
		// and the count the first-batch report says (first-week FR16 to FR19).
		b.personalAssistantSetupLearning = personalassistant.NewSetupLearningService(learning)
		b.personalAssistantHandler.SetSetupLearning(b.personalAssistantSetupLearning)
		b.personalAssistantHandler.SetGlobalMemoryWorkspaces(builderWorkspaces{b: b})
		b.personalAssistantHandler.SetKnowledgeSources(personalKnowledgeSources{
			bindings: resolver, apps: b.onboardingMgr, janitor: janitorEvidence,
		})
		b.personalAssistantKnowledge = personalassistant.NewKnowledgeContextReader(knowledge, memoryStore, authority)
		if b.chatHandler != nil {
			b.chatHandler.SetReviewedMemoryReader(b.personalAssistantKnowledge)
		}
		if b.taskHandler != nil {
			b.taskHandler.SetReviewedMemoryReader(b.personalAssistantKnowledge)
		}
		appProducer := personalassistant.NewSavedAppProducer(learning, b.onboardingMgr, b.userStore)
		b.personalAssistantHandler.SetSavedAppSuggestions(appProducer)
		if janitorEvidence != nil {
			recovery := &janitorKnowledgeRecovery{reader: janitorEvidence, store: knowledge, learning: learning}
			setupBatch := setupBatchProducer{reader: janitorEvidence, learning: learning}
			producer := janitorKnowledgeProducer{reader: janitorEvidence, learning: learning, recovery: recovery, setupBatch: setupBatch}
			recovery.producer = producer
			recovery.setupBatch = setupBatch
			b.personalAssistantHandler.SetJanitorSuggestions(producer)
			b.fileJanitorService.SetReviewedKnowledgeObserver(recovery)
		}
		b.onboardingMgr.SetSavedProfileObserver(func() {
			// This observer sees a durable saved observation only. A missing HQ,
			// pause or full review queue must not roll back the canonical save;
			// the explicit check and HQ completion reconcile missed events.
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_, _ = appProducer.Check(ctx, userprofile.LocalUserID)
		})
		interview := personalassistant.NewKnowledgeInterviewService(knowledge)
		interview.SetReviewedMemoryWriter(b.personalAssistantMemory)
		// wireFolderDigest ran above, so the digest exists by now. A nil
		// service must stay a nil reader, not a non-nil interface around nil.
		if b.personalAssistantFolderDigest != nil {
			interview.SetFolderOffers(b.personalAssistantFolderDigest)
		}
		interviewReader = interview
		if cas, ok := b.userStore.(personalassistant.ProfileCASStore); ok {
			interview.SetCanonicalSavers(learning, cas)
		}
		b.personalAssistantHandler.SetInterviewOffer(interview)
		b.personalAssistantHandler.SetKnowledgeInterview(interview)
	}
	b.personalAssistantHandler.SetContinuityService(continuity)
	renameCoordinator := personalassistant.NewRenameCoordinator(
		continuity, newPersonalAssistantAgentProfiles(b.st), b.workspaceStore,
	)
	if sessionRenamer, ok := b.sessionStore.(personalassistant.AssistantSessionRenamer); ok {
		renameCoordinator.SetSessionRenamer(sessionRenamer)
	}
	if b.continuityLocal != nil {
		renameCoordinator.WithContinuityAttachments(b.continuityLocal)
	}
	b.personalAssistantHandler.SetRenameService(renameCoordinator)
	emailCapability := personalAssistantEmailCapability{readiness: b.emailReadiness}
	if b.workspaceFileStore != nil {
		emailCapability.emailOps = b.workspaceFileStore
	}
	capabilities := personalassistant.NewCapabilityService(b.personalAssistantService, b.workspaceStore, emailCapability)
	capabilities.SetBackupReader(dailyBriefBackupSource{reader: b.backupRecoveryService}, workspaceSource)
	if b.calendarOpsHandler != nil {
		capabilities.SetCalendarReader(calendarCapabilitySource{handler: b.calendarOpsHandler})
	}
	b.personalAssistantHandler.SetCapabilityService(capabilities)
	b.personalAssistantHandler.SetSpecialistOfferService(
		personalassistant.NewSpecialistOfferService(b.personalAssistantStore),
	)
	// The capability-specific setup coordinator reuses this exact relationship
	// reader and the already-wired workspace/session/File Janitor authorities.
	b.wireAssistantSetup()
	todayService := personalassistant.NewTodayService(
		b.personalAssistantService, briefService, b.workspaceStore, b.followUpService,
	)
	if rememberedReader != nil {
		todayService.SetRememberedReview(rememberedReader)
	}
	if interviewReader != nil {
		todayService.SetInterviewPreferences(interviewReader)
	}
	todayService.SetFollowUpWorkspaceSource(workspaceSource)
	todayService.SetReviewSources(b.personalHQService, briefService, b.folderReviews)
	todayService.SetBackupReader(dailyBriefBackupSource{reader: b.backupRecoveryService})
	// Managed-root facts are independent of the optional entry-agent/Today
	// line and of whether a companion is attached. Both consumers use one read.
	if b.fileJanitorService != nil && b.backupRecoveryService != nil {
		protection := fileCuratorProtection{roots: b.fileJanitorService, scope: todayService, coverage: b.backupRecoveryService}
		if b.fileJanitorHandler != nil {
			b.fileJanitorHandler.SetProtectionReader(protection)
		}
		if b.runtimeResolver != nil {
			b.runtimeResolver.SetCuratorProtectionReader(protection)
		}
		// An inbox hire's first-batch report leads with backup from the same fact.
		todayService.SetFileCuratorProtectionReader(protection)
		if b.personalAssistantSetupLearning != nil {
			todayService.SetSetupLearning(b.personalAssistantSetupLearning)
		}
		// So do a File Janitor workspace's goal runs. The bridge is built in
		// Phase 22.5, before the Today scope this reader needs.
		if b.missionBridge != nil {
			b.missionBridge.SetCuratorProtectionReader(protection)
		}
	}
	// The protection line: stored coverage of adopted folders, and its one
	// sticky "Not now" kept in the folder digest (wired above).
	if b.personalAssistantFolderDigest != nil {
		todayService.SetBackupCoverage(dailyBriefBackupSource{reader: b.backupRecoveryService}, b.personalAssistantFolderDigest)
		// The same stored fact, stated by each workspace's entry agent.
		if b.chatHandler != nil {
			b.chatHandler.SetWorkspaceProtectionReader(todayService)
		}
	}
	// A workspace the assistant is still building asks to be finished.
	if b.workspaceBuildStore != nil {
		todayService.SetWorkspaceBuildReader(b.workspaceBuildStore)
	}
	// An agent hired from the Agents page reports its first look here, also
	// before Personal HQ exists.
	if b.sessionStore != nil {
		todayService.SetHireRecordReader(personalassistant.NewSQLiteHireRecords(b.sessionStore.DB()), b.hireLookRunning)
	}
	// Read at call time: the folder agent is wired with the folder digest.
	todayService.SetFolderAgentItems(b.folderAgentTodayItems)
	// File Janitor's recent results join Today's Results section (starter
	// missions FR36). The service is wired in Phase 17, before this runs.
	if b.fileJanitorService != nil && b.workspaceFileStore != nil {
		todayService.SetJanitorResultReader(todayJanitorResults{
			workspaces: b.workspaceFileStore, janitor: b.fileJanitorService,
		})
	}
	// No calendar source, no Meetings section: Today stays exactly as it was.
	if calendarSource != nil {
		todayService.SetMeetingReader(calendarSource)
	}
	b.personalAssistantToday = todayService
	b.initializeSetupJourney()
	if b.setupJourneyService != nil {
		todayService.SetSpecialistSetupReader(&personalAssistantSetupReportingAdapter{
			journeys: b.setupJourneyService, workspaces: b.workspaceStore, samples: b.sampleLibraryService,
		})
	}
	b.personalAssistantHandler.SetTodayService(todayService)
	b.dailyBriefScheduler = dailybrief.NewScheduler(briefService, &personalHQWorkspaceLister{
		service: b.personalHQService, relationship: b.personalAssistantStore,
	}, dailyBriefSchedulerPollInterval)
	b.dailyBriefScheduler.SetAdmissionGate(b.resetWork)
}
