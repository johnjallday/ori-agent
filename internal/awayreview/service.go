// Package awayreview owns one explicitly confirmed, local file review. The
// browser can select a current offer, never grant access by path or agent.
package awayreview

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/homecategories"
)

var ErrChanged = errors.New("review the folders and managers again")
var keys = []string{"documents", "downloads", "desktop"}

type Scope struct {
	WorkspaceName                                 string `json:"-"` // display only; preserve existing proof identities on rename
	Workspace, Reference, Manager, Instance, Slug string
	Root                                          filesearch.AwayRoot
}

type Resolve func(ctx context.Context, owner, key string) (Scope, error)

func (scope Scope) proof(owner, key string) string {
	data, _ := json.Marshal(scope)
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+key+"\x00"+string(data))))
}

type Selection struct {
	Share    string `json:"share,omitempty"`
	Key      string `json:"key"`
	Proof    string `json:"proof"`
	Contents bool   `json:"contents"`
}

type Request struct {
	CategoryOffer  string             `json:"category_offer,omitempty"`
	WorkspaceIdeas []string           `json:"workspace_ideas,omitempty"`
	Collection     *CollectionRequest `json:"collection,omitempty"`
	Definition     *Definition        `json:"definition,omitempty"`
	SavedScan      *ScanRef           `json:"saved_scan,omitempty"`
	Choice         *FolderChoice      `json:"choice,omitempty"`
	Criteria       *Criteria          `json:"criteria,omitempty"`
	Citation       *FileRef           `json:"citation,omitempty"`
	Approval       string             `json:"approval,omitempty"`
	MatchOffset    int                `json:"match_offset,omitempty"`
	References     *ReferenceFilter   `json:"references,omitempty"`
	Connection     *ConnectionEdit    `json:"connection,omitempty"`
	Sharing        *Sharing           `json:"sharing,omitempty"`
	Withdraw       string             `json:"withdraw,omitempty"`
	AI             *AIConsent         `json:"ai,omitempty"`
	Action         string             `json:"action"`
	KeepRunning    bool               `json:"keep_running,omitempty"`
	Revision       string             `json:"revision,omitempty"`
	Selected       []Selection        `json:"selected,omitempty"`
	Offsets        map[string]int     `json:"offsets,omitempty"`
	File           *FileRequest       `json:"file,omitempty"`
	Review         string             `json:"review,omitempty"`
}

type Folder struct {
	Selection
	visit         string
	Location      string     `json:"location,omitempty"`
	Slug          string     `json:"slug,omitempty"`
	Workspace     string     `json:"workspace,omitempty"`
	WorkspaceName string     `json:"workspace_name,omitempty"`
	Findings      []Finding  `json:"findings,omitempty"`
	Decisions     []Decision `json:"decisions,omitempty"`
	Earlier       bool       `json:"earlier,omitempty"`
	Offset        int        `json:"offset,omitempty"`
	Next          int        `json:"next,omitempty"`
	Manager       string     `json:"manager,omitempty"`
	Problem       string     `json:"problem,omitempty"`
	Exclusions    int        `json:"exclusions,omitempty"`
	Progress      *Progress  `json:"progress,omitempty"`
}

