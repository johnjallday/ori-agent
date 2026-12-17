package projectlibrary

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A read the owner asks for from the list of a Home: the reading part of the
// Manager's turn after a scan, with the same caps, the same receipt and the
// Home's rules, on the saved listing only. It starts no scan. A Home has one
// read at a time: a second press, or a scan's own turn, does not start
// another (docs/architecture/home-sheet.md, "A read the owner asks for").

const (
	// RunModeRead marks the receipt of a read the owner asked for. Its scan ID
	// is readRunPrefix and an ID of its own: it names no scan.
	RunModeRead   = "read"
	readRunPrefix = "read-"
	// maxAskNote bounds what the owner typed for the read: a rule's length.
	maxAskNote = workspace.RuleMaxChars
)

var (
	// ErrReadBusy: the Home's Manager is already in a turn (a read, or the turn
	// after a scan). Nothing new starts.
	ErrReadBusy = errors.New("the Base's manager is already reading")
	// ErrNothingToRead: every listed candidate is covered by a reading or the
	// owner's choice, or the owner cleared the reading.
	ErrNothingToRead = errors.New("every listed folder is covered by a reading")
	// ErrNoManager: the Home has no bound Manager to ask.
	ErrNoManager = errors.New("the Base has no manager")
	// ErrNoGuidance: the Manager's skill from its installed package could not
	// be read, and the judgement of a reading is the package's.
	ErrNoGuidance = errors.New("the manager's skill from its plugin could not be read")
)

