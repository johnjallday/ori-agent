package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The fill in the Manager's bounded turns after a scan
// (docs/architecture/home-sheet.md). When rows need filling the turn's main part
// is one question: ask for the fill, or not. An accepted request ends it, and the
// brief is a second bounded turn when a fill has ended, whoever asked for it. The
// host never starts a fill by itself.

const (
	fillRequestTool = "home_library_fill_sheet"
	// managerFillMaxSteps is the model calls of the turn's fill part.
	managerFillMaxSteps = 2

	// Why a finished turn after a scan wrote no brief.
	runFilling   = "filling"
	runNotFilled = "not_filled"
)

var managerFillTools = map[string]bool{fillRequestTool: true}

// ManagerFills is what the turn needs of the Home's fills.
type ManagerFills interface {
	Status(scope Scope) *FillStatus
}

// BriefAfterFill is the receipt of the second bounded turn, at most one a scan.
type BriefAfterFill struct {
	FillID string `json:"fill_id"`
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	Model  string `json:"model,omitempty"`
	Tokens int    `json:"tokens,omitempty"`
	// Rules is how many of the Home's approved rules this turn's calls carried.
	Rules      int        `json:"rules,omitempty"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

func (b *BriefAfterFill) valid() bool {
	if b == nil {
		return true
	}
	if b.FillID == "" || !validText(b.FillID, 80) || !validText(b.Model, 160) || b.Tokens < 0 || !validRuleCount(b.Rules) || b.StartedAt.IsZero() ||
		(b.FinishedAt != nil && b.FinishedAt.Before(b.StartedAt)) || (b.Status == runStarted) != (b.FinishedAt == nil) {
		return false
	}
	switch b.Status {
	case runStarted:
		return b.Reason == ""
	case runFinished:
		return finishedRunReasons[b.Reason]
	case runSkipped:
		return skippedRunReasons[b.Reason]
	}
	return false
}

// live says the second turn is running now: only then may it file its brief.
func (b *BriefAfterFill) live() bool { return b != nil && b.Status == runStarted }

// presented is the receipt as it is now; one left started past its deadline was
// cut off.
func (b *BriefAfterFill) presented(now time.Time) *BriefAfterFill {
	if !b.live() || now.Sub(b.StartedAt) <= managerRunInterruptAfter {
		return b
	}
	cut := *b
	cut.Status, cut.Reason = runSkipped, "interrupted"
	return &cut
}

// SheetScope is the Home a sheet tool's call is for: the caller must be the bound
// Manager of a Home whose installed package declares a sheet, and a call inside a
// turn after a scan must be in one that is still running.
func (s *Store) SheetScope(authority ManagerAuthority) (Scope, error) {
	scope, err := s.authorizeManager(authority)
	if err != nil {
		return Scope{}, err
	}
	if !s.HasSheet(scope) {
		return Scope{}, ErrUnavailable
	}
	if scan := authority.Run.ScanID; scan != "" {
		run, found, err := s.proposalRun(scope, scan)
		if err != nil || !found || run.Status != runStarted {
			return Scope{}, ErrUnavailable
		}
	}
	return scope, nil
}

const managerFillSystemPrompt = `You are this Base's Manager, after a scan the owner just completed of a folder they fed to this Base.
Some of what this Base keeps has details that are not filled in yet. Ask for them with home_library_fill_sheet: the app's own assistant has them read, and the host checks and saves every value. You see no file, path or value.
Leave columns and rows out to ask for everything that needs it. Give request_key any short unique text.
Ask once. You are asked to describe the collection when the filling has ended. Stop as soon as the request is accepted.`

// managerFillPrompt is the turn's fill part: a count and the one tool.
func managerFillPrompt(unfilled int) managerTurnPrompt {
	return managerTurnPrompt{system: managerFillSystemPrompt, fill: true, tools: managerFillTools, steps: managerFillMaxSteps,
		user: fmt.Sprintf("%d of what this Base lists are not filled in yet.", unfilled)}
}

// fillReply is the part of the tool's answer the turn looks at.
func fillReply(result string) (id, state string) {
	var reply struct {
		ID    string `json:"fill_id"`
		State string `json:"state"`
	}
	if json.Unmarshal([]byte(result), &reply) != nil {
		return "", ""
	}
	return reply.ID, reply.State
}

// fillAccepted reports a request that is being worked on.
func fillAccepted(result string) bool {
	id, state := fillReply(result)
	return id != "" && (state == FillSubmitted || state == FillWorking)
}

// fillToOffer is how many rows this turn is told about: none when nothing can be
// filled now, whatever the reason.
func (r *ManagerRunner) fillToOffer(scope Scope) int {
	if r.host.Fills == nil || !r.library.HasSheet(scope) {
		return 0
	}
	status := r.host.Fills.Status(scope)
	if status == nil || status.Reason != "" {
		return 0
	}
	return status.Unfilled
}

// HandleFillEnded runs the brief of the Home's latest scan when a fill has ended
// and that scan has none. It returns at once.
func (r *ManagerRunner) HandleFillEnded(scope Scope, request FillRequest) {
	if r == nil || request.ID == "" {
		return
	}
	go r.briefAfterFill(context.Background(), scope, request.ID)
}

// briefIfFillEnded writes the brief when a fill ended since a moment.
func (r *ManagerRunner) briefIfFillEnded(ctx context.Context, scope Scope, since time.Time) {
	if r.host.Fills == nil {
		return
	}
	status := r.host.Fills.Status(scope)
	if status == nil || status.Request == nil {
		return
	}
	// Only a request that ran: one that needed its owner filled nothing.
	if request := status.Request; request.EndedAt != nil && request.StartedAt != nil && !request.EndedAt.Before(since) {
		r.briefAfterFill(ctx, scope, request.ID)
	}
}

// briefAfterFill is the second bounded turn: today's brief, with its own caps, at
// most once a scan. It does nothing while the first turn is still running (which
// then looks itself), when the scan is no longer the latest, when it already has
// a brief, or when the Home's details are off. A first turn cut off by a restart
// is over.
func (r *ManagerRunner) briefAfterFill(ctx context.Context, scope Scope, fillID string) {
	if err := r.writeBriefAfterFill(ctx, scope, fillID); err != nil {
		logger.Warn("Library Manager could not write the brief after a fill", logger.Fields{"home_id": scope.HomeID, "error": err.Error()})
	}
}

func (r *ManagerRunner) writeBriefAfterFill(ctx context.Context, scope Scope, fillID string) error {
	if r.library == nil || r.library.workspaces == nil || r.host.Model == nil || r.host.Tools == nil {
		return nil
	}
	doc, state, err := r.library.readSnapshot(scope)
	if err != nil {
		return err
	}
	if !r.briefAfterFillWanted(scope, doc, state) {
		return nil
	}
	scanID := doc.Digest.ScanID
	home, err := r.library.workspaces.Get(scope.HomeID)
	if err != nil || home == nil {
		return ErrUnavailable
	}
	authority, bound := boundHomeManager(state, home)
	if !bound {
		return nil
	}
	if _, err := r.library.authorizeManager(authority); err != nil {
		return err
	}
	chat, model, err := r.host.Model(ctx, scope.HomeID, authority.AgentName)
	if err != nil || chat == nil || strings.TrimSpace(model) == "" || !validText(model, 160) {
		return nil // The Home already says what it needs.
	}
	claimed, err := r.library.claimBriefAfterFill(scope, scanID, fillID, model)
	if err != nil || !claimed {
		return err
	}
	// Its own read of the Home's rules: one added since the first turn is here.
	rules := r.rulesForTurn(scope.HomeID)
	doc, state, err = r.library.readSnapshot(scope)
	if err != nil || doc.Digest == nil || doc.Digest.ScanID != scanID {
		return r.library.finishBriefAfterFill(scope, scanID, runSkipped, "superseded", 0, 0)
	}
	authority.Run = ManagerRunContext{ScanID: scanID, Model: model, Brief: true}
	turnCtx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	spent := &turnSpend{rules: rules, studio: state.GetHomeProfile().StudioRecommendationContext()}
	status, reason, _ := r.turn(turnCtx, authority, chat, model, r.briefPrompt(doc, state), spent)
	logger.Info("Library Manager brief after a fill", logger.Fields{"home_id": scope.HomeID, "scan_id": scanID, "fill_id": fillID,
		"status": status, "reason": reason, "tokens": spent.tokens})
	return r.library.finishBriefAfterFill(scope, scanID, status, reason, spent.tokens, spent.rulesGiven())
}

// briefAfterFillWanted says the latest scan's turn is over, it has no brief, and
// no second turn was ever started for it.
func (r *ManagerRunner) briefAfterFillWanted(scope Scope, doc Document, state *workspace.AssistantProgramState) bool {
	if doc.Digest == nil || !digestRootActive(doc, state, doc.Digest.RootID) || !detailsOn(state) {
		return false
	}
	if doc.CollectionBrief != nil && doc.CollectionBrief.ScanID == doc.Digest.ScanID {
		return false
	}
	run, found := findProposalRun(doc, doc.Digest.ScanID)
	return found && run.AfterFill == nil && (run.Status != runStarted || !r.turnIsLive(scope, run.ScanID))
}

// claimBriefAfterFill records the second turn as started, once a scan. The caller
// knows the first turn is not running here, so one still recorded as started was
// cut off by a restart, and is closed.
func (s *Store) claimBriefAfterFill(scope Scope, scanID, fillID, model string) (bool, error) {
	key, digest := "proposal-run-brief:"+scanID, proposalRunOpDigest(scope, scanID, "brief-after-fill")
	for attempt := 0; ; attempt++ {
		doc, err := s.Read(scope)
		if err != nil {
			return false, err
		}
		_, replay, err := s.mutateWithHomePolicy(scope, doc.Revision, operation{key: key, action: "proposal_run_brief_claim", digest: digest},
			func(state *workspace.AssistantProgramState, home *workspace.Workspace) bool {
				return s.providerWritable(scope, home)
			},
			func(current *Document) (string, error) {
				if current.Digest == nil || current.Digest.ScanID != scanID || s.tagTurnLive(*current) {
					return "", errNoRunChange
				}
				for i := range current.ProposalRuns {
					run := &current.ProposalRuns[i]
					if run.ScanID != scanID {
						continue
					}
					if run.AfterFill != nil {
						return "", errNoRunChange
					}
					at := s.now().UTC()
					if run.Status == runStarted {
						run.Status, run.Reason, run.FinishedAt = runSkipped, "interrupted", &at
						run.Proposals = min(runProposalCount(*current, run.ScanID), maxRunProposals)
					}
					run.AfterFill = &BriefAfterFill{FillID: fillID, Status: runStarted, Model: model, StartedAt: at}
					return scanID, nil
				}
				return "", errNoRunChange
			})
		switch {
		case errors.Is(err, errNoRunChange):
			return false, nil
		case errors.Is(err, ErrConflict) && attempt < 2:
			continue
		case err != nil:
			return false, err
		}
		return !replay, nil
	}
}

// finishBriefAfterFill closes the second turn's receipt. rules is how many
// rules its calls carried.
func (s *Store) finishBriefAfterFill(scope Scope, scanID, status, reason string, tokens, rules int) error {
	key, digest := "proposal-run-brief-finish:"+scanID, proposalRunOpDigest(scope, scanID, "brief-after-fill-finish")
	for attempt := 0; ; attempt++ {
		doc, err := s.Read(scope)
		if err != nil {
			return err
		}
		_, _, err = s.mutateWithHomePolicy(scope, doc.Revision, operation{key: key, action: "proposal_run_brief_finish", digest: digest}, nil,
			func(current *Document) (string, error) {
				for i := range current.ProposalRuns {
					run := &current.ProposalRuns[i]
					if run.ScanID != scanID || !run.AfterFill.live() {
						continue
					}
					at := s.now().UTC()
					if status == runFinished && !finishedRunReasons[reason] {
						reason = ""
					}
					run.AfterFill.Status, run.AfterFill.Reason, run.AfterFill.Tokens, run.AfterFill.FinishedAt = status, reason, max(tokens, 0), &at
					run.AfterFill.Rules = min(max(rules, 0), workspace.MaxWorkspaceRules)
					return scanID, nil
				}
				return "", errNoRunChange
			})
		switch {
		case errors.Is(err, errNoRunChange):
			return nil
		case errors.Is(err, ErrConflict) && attempt < 2:
			continue
		}
		return err
	}
}