type View struct {
	CategoryResults []categoryResult            `json:"category_results,omitempty"`
	CategoryOffer   string                      `json:"category_offer,omitempty"`
	Tickets         []homecategories.TicketView `json:"tickets,omitempty"`
	Unattended      bool                        `json:"unattended,omitempty"`
	WorkspaceIdeas  []WorkspaceIdea             `json:"workspace_ideas,omitempty"`
	Suggesting      bool                        `json:"suggesting,omitempty"`
	Collections     []Collection                `json:"collections,omitempty"`
	Collection      *CollectionView             `json:"collection,omitempty"`
	SavedScans      []Definition                `json:"saved_scans,omitempty"`
	Choice          *FolderPreview              `json:"choice,omitempty"`
	Matches         *ScanMatches                `json:"matches,omitempty"`
	Help            *ScanHelp                   `json:"help,omitempty"`
	Scan            bool                        `json:"scan,omitempty"`
	LastScan        string                      `json:"last_scan,omitempty"`
	References      *ReferenceIndex             `json:"references,omitempty"`
	Discovery       *Discovery                  `json:"discovery,omitempty"`
	History         []Review                    `json:"history,omitempty"`
	Pending         int                         `json:"pending,omitempty"`
	Review          string                      `json:"review,omitempty"`
	AI              *AIView                     `json:"ai,omitempty"`
	Revision        string                      `json:"revision"`
	Folders         []Folder                    `json:"folders"`
	State           string                      `json:"state,omitempty"`
	Reason          string                      `json:"reason,omitempty"`
	Saved           bool                        `json:"saved,omitempty"`
	Records         bool                        `json:"records,omitempty"`
	KeepRunning     bool                        `json:"keep_running,omitempty"`
}

type session struct {
	Categories        *categoryVisit `json:",omitempty"`
	update            *homecategories.Document
	IdeaRows          map[string][]int64 `json:",omitempty"`
	WorkspaceIdeas    []string           `json:",omitempty"`
	persisted         string             // last durable snapshot for compare-and-swap across workers
	Saved             *savedVisit        `json:",omitempty"`
	Claim             string             `json:",omitempty"` // rotates on resume even when every setting stays the same
	Criteria          *Criteria          `json:",omitempty"`
	AI                *AIView            `json:",omitempty"`
	ID, State, Reason string
	Started, Ended    string
	Selected          []Selection
	KeepRunning       bool
}

type Service struct {
	mu        sync.Mutex
	db        *sql.DB
	resolve   Resolve
	revision  string // changes on each transition and restart; invalidates old confirmation forms
	host      Host
	worker    *worker
	approval  scanApproval
	choice    pendingFolder
	chosen    chosenScans
	picking   bool
	chats     []*chatScan // live drawer requests; never restored from scan or conversation history
	closed    bool
	idle      func() time.Duration
	resources func(ctx context.Context, manual bool) sample
	review    func(context.Context, string, session) error
}

func New(db *sql.DB, resolve Resolve, host Host) *Service {
	s := &Service{db: db, resolve: resolve, revision: uuid.NewString(), host: host, idle: idleTime, resources: resources}
	s.review = s.reviewFiles
	if db != nil && host.ChosenRoot != nil {
		s.chosen.recover = true
		// Fail closed and retry on the first command if storage is busy.
		_ = s.cleanChosen(context.Background())
	}
	return s
}

func (s *Service) load(ctx context.Context, owner string) (session, error) {
	return s.loadFrom(ctx, s.db, owner)
}

func (s *Service) loadFrom(ctx context.Context, db queryRower, owner string) (session, error) {
	var raw string
	var run session
	err := db.QueryRowContext(ctx, `SELECT session FROM away_sessions WHERE owner=?`, owner).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return run, nil
	}
	if err != nil {
		return run, err
	}
	err = json.Unmarshal([]byte(raw), &run)
	if err == nil && run.chosen() {
		run.Criteria = nil
		if q := s.chosenCriteria(owner, run.ID); q != "" {
			err = json.Unmarshal([]byte(q), &run.Criteria)
		}
	}
	run.persisted = raw
	return run, err
}

// An old worker must never recreate a dismissed session or overwrite a
// withdrawal, even if another Ori process owns the newer transition.
func (s *Service) transition(ctx context.Context, owner string, run *session) error {
	return s.persist(ctx, owner, run, "")
}