// ReadingAsked is the owner's last asked read, as the Home shows it.
type ReadingAsked struct {
	Status     string     `json:"status"`
	Reason     string     `json:"reason,omitempty"`
	AgentName  string     `json:"agent_name,omitempty"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

// readRun reports a receipt of a read the owner asked for.
func readRun(run ProposalRun) bool {
	return run.Mode == RunModeRead && strings.HasPrefix(run.ScanID, readRunPrefix)
}

// lastAsked is the newest asked read's receipt, as presented now.
func (s *Store) lastAsked(doc Document) *ReadingAsked {
	var newest *ProposalRun
	for i, run := range doc.ProposalRuns {
		if readRun(run) && (newest == nil || run.StartedAt.After(newest.StartedAt)) {
			newest = &doc.ProposalRuns[i]
		}
	}
	if newest == nil {
		return nil
	}
	run := s.presentRun(*newest)
	return &ReadingAsked{Status: run.Status, Reason: run.Reason, AgentName: run.AgentName, StartedAt: run.StartedAt,
		FinishedAt: run.FinishedAt}
}

// liveTurnReceipt reports a turn of the Home's Manager still running: a
// receipt started and not past its deadline.
func (s *Store) liveTurnReceipt(doc Document) bool {
	for _, run := range doc.ProposalRuns {
		if current := s.presentRun(run); current.Status == runStarted || current.AfterFill.live() {
			return true
		}
	}
	return false
}

// askedReadLive reports an asked read still running for the Home.
func (s *Store) askedReadLive(doc Document) bool {
	for _, run := range doc.ProposalRuns {
		if readRun(run) && s.presentRun(run).Status == runStarted {
			return true
		}
	}
	return false
}

// uncoveredNow is how many listed candidates of the Home's connected, active
// linked folders no reading or choice reaches.
func (d Document) uncoveredNow(state *workspace.AssistantProgramState) int {
	total := 0
	for _, root := range d.Roots {
		if digestRootActive(d, state, root.ID) {
			total += d.uncoveredCandidates(root.ID)
		}
	}
	return total
}

// askLocks keeps two presses on one Home in this process from both starting.
var askLocks sync.Map

// AskReading starts a read the owner asked for and returns its receipt, still
// started: the read runs on after this returns, and its receipt says when it
// ended. note is what the owner typed in the review, "" for none.
func (r *ManagerRunner) AskReading(ctx context.Context, homeID, note string) (ProposalRun, error) {
	note = strings.Join(strings.Fields(note), " ")
	if len([]rune(note)) > maxAskNote || !validText(note, 4*maxAskNote) {
		return ProposalRun{}, ErrConflict
	}
	home, state, scope, err := r.homeScope(homeID)
	if err != nil {
		return ProposalRun{}, err
	}
	if !r.library.HasSheet(scope) {
		return ProposalRun{}, ErrUnavailable
	}
	authority, bound := boundHomeManager(state, home)
	if !bound {
		return ProposalRun{}, ErrNoManager
	}
	if _, err := r.library.authorizeManager(authority); err != nil {
		return ProposalRun{}, err
	}
	if r.host.Model == nil || r.host.Tools == nil || r.host.Guidance == nil {
		return ProposalRun{}, ErrNoManagerModel
	}
	chat, model, modelErr := r.host.Model(ctx, homeID, authority.AgentName)
	if modelErr != nil || chat == nil || strings.TrimSpace(model) == "" || !validText(model, 160) {
		return ProposalRun{}, ErrNoManagerModel
	}
	guidance := strings.TrimSpace(r.host.Guidance(ctx, authority))
	if guidance == "" {
		return ProposalRun{}, ErrNoGuidance
	}
	lock, _ := askLocks.LoadOrStore(homeID, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	doc, current, err := r.library.readSnapshot(scope)
	if err != nil {
		return ProposalRun{}, err
	}
	if r.library.liveTurnReceipt(doc) {
		return ProposalRun{}, ErrReadBusy
	}
	uncovered := doc.uncoveredNow(current)
	if uncovered == 0 {
		return ProposalRun{}, ErrNothingToRead
	}
	started := r.library.now().UTC()
	run, claimed, err := r.library.claimProposalRun(scope, ProposalRun{ScanID: readRunPrefix + newID(), Status: runStarted,
		Mode: RunModeRead, AgentName: authority.AgentName, Model: model, StartedAt: started})
	if err != nil {
		return ProposalRun{}, err
	}
	if !claimed {
		return ProposalRun{}, ErrReadBusy
	}
	done := r.liveTurn(scope, run.ScanID)
	go func() {
		defer done()
		r.readNow(scope, authority, chat, model, run.ScanID, uncovered, guidance, note, current.GetHomeProfile().StudioRecommendationContext())
	}()
	return run, nil
}

// readNow is the asked read itself, after its receipt was claimed.
func (r *ManagerRunner) readNow(scope Scope, authority ManagerAuthority, chat ManagerChat, model, readID string,
	uncovered int, guidance, note, studio string) {
	ctx, cancel := context.WithTimeout(context.Background(), r.timeout)
	defer cancel()
	spent := &turnSpend{rules: r.rulesForTurn(scope.HomeID), studio: studio}
	authority.Run = ManagerRunContext{ScanID: readID, Model: model}
	logger.Info("Library Manager is asked for a reading", logger.Fields{"home_id": scope.HomeID, "read_id": readID, "candidates": uncovered})
	status, reason, _ := r.turn(ctx, authority, chat, model, managerAskPrompt(uncovered, guidance, note), spent)
	run, err := r.library.finishProposalRun(scope, readID, status, reason, spent.tokens, spent.rulesGiven())
	fields := logger.Fields{"home_id": scope.HomeID, "read_id": readID, "status": run.Status, "reason": run.Reason,
		"tokens": spent.tokens}
	if err != nil {
		fields["error"] = err.Error()
		logger.Warn("Library Manager asked reading did not record its end", fields)
		return
	}
	logger.Info("Library Manager asked reading recorded", fields)
}

// managerAskSystemPrompt is the reading's instructions for a read the owner
// asked for: the same as after a scan but for its first line.
var managerAskSystemPrompt = strings.Replace(managerReadingSystemPrompt,
	"after a scan the owner just completed of a folder they fed to this Base.",
	"and the owner asked you just now to read the folders they fed to this Base.", 1)

// managerAskPrompt is an asked read's phase: the reading's tools, its steps
// and the package's guidance, with what the owner typed, quoted as theirs.
func managerAskPrompt(uncovered int, guidance, note string) managerTurnPrompt {
	user := fmt.Sprintf("%d listed candidates in the fed folders have no ruling yet.", uncovered)
	if note != "" {
		user += fmt.Sprintf(" The owner looked at your last suggestion and wrote, in their own words: %q", note)
	}
	return managerTurnPrompt{system: managerAskSystemPrompt + guidance, reading: true, tools: managerReadingTools,
		steps: managerReadingMaxSteps, user: user}
}

// homeScope resolves a Home the runner may act for.
func (r *ManagerRunner) homeScope(homeID string) (*workspace.Workspace, *workspace.AssistantProgramState, Scope, error) {
	if r == nil || r.library == nil || r.library.workspaces == nil || homeID == "" || !validText(homeID, 160) {
		return nil, nil, Scope{}, ErrUnavailable
	}
	home, err := r.library.workspaces.Get(homeID)
	if err != nil || home == nil {
		return nil, nil, Scope{}, ErrUnavailable
	}
	state := home.GetAssistantProgramState()
	if state == nil || len(state.ProjectLibrary) == 0 {
		return nil, nil, Scope{}, ErrUnavailable
	}
	key := state.Key.Normalize()
	scope := Scope{OwnerUserID: home.OwnerUserID, HomeID: home.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	if !scope.valid() || key.OwnerUserID != home.OwnerUserID {
		return nil, nil, Scope{}, ErrUnavailable
	}
	return home, state, scope, nil
}