func (s *Service) persist(ctx context.Context, owner string, run *session, completed string) error {
	if run.persisted == "" {
		run.Started = timestamp()
	}
	if run.State == "complete" && run.Ended == "" {
		run.Ended = timestamp()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if run.update != nil {
		if _, err := homecategories.SaveTo(ctx, tx, run.Categories.Scope, *run.update); err != nil {
			return ErrChanged
		}
	}
	if run.persisted == "" && run.Saved != nil {
		if err := run.bindSaved(ctx, tx, owner); err != nil {
			return err
		}
	}
	durable := *run
	if durable.chosen() {
		durable.Criteria, durable.Saved = nil, nil
	}
	data, err := json.Marshal(durable)
	if err != nil {
		return err
	}
	if run.persisted == "" {
		// Completion already archived the visit. Release only the exact completed
		// session we offered to end, atomically with the new confirmation.
		if completed != "" {
			if err := changedOne(tx.ExecContext(ctx, `DELETE FROM away_sessions WHERE owner=? AND session=?`, owner, completed)); err != nil {
				return err
			}
		}
		err = changedOne(tx.ExecContext(ctx, `INSERT OR IGNORE INTO away_sessions(owner,session) VALUES(?,?)`, owner, string(data)))
		if err == nil {
			err = advanceEpoch(ctx, tx, owner, nil)
		}
		// A shallower review or a new manager/root retires prior sharing at
		// activation, even if the new walk is interrupted before inventory.
		for _, sel := range run.Selected {
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `DELETE FROM away_sharing WHERE owner=? AND key=? AND (scope<>? OR NOT ?)`, owner, sel.Key, sel.Proof, sel.Contents)
		}
	} else {
		err = changedOne(tx.ExecContext(ctx, `UPDATE away_sessions SET session=? WHERE owner=? AND session=?`, string(data), owner, run.persisted))
	}
	if err == nil && run.State == "complete" {
		err = archive(ctx, tx, owner, *run)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err == nil {
		run.persisted = string(data)
		run.update = nil
	}
	return err
}

func (s *Service) offer(ctx context.Context, owner, key string) Folder {
	f := Folder{Selection: Selection{Key: key}}
	scope, err := s.resolve(ctx, owner, key)
	if err != nil || scope.Manager == "" || scope.Workspace == "" || scope.Instance == "" || scope.Reference == "" || scope.Root.Witness == "" {
		f.Problem = "Check the folder and its manager in Quick setup."
		if errors.Is(err, filesearch.ErrRoot) {
			f.Problem = "Local folder unavailable or protected."
		}
		return f
	}
	f.Proof = scope.proof(owner, key)
	f.Manager = scope.Manager
	f.Slug = scope.Slug
	f.Workspace = scope.Workspace
	f.WorkspaceName = scope.WorkspaceName
	f.Exclusions = len(scope.Root.Exclude)
	return f
}

func (s *Service) Do(ctx context.Context, owner string, r Request) (View, error) {
	// Include time spent waiting for the lock and validating the selection
	// when looking for input after the confirmation gesture.
	confirmed := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.doLocked(ctx, owner, r, confirmed)
}

// Chat starts and their one-use decisions share the ordinary review lock.
func (s *Service) doLocked(ctx context.Context, owner string, r Request, confirmed time.Time) (View, error) {
	var v View
	categories := r.CategoryOffer != ""
	if categories && (r.Action != "activate" || r.KeepRunning || r.SavedScan != nil) {
		return v, ErrChanged
	}
	if r.WorkspaceIdeas != nil && (r.Action != "activate" || r.SavedScan != nil || len(r.WorkspaceIdeas) > len(keys)) {
		return v, ErrChanged
	}
	if s.closed || owner == "" || (r.Action != "activate" && r.Action != "scan" && r.Selected != nil) || (r.Action != "activate" && r.AI != nil) || (r.File != nil) != (r.Action == "file") {
		return v, ErrChanged
	}
	if err := s.cleanChosen(ctx); err != nil {
		return v, err
	}
	savedStart := (r.Action == "scan" || r.Action == "activate") && r.SavedScan != nil
	if (r.Definition != nil) != (r.Action == "scan-save") || (r.SavedScan != nil) != (r.Action == "scan-delete" || savedStart) || (savedStart && r.Criteria != nil) {
		return v, ErrChanged
	}
	chosenStart := r.Action == "scan" && r.Choice != nil
	if (r.Choice != nil) != (r.Action == "scan-review" || r.Action == "scan-discard" || chosenStart) || (chosenStart && r.Selected != nil) {
		return v, ErrChanged
	}
	if r.Criteria != nil && (r.Action != "scan" || !r.Criteria.valid()) {
		return v, ErrChanged
	}
	if (r.Sharing != nil) != (r.Action == "share") || (r.Withdraw != "") != (r.Action == "withdraw") {
		return v, ErrChanged
	}
	scanCommand := r.Action == "scan-pause" || r.Action == "scan-resume" || r.Action == "scan-stop"
	if r.MatchOffset != 0 && (r.Action != "scan-report" || r.MatchOffset < 0 || r.MatchOffset%matchPage != 0) {
		return v, ErrChanged
	}
	decision := r.Action == "scan-send" || r.Action == "scan-decline"
	help := r.Action == "scan-preview" || decision
	if (r.Approval != "") != decision || (help && r.Revision != s.revision) {
		return v, ErrChanged
	}
	inspection := r.Action == "scan-inspect" || r.Action == "scan-reference" || help
	if (r.Citation != nil) != inspection || (inspection && (r.Citation.Row <= 0 || r.Citation.Stamp == "" || r.Citation.Review != "")) {
		return v, ErrChanged
	}
	explorer := r.Action == "references" || r.Action == "connections" || r.Action == "scan-report" || inspection
	if (r.References != nil) != (r.Action == "references") || (r.References != nil && !r.References.valid()) || (explorer && r.Review == "") {
		return v, ErrChanged
	}
	if (r.Connection != nil) != (r.Action == "connection") || (r.Review != "" && !scanCommand && r.Action != "history" && !explorer && r.Action != "stop-discovery" && r.Action != "share" && r.Action != "connection") {
		return v, ErrChanged
	}
	if (r.Collection != nil) != (r.Action == "collection") {
		return v, ErrChanged
	}
	if r.Action != "collection" && r.Action != "scan-library" && r.Action != "scan-options" && r.Action != "view" && r.Action != "summary" && r.Action != "report" && r.Action != "history" && !explorer && r.Action != "file" && r.Revision != s.revision {
		return v, ErrChanged
	}
	if r.KeepRunning && r.Action != "activate" && r.Action != "resume" {
		return v, ErrChanged
	}
	for key, offset := range r.Offsets {
		if (r.Action != "view" && r.Action != "records" && r.Action != "history") || !slices.Contains(keys, key) || offset < 0 || offset%pageSize != 0 {
			return v, ErrChanged
		}
	}
	run, err := s.load(ctx, owner)
	if err != nil {
		return v, err
	}
	if run.ID != "" && run.State != "complete" {
		if s.worker != nil && s.worker.id == run.ID && s.worker.claim == run.Claim {
			run.State, run.Reason = s.worker.status()
		} else {
			run.State, run.Reason = "paused", "Ori restarted. Resume this review when you’re ready."
		}
	}
	v.Unattended = run.Categories != nil
	if v.Unattended && r.KeepRunning {
		return v, ErrChanged
	}
	v.Scan = isScan(run.ID)
	if scanCommand && (!v.Scan || r.Review != run.ID) {
		return View{}, ErrChanged
	}
	switch r.Action {
	case "collection":
		return s.collection(ctx, owner, run, r)
	case "scan-library":
		definitions, err := s.savedScans(ctx, owner)
		return View{Revision: s.revision, SavedScans: definitions}, err
	case "scan-save", "scan-delete":
		if err := s.changeDefinition(ctx, owner, r); err != nil {
			return View{}, err
		}
		s.revision = uuid.NewString()
		return View{Revision: s.revision}, nil
	case "scan-pick", "scan-review", "scan-discard":
		if run.ID != "" && run.State != "complete" {
			return View{}, ErrChanged
		}
		return s.previewFolder(ctx, owner, r)
	case "scan-options":
		return s.scanOptions(ctx, owner, run)
	case "scan-preview", "scan-send", "scan-decline":
		return s.scanHelp(ctx, owner, r)
	case "scan-reference":
		return s.chosenReference(ctx, owner, r)
	case "scan-inspect":
		matches, err := s.inspectMatch(ctx, owner, r)
		return View{Revision: s.revision, Matches: matches}, err
	case "connection":
		if run.State == "waiting" || run.State == "running" {
			return View{}, ErrChanged
		}
		if err := s.decideConnection(ctx, owner, run, r.Review, *r.Connection); err != nil {
			return View{}, err
		}
		s.revision = uuid.NewString()
		return View{Revision: s.revision}, nil
	case "share", "withdraw":
		if err := s.changeSharing(ctx, owner, run, r); err != nil {
			return View{}, err
		}
		s.revision = uuid.NewString()
		return View{Revision: s.revision}, nil
	case "file":
		if r.File.Edit != nil {
			if r.Revision != s.revision || r.File.Ref == nil || r.File.Source != "" || run.State == "running" || run.State == "waiting" {
				return View{}, ErrChanged
			}
			// A pause may still be joining its canceled reader.
			if run.State == "paused" && s.worker != nil && s.worker.id == run.ID {
				s.worker.stop()
			}
		}
		return s.inspect(ctx, owner, run, *r.File)
	case "report":
		var archived bool
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_history WHERE owner=?)`, owner).Scan(&archived); err != nil {
			return v, err
		}
		if run.ID != "" || archived {
			return s.history(ctx, owner, run, r)
		}
		// Older installations have current records, not dated summaries.
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_coverage WHERE owner=?)`, owner).Scan(&v.Records); err != nil {
			return View{}, err
		}
	case "history", "references", "connections", "scan-report":
		return s.history(ctx, owner, run, r)
	case "summary":
		// Bind the toolbar switch to the displayed session without looking
		// up folders or exposing names, managers or findings to Today.
		v = View{Unattended: run.Categories != nil, Revision: s.revision, State: run.State, Reason: run.Reason, KeepRunning: run.KeepRunning, Scan: isScan(run.ID)}
		err = s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_coverage WHERE owner=? UNION ALL SELECT 1 FROM away_history WHERE owner=?)`, owner, owner).Scan(&v.Saved)
		return v, err
	case "records", "view":
		if v.Scan && run.State == "complete" {
			run = session{} // Away may offer a fresh review or inspect its records.
		}
		if r.Action == "records" && run.ID != "" {
			return v, ErrChanged
		}
	case "scan", "activate":
		scan := r.Action == "scan"
		if run.ID != "" && (run.State != "complete" || (!scan && !v.Scan)) {
			return v, ErrChanged
		}
		if (s.worker != nil && s.worker.id != run.ID) || (!chosenStart && !categories && len(r.Selected) == 0) || len(r.Selected) > len(keys) {
			return v, ErrChanged
		}
		seen := map[string]bool{}
		for _, sel := range r.Selected {
			if (scan && sel.Share != "") || !slices.Contains(keys, sel.Key) || seen[sel.Key] || sel.Proof == "" || sel.Proof != s.offer(ctx, owner, sel.Key).Proof {
				return v, ErrChanged
			}
			seen[sel.Key] = true
		}
		// A discovery choice can narrow this activation, never add a folder
		// or grant contents, AI access, or sharing on a saved scan.
		for _, key := range r.WorkspaceIdeas {
			if !seen[key] {
				return v, ErrChanged
			}
			delete(seen, key)
		}
		var picked pendingFolder
		if chosenStart {
			picked, err = s.takeChoice(ctx, owner, r, true)
			if err != nil {
				return v, err
			}
		}
		ai, err := s.consent(r.Selected, r.AI)
		if err != nil {
			return v, err
		}
		if s.worker != nil {
			s.worker.stop()
		}
		previous := run.persisted
		run = session{ID: uuid.NewString(), State: "waiting", Reason: "Checking this Mac.", Selected: r.Selected, WorkspaceIdeas: slices.Clone(r.WorkspaceIdeas), KeepRunning: scan || r.KeepRunning, AI: ai}
		if scan {
			run.ID = scanPrefix + run.ID
			run.Criteria = r.Criteria
		}
		if chosenStart {
			run.Selected = []Selection{{Key: chosenKey, Proof: run.ID, Contents: picked.Contents}}
		}
		if savedStart {
			run.Saved = &savedVisit{Definition: Definition{ScanRef: *r.SavedScan}}
		}
		if categories {
			if err := s.claimCategories(ctx, owner, &run, r.CategoryOffer); err != nil {
				return v, err
			}
		}
		if err = s.persist(ctx, owner, &run, previous); err != nil {
			return v, err
		}
		if chosenStart {
			s.retireChosen(func(old *chosenScan) bool {
				return old.owner == owner && (old.root.Overlaps(picked.root) || (run.Saved != nil && old.saved.ID == run.Saved.Definition.ID))
			})
			s.bindChosen(run, picked)
		}
		s.start(owner, run, confirmed)
		s.revision = uuid.NewString()
		if scan {
			// Do not turn an accepted start into a 503 if a subsequent coverage
			// read fails. The first poll will fetch the actual checkpoints.
			ack := View{Revision: s.revision, Review: run.ID, Scan: true, State: run.State, Reason: run.Reason}
			for _, sel := range run.Selected {
				ack.Folders = append(ack.Folders, Folder{Selection: sel})
			}
			return ack, nil
		}
	case "disable-ai":
		if run.AI == nil {
			return v, ErrChanged
		}
		if s.worker != nil && s.worker.id == run.ID {
			s.worker.stop()
			s.worker = nil
		}
		// Completion may have won the race with cancellation.
		latest, err := s.load(ctx, owner)
		if err != nil || latest.ID != run.ID || latest.AI == nil {
			return v, ErrChanged
		}
		run = latest
		if run.State != "complete" {
			run.State, run.Reason = "paused", "AI off. Resume for local review only."
		}
		run.AI = nil
		for i := range run.Selected {
			run.Selected[i].Share = ""
		}
		if err = s.transition(ctx, owner, &run); err != nil {
			return v, err
		}
		s.revision = uuid.NewString()
	case "pause", "scan-pause":
		if v.Scan != scanCommand {
			return v, ErrChanged
		}
		// Moving the pointer to the switch can itself pause an ordinary
		// review before the click reaches us. Off is already satisfied.
		if run.State == "paused" || run.State == "complete" {
			break
		}
		if (run.State != "waiting" && run.State != "running") || s.worker == nil || s.worker.id != run.ID {
			return v, ErrChanged
		}
		// Join the reader before acknowledging Off. Completion can win
		// this race; never turn a finished review back into resumable work.
		s.worker.stop()
		run.State, run.Reason = s.worker.status()
		if run.State != "complete" {
			run.State, run.Reason = "paused", "Paused. Your progress is saved."
			s.worker.set(run.State, run.Reason)
		}
		s.revision = uuid.NewString()
	case "resume", "scan-resume":
		if v.Scan != scanCommand || run.State != "paused" || (s.worker != nil && s.worker.id != run.ID) {
			return v, ErrChanged
		}
		if s.worker != nil {
			s.worker.stop()
		}
		// An unavailable selection at resume is terminal for this run,
		// even if a drive reconnects during the quiet period.
		for _, sel := range run.Selected {
			if _, ok := s.current(ctx, owner, sel); !ok {
				if run.chosen() {
					return View{}, ErrChanged
				}
				if err = s.skip(ctx, owner, run, sel); err != nil {
					return v, err
				}
			}
		}
		// A second process cannot see our in-memory worker. A unique claim
		// makes identical resumes invalidate the previous worker's CAS too.
		if run.Categories != nil {
			if err := s.claimCategories(ctx, owner, &run, ""); err != nil {
				return v, err
			}
		}
		if run.Criteria != nil || run.chosen() || run.Categories != nil {
			run.Claim = uuid.NewString()
		}
		run.State, run.Reason, run.KeepRunning = "waiting", "Checking this Mac.", scanCommand || r.KeepRunning
		if err = s.transition(ctx, owner, &run); err != nil {
			return v, err
		}
		s.start(owner, run, confirmed)
		s.revision = uuid.NewString()
	case "stop-discovery":
		if r.Review == "" || r.Review != run.ID || len(run.WorkspaceIdeas) == 0 || v.Scan {
			return v, ErrChanged
		}
		// Never let a joining worker publish ideas after a withdrawal.
		// A restart also presents an unfinished review as paused.
		if s.worker != nil && s.worker.id == run.ID {
			s.worker.stop()
			s.worker = nil
		}
		latest, err := s.load(ctx, owner)
		if err != nil || latest.ID != run.ID || len(latest.WorkspaceIdeas) == 0 {
			return v, ErrChanged
		}
		run = latest
		if run.State != "complete" {
			run.State, run.Reason = "paused", "Workspace ideas off. Resume the review when you’re ready."
		}
		run.WorkspaceIdeas, run.IdeaRows = nil, nil
		if err := s.transition(ctx, owner, &run); err != nil {
			return v, err
		}
		s.revision = uuid.NewString()
		return View{Revision: s.revision}, nil
	case "forget":
		if s.worker != nil && s.worker.id == run.ID {
			s.worker.stop()
			s.worker = nil
		}
		s.choice = pendingFolder{}
		s.retireChosen(func(old *chosenScan) bool { return old.owner == owner })
		if err = s.forget(ctx, owner); err != nil {
			return v, err
		}
		run = session{}
		s.revision = uuid.NewString()
	case "dismiss", "scan-stop":
		if v.Scan != scanCommand || run.ID == "" {
			return v, ErrChanged
		}
		if s.worker != nil && s.worker.id == run.ID {
			s.worker.stop()
			s.worker = nil
		}
		if err = s.end(ctx, owner, run.ID); err != nil {
			return v, err
		}
		s.revision = uuid.NewString()
		if scanCommand {
			// The archive, not a pre-cancellation worker status, owns the outcome.
			return View{Revision: s.revision, Review: run.ID, Scan: true}, nil
		}
		run = session{}
	default:
		return v, ErrChanged
	}
	if scanCommand {
		return s.scanOptions(ctx, owner, run)
	}
	v.Unattended = run.Categories != nil
	v.Scan = isScan(run.ID)
	if v.AI, err = s.aiView(ctx, owner, run); err != nil {
		return View{}, err
	}
	v.Revision, v.State, v.Reason, v.KeepRunning = s.revision, run.State, run.Reason, run.KeepRunning
	if err = s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_coverage WHERE owner=? UNION ALL SELECT 1 FROM away_history WHERE owner=?)`, owner, owner).Scan(&v.Saved); err != nil {
		return View{}, err
	}
	if run.ID == "" {
		if !v.Records && r.Action != "records" {
			s.offerCategories(ctx, owner, &v)
			v.SavedScans, err = s.savedScans(ctx, owner)
			if err != nil {
				return View{}, err
			}
		}
		for _, key := range keys {
			run.Selected = append(run.Selected, Selection{Key: key})
		}
	}
	for _, sel := range run.Selected {
		f, err := s.folder(ctx, owner, run, sel, v.Records || r.Action == "records", r.Offsets[sel.Key])
		if err != nil {
			return View{}, err
		}
		v.Folders = append(v.Folders, f)
	}
	return v, nil
}
