package folderagent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// DefaultBrief prefills the card's "What should it do?" field (PRD FR1).
const DefaultBrief = "Find out what's here and set it up"

// choiceTTL is how long a chosen folder waits for Start.
const choiceTTL = 30 * time.Minute

// progressEvery throttles progress writes during a walk.
const progressEvery = 250 * time.Millisecond

// Errors the HTTP layer maps to plain sentences.
var (
	ErrChoiceLost   = errors.New("folderagent: the folder choice expired")
	ErrUnavailable  = errors.New("folderagent: unavailable")
	ErrNotOwner     = errors.New("folderagent: not this user's workspace")
	ErrWrongState   = errors.New("folderagent: the report is not waiting for this")
	ErrStageNotYet  = errors.New("folderagent: this stage cannot be set up yet")
	ErrNothingToSet = errors.New("folderagent: nothing to set up")
)

// Refusal is a creation refusal shown on the card in its existing sentence
// (the anchor refusals, PRD FR3).
type Refusal struct {
	Code      string        `json:"code"`
	Message   string        `json:"message"`
	Status    int           `json:"-"`
	Duplicate *WorkspaceRef `json:"duplicate,omitempty"`
}

func (r *Refusal) Error() string { return r.Message }

// WorkspaceRef names a workspace for an Open it link.
type WorkspaceRef struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Route string `json:"route,omitempty"`
}

// CreateRequest is the anchored workspace Start creates.
type CreateRequest struct {
	OwnerUserID string
	ParentID    string // verified Home of a scoped hire; never supplied to Start by the browser
	Name        string
	AnchorPath  string
	Mission     string
	// AgentName is the agent the owner hired on the card: one of their own
	// agents (BindExisting), or a new one created with Provider, Model and
	// Mandate (empty model: the store's default).
	AgentName        string
	BindExisting     bool
	Provider         string
	Model            string
	Mandate          string
	Character        string
	CharacterVersion int
}

// Created is what the creation made.
type Created struct {
	ID        string
	Name      string
	Slug      string
	AgentName string
	// Nested names the workspace whose anchor already contains this folder
	// (allowed, shown as a hint).
	Nested *WorkspaceRef
}

// Folders resolves a folder choice to the canonical folder the server holds.
type Folders interface {
	ChooseFolder(ctx context.Context, userID string, choice personalassistant.FolderChoice) (string, bool, error)
}

// Workspaces is the workspace seam: anchored creation through the ordinary
// pipeline, and reads of what already exists.
type Workspaces interface {
	CreateAnchored(ctx context.Context, req CreateRequest) (Created, error)
	NameTaken(ctx context.Context, name string) bool
	// AnchorRoot is the anchored folder's current absolute path, read from the
	// workspace's own directory reference.
	AnchorRoot(workspaceID string) (string, error)
	IDs() ([]string, error)
	Exists(workspaceID string) bool
	Route(workspaceID string) string
	// SetGoal replaces the workspace goal (the one that drives Backlog
	// suggestions); Goal reads it ("" when none).
	SetGoal(workspaceID, goal string) error
	Goal(workspaceID string) string
	// AnchorOwners maps each absolute folder that another workspace (not
	// exclude) is anchored to onto that workspace.
	AnchorOwners(folders []string, exclude string) map[string]WorkspaceRef
}

// Tickets opens and closes the host-owned first ticket, and holds the
// agent's suggested first ticket until the owner starts it.
type Tickets interface {
	Open(workspaceID, title, agentName string) (string, error)
	Finish(workspaceID, ticketID, result string, failed bool) error
	// CreateBacklog adds a backlog ticket assigned to nobody's run yet.
	CreateBacklog(workspaceID, title, details, agentName string) (string, error)
	// Start hands a backlog ticket to its agent (the confirmed start).
	Start(workspaceID, ticketID string) error
}

// Setups is the server side of the tools a report proposes and the Set it up
// run that brings them into place.
type Setups interface {
	Readiness(ctx context.Context, userID string) folderlook.Readiness
	// Run carries out the confirmed lines for one record. It reports each
	// line through update and returns the final status, stop reason and what
	// the run made.
	Run(ctx context.Context, rec Record, plan Plan, update func([]personalassistant.FolderPlanLine)) RunResult
}

// HomeHireModeler is the optional part of Setups that says which model the
// Home step's hires would run on right now, worded as the Hire step words a
// model ("<model> (<provider>)"); "" when no model can run. Every hire gets
// the same one (staffing takes the system model), so there is one answer.
type HomeHireModeler interface {
	HomeHireModel() string
}

// HomeHireCharacterSuggester offers distinct, least-worn working characters
// in stable order. Missing catalog data must not prevent a plan from building.
type HomeHireCharacterSuggester interface {
	HomeHireCharacters(count int) []string
}

// RunResult is how a Set it up run ended and what it made (its receipt,
// partial when it stopped).
type RunResult struct {
	Status     string
	StopReason string
	Receipt    *SetupReceipt
}

// Pins narrows the folder agent's own Toolbox to the anchor's listing tools
// during the first look, and widens it to the content tools once the owner
// chose Set it up or Look further (PRD FR9).
type Pins interface {
	Pin(workspaceID, agentName string, readContents bool) error
	// Release removes the first-look pin once Set it up completed.
	Release(workspaceID, agentName string) error
}

// Turns resolves the folder agent's tool-capable model for its bounded turn.
type Turns interface {
	// Model returns the chat and the model by name with its provider's
	// display name. It returns a *folderlook.ModelError naming why there is no
	// usable model (no model chosen, provider not configured or signed in,
	// provider missing, model not tool-capable), or folderlook.ErrNoModel.
	Model(ctx context.Context, workspaceID, agentName string) (folderlook.Chat, folderlook.ModelRef, error)
	// TokenBudget is the configured first_look_token_budget (0 = default).
	TokenBudget() int
}

// Memory writes the workspace's one "What this folder is" entry, replacing
// an earlier one that carried a first-look provenance.
type Memory interface {
	Remember(workspaceID, text, provenance string) error
}

// Matches is source (d) and (c) of the tool candidates: the existing
// marketplace searches, called in process with the table's words, and what
// the user already has.
type Matches interface {
	Search(ctx context.Context, words []string) []folderlook.SearchHit
	Installed(ctx context.Context) folderlook.Installed
}

// Deps wires a Service.
type Deps struct {
	HomeFirst bool // The host provides the separately reviewed in-place Home operation.
	Rules     *workspace.MemoryStore
	Hiring    Hiring
	Matches   Matches
	Pins      Pins
	Turns     Turns
	Memory    Memory
	Store     *Store
	// AssignedRoot rechecks the owner, saved folder identity and current membership.
	AssignedRoot func(ctx context.Context, owner, id, agent, link string) (root, workspaceName string, ok bool)
	// LinkedLead names the lead of an active ordinary workspace (not a group,
	// Home, Personal HQ or Home project) whose entry agent is one unique
	// instance; ok is false otherwise. A linked folder's look is its lead's.
	LinkedLead func(owner, workspaceID string) (agent, workspaceName string, ok bool)
	// LinkedFolder resolves a folder linked to the owner's workspace (never its
	// anchor, never a purpose-bound reference) to its path and current physical
	// identity; witness is "" when the folder cannot be identified.
	LinkedFolder func(owner, workspaceID, link string) (root, witness string, ok bool)
	// CanSuggestDownloads checks Files' local platform, linked source and move rules.
	CanSuggestDownloads func(workspaceID, link string) bool
	// LinkedLinks lists, in link order, the links of the owner's active
	// ordinary workspace that a hire or the Map's Look around may give a look
	// (hire-starts-look): plain links LinkedFolder resolves, never a folder
	// inside the workspace's own folder or one Filing holds. Lead or not.
	LinkedLinks func(owner, workspaceID string) []string
	// SeparateLinkConsent keeps a reviewed hire independent of exploration.
	SeparateLinkConsent func(owner, workspaceID string) bool
	// Places is the host's side of a linked folder becoming its workspace's
	// place (linked-folder-becomes-place). Nil offers the hand-off only.
	Places LinkedPlaces
	// OpenTicket names a ticket in the workspace that is running or waiting
	// for a choice; ok is false when none is. The group and Home steps never
	// start while one is (linked-folder-becomes-place PRD 18). Nil checks none.
	OpenTicket func(workspaceID string) (title string, waiting, ok bool)
	// GroupAllowed says the workspace may become a group: its members would not
	// nest too deep. Nil allows it.
	GroupAllowed func(workspaceID string) bool
	Folders      Folders
	Workspaces   Workspaces
	Tickets      Tickets
	Setups       Setups
	Homes        Homes
	// ActiveHQ resolves the signed-in owner's current active assistant relationship.
	ActiveHQ          func(context.Context, string) string
	DocumentsScope    func(context.Context, string) (DocumentsScope, error)
	DocumentsNotebook DocumentsNotebook
	DocumentsSetup    func(context.Context, string, string, string, string, string, bool) (personalassistant.DocumentsSetupView, error)
	// FilingPermission reads only the stored grant, never a health probe.
	// A missing reader or read error is unknown, not a missing permission.
	FilingPermission func(workspaceID string) (bool, error)
	StationAvailable func(owner, workspaceID string) bool
	// StationPlacements projects confirmed workspace feedback; an opted-in station
	// replaces the legacy Documents placement inference, not its saved views.
	StationPlacements func(owner, id string, names []string) (map[string]string, bool)
	// StationAnchor resolves only metadata for an ordinary hired folder. It is not DocumentsAccess and cannot authorize a content read.
	GuidedStation func(owner, id string) (filejanitor.StationLook, bool)
	StationAnchor func(owner, id, lead string) (StationAnchor, bool)
	InboxStation  func(owner, id string) (InboxStation, bool)
	// ReleasedAdviceReceipt verifies display of an old guided recommendation only.
	ReleasedAdviceReceipt func(ctx context.Context, owner, id, agent, link string) bool
	// Songs reads the Home's song-details consent for the offer to learn the
	// songs. Nil makes no offer.
	Songs Songs
	// Reports posts a look's report into the Commander's conversation when the
	// look ends (workspace chat sync). Nil posts nothing.
	Reports Reports
	// OnReported observes a successfully persisted read-only look. Choosing a
	// folder, starting a look, and failed or unsaved looks never call it.
	OnReported func(ctx context.Context, userID, workspaceID string)
	Now        func() time.Time
	// EverydayListing rechecks the local Quick setup seat and listing connection, never a content grant.
	EverydayListing   func(owner, id string) (EverydayLook, bool)
	AskDocumentsNames DocumentsNamesChat
	// KnownFolderRoot shares the chooser's trusted configured-home resolver.
	KnownFolderRoot func(string) (string, error)
	DocumentsAccess func(owner, workspaceID string) (DocumentsAccess, error)
	// SavedFilingAccess proves the original review identity after explicit Filing
	// setup narrows the grant. Never used by content reads or native open.
	SavedFilingAccess      func(owner, workspaceID, agent, link string) (DocumentsAccess, error)
	DocumentsProtected     func() []string
	OrganizationMemory     ReviewMemory
	MatchFiling            MatchDocumentsFiling
	PreviewFiling          PreviewDocumentsFiling
	FileFiling             FileDocumentsFiling
	UndoFiling             UndoDocumentsFiling
	UndoFilingFile         UndoDocumentsFile
	FilingStanding         DocumentsFilingStanding
	ReviewActionIdentities func(owner, id, root string, since time.Time) (map[string]bool, error)
	ReviewOpen             func(string) error
	ReviewRead             func(string, string, int64, string, workspace.SourceVersion) (workspace.ContainedFile, error)
	ReviewModel            func(workspaceID, lead string) (ReviewProcessor, ReviewChat)
	// Walk overrides the walk options (tests).
	Walk foldermap.Options
}

// Service runs the folder agent flow.
type Service struct {
	deps Deps

	mu                sync.Mutex
	documentReads     map[string]documentReadOffer
	advisingDocuments map[string]bool
	vaultChoices      map[string]vaultChoice
	choices           map[string]choice
	running           map[RecordKey]bool
	// cancels ends a running look whose linked folder was unlinked.
	cancels map[RecordKey]context.CancelFunc
	// lines lets one linked look run at a time in a workspace, in the order
	// the looks were started; waiting marks the linked looks waiting their turn.
	lines   map[string]*turnLine
	waiting map[RecordKey]bool
	// hiring counts hires that asked for the look and are between saving
	// their role and creating their looks' records (see BeginHire).
	hiring map[string]int
	// becoming marks the workspaces a become press is running in.
	becoming map[string]bool
	wg       sync.WaitGroup
	// starting counts Start calls between "about to create the workspace" and
	// "the record is written". In that span the workspace exists (its welcome is
	// enrolled and its worker woken) and the record does not; see FolderWelcome.
	starting int
}

type choice struct {
	ordinaryPick bool // a standalone chooser, not a derived project or a Home feed
	userID       string
	path         string
	expires      time.Time
	// fedFromHome is the Home provider key of the Home the folder was chosen
	// from inside, resolved on the server; empty otherwise.
	fedFromHome  string
	originHomeID string
	inHome       bool // Add folder, not a navigation hint from the drawer
	guidedReturn string
	// policy supplies editable defaults only, never mutation authority.
	policy folderlook.RootPolicy
	// linkedFrom is the linked folder's report this hire card was opened from
	// (a place of its own); Start turns it into a receipt once it created the
	// workspace. Never authority over the folder: the path is the host's.
	linkedFrom RecordKey
	// writeOffered: the card showed the line that carries the link's write
	// access over to the new workspace (linked-folder-becomes-place PRD 44).
	writeOffered bool
}

// Homes tells which reviewed Home provider a workspace is a Home of, for the
// feed origin (PRD FR8). "" when the workspace is not one of the user's
// Homes, or its provider is unknown.
type Homes interface {
	HomeProviderOf(ctx context.Context, userID, workspaceID string) string
	WritableMapFeedProvider(userID, workspaceID string) string
}

// NewService builds the service.
func NewService(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.KnownFolderRoot == nil {
		if folders, ok := deps.Folders.(interface{ KnownFolderRoot(string) (string, error) }); ok {
			deps.KnownFolderRoot = folders.KnownFolderRoot
		}
	}
	return &Service{deps: deps, choices: make(map[string]choice), running: make(map[RecordKey]bool), cancels: make(map[RecordKey]context.CancelFunc)}
}

// Chosen is the card for a chosen folder.
type Chosen struct {
	Token          string `json:"choice_token"`
	FolderName     string `json:"folder_name"`
	Title          string `json:"title"`
	Purpose        string `json:"purpose,omitempty"`
	Field          string `json:"field"`
	Brief          string `json:"brief"`
	BriefMax       int    `json:"brief_max"`
	Action         string `json:"action"`
	ActionExisting string `json:"action_existing"`
	Note           string `json:"note"`
	// Hire is who the owner hires before anything is created.
	Hire *HireOptions `json:"hire"`
	// Write is the hand-off's one line when the link it came from let agents
	// change files there (linked-folder-becomes-place PRD 44); nil otherwise.
	Write *WriteOffer `json:"write,omitempty"`
}

// WriteOffer is the hire card's "Let its agents change files in <folder>",
// ticked by default, and what the card says when it is unticked.
type WriteOffer struct {
	Folder string `json:"folder"`
	Line   string `json:"line"`
	Off    string `json:"off"`
}

// Choose resolves the folder and issues a token for Start. Nothing is
// created and nothing is read; a cancelled dialog returns nil.
func (s *Service) Choose(ctx context.Context, userID string, c personalassistant.FolderChoice) (*Chosen, error) {
	return s.ChooseFrom(ctx, userID, c, "")
}

// WorkspaceCopySource returns the ordinary, unstarted chooser's folder to
// the host for an explicit copy preview. A Home or guided hire stays bound to
// its original flow. No hire, grant or filesystem access occurs here.
func (s *Service) WorkspaceCopySource(owner, token string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	held, ok := s.choices[token]
	if !ok || owner == "" || held.userID != owner || !s.deps.Now().Before(held.expires) || !held.ordinaryPick {
		return "", ErrUnavailable
	}
	return held.path, nil
}

// ChooseFrom is Choose from a workspace page: when that workspace is one of
// the owner's Homes, the folder is recorded as fed from inside it, and the
// premise is not asked for the kind that Home holds (PRD FR8). The page names
// the workspace; the server decides whether it is a Home.
func (s *Service) ChooseFrom(ctx context.Context, userID string, c personalassistant.FolderChoice, fromWorkspaceID string) (*Chosen, error) {
	return s.ChooseForReturn(ctx, userID, c, fromWorkspaceID, "", "")
}

// ChooseForReturn attaches optional HQ navigation context to this hire, not a grant.
func (s *Service) ChooseForReturn(ctx context.Context, userID string, c personalassistant.FolderChoice, fromWorkspaceID, hq, attempt string) (*Chosen, error) {
	if s == nil || s.deps.Folders == nil {
		return nil, ErrUnavailable
	}
	path, chosen, err := s.deps.Folders.ChooseFolder(ctx, userID, c)
	if err != nil || !chosen {
		return nil, err
	}
	fedFromHome, originHomeID := "", ""
	if from := strings.TrimSpace(fromWorkspaceID); from != "" && s.deps.Homes != nil {
		fedFromHome = s.deps.Homes.HomeProviderOf(ctx, userID, from)
		if fedFromHome != "" {
			originHomeID = from
		}
	}
	return s.choosePath(ctx, userID, path, choice{ordinaryPick: fromWorkspaceID == "" && hq == "" && attempt == "", fedFromHome: fedFromHome, originHomeID: originHomeID, guidedReturn: s.returnBinding(ctx, userID, hq, attempt)}), nil
}

// ChooseInHome is the map's Add folder. Unlike a drawer origin hint, this
// action must not degrade to top-level creation if the Home is unavailable.
func (s *Service) ChooseInHome(ctx context.Context, userID string, c personalassistant.FolderChoice, homeID string) (*Chosen, error) {
	if s == nil || s.deps.Folders == nil {
		return nil, ErrUnavailable
	}
	homeID = strings.TrimSpace(homeID)
	provider := s.writableMapFeedProvider(userID, homeID)
	if provider == "" {
		return nil, homeUnavailable()
	}
	path, chosen, err := s.deps.Folders.ChooseFolder(ctx, userID, c)
	if err != nil || !chosen {
		return nil, err
	}
	return s.choosePath(ctx, userID, path, choice{inHome: true, originHomeID: homeID, fedFromHome: provider}), nil
}

func (s *Service) writableMapFeedProvider(owner, id string) string {
	if id == "" || s.deps.Homes == nil {
		return ""
	}
	return s.deps.Homes.WritableMapFeedProvider(owner, id)
}

func homeUnavailable() error {
	return &Refusal{Status: 409, Code: "home_unavailable", Message: "This Base is no longer available for adding a folder. Nothing was created."}
}

// choosePath issues a volatile hire card for an already host-validated path.
func (s *Service) choosePath(ctx context.Context, userID, path string, held choice) *Chosen {
	identity := ResolveRootIdentity(path, s.deps.KnownFolderRoot)
	purpose, brief := knownFolderHire(identity.Policy)
	token := newToken()
	s.mu.Lock()
	now := s.deps.Now()
	for key, held := range s.choices {
		if now.After(held.expires) {
			delete(s.choices, key)
		}
	}
	held.userID, held.path, held.expires, held.policy = userID, path, now.Add(choiceTTL), identity.Policy
	s.choices[token] = held
	s.mu.Unlock()
	name := filepath.Base(path)
	hire := s.hireOptions(ctx, userID, name)
	if s.deps.Hiring != nil {
		hire.Character = s.deps.Hiring.Character(ctx, userID, identity.Policy)
	}
	if identity.Policy.IsCatchAll() {
		hire.Mandate = brief
	}
	note := "Nothing is built until you hire. It looks before it touches anything, and you confirm every step after."
	if held.inHome {
		note = "Hiring creates this workspace inside your Base. You review the plan before anything is set up."
	}
	return &Chosen{
		Token: token, FolderName: name, Title: "Hire an agent for " + name, Field: "What should it do?",
		Purpose: purpose, Brief: brief, BriefMax: personalassistant.BriefMaxRunes, Action: "Hire & build", ActionExisting: "Assign & build",
		Note: note,
		Hire: hire,
	}
}

func (s *Service) takeChoice(userID, token string) (choice, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	held, ok := s.choices[strings.TrimSpace(token)]
	if !ok || held.userID != userID || s.deps.Now().After(held.expires) {
		return choice{}, ErrChoiceLost
	}
	return held, nil
}

func (s *Service) dropChoice(token string) {
	s.mu.Lock()
	delete(s.choices, strings.TrimSpace(token))
	s.mu.Unlock()
}

// Start is the card's one action, Hire & build (PRD FR2): the agent the owner
// hired on the card, an anchored workspace on the chosen folder with that
// agent, the first ticket, and the walk, started now.
func (s *Service) Start(ctx context.Context, userID, token, brief string, hire Hire) (View, error) {
	if s == nil || s.deps.Store == nil || s.deps.Workspaces == nil || s.deps.Tickets == nil {
		return View{}, ErrUnavailable
	}
	held, err := s.takeChoice(userID, token)
	if err != nil {
		return View{}, err
	}
	path := held.path
	brief, err = personalassistant.NormalizeFolderBrief(brief)
	if err != nil {
		return View{}, err
	}
	if brief == "" {
		_, brief = knownFolderHire(held.policy)
	}
	folder := filepath.Base(path)
	req, saveDefault, err := s.resolveHire(ctx, userID, folder, brief, hire)
	if err != nil {
		return View{}, err
	}
	// The brief is the agent's instruction for its look and stays on the
	// record; it is not the workspace goal, which only the owner's answer to
	// the goal offer sets (folder-setup-ends-in-home FR15–FR18).
	req.OwnerUserID, req.Name, req.AnchorPath = userID, s.freeName(ctx, folder), path
	// From here until the record is written the workspace exists without one,
	// and the lead's welcome must wait (see FolderWelcome: the counter goes up
	// BEFORE the workspace is created and down only AFTER the record is saved).
	s.mu.Lock()
	s.starting++
	s.mu.Unlock()
	counting := true
	endStarting := func() {
		if !counting {
			return
		}
		counting = false
		s.mu.Lock()
		s.starting--
		s.mu.Unlock()
	}
	defer endStarting()
	if held.inHome {
		if held.fedFromHome == "" || s.writableMapFeedProvider(userID, held.originHomeID) != held.fedFromHome {
			return View{}, homeUnavailable()
		}
		req.ParentID = held.originHomeID
	}
	// Last of the checks: with no default model, the model chosen on the card
	// becomes it before anything is created. A refusal keeps the choice, so
	// the owner can press again (hire-asks-for-model).
	if saveDefault {
		if err := s.saveDefaultModel(ctx, req); err != nil {
			return View{}, err
		}
	}
	created, err := s.deps.Workspaces.CreateAnchored(ctx, req)
	if err != nil {
		return View{}, err
	}
	s.dropChoice(token)
	// A hand-off from a link agents could change, with the card's line ticked:
	// the new workspace's agents get the same access (PRD 44). Unticked, or
	// from a read-only link, it is an ordinary fed workspace.
	keepsToolbox := false
	if held.writeOffered && hire.Write && s.handOffLinkWritable(userID, held.linkedFrom) {
		if err := s.deps.Places.GrantAnchorWrite(ctx, userID, created.ID); err != nil {
			logger.Warn("A handed-off folder's new workspace did not get write access", logger.Fields{"workspace_id": created.ID, "error": err.Error()})
		} else {
			keepsToolbox = true
		}
	}
	rec := s.seedHandOff(ctx, held, created, path, userID, brief, keepsToolbox)
	if rec == nil {
		ticketID, err := s.deps.Tickets.Open(created.ID, "Look around "+folder, created.AgentName)
		if err != nil {
			logger.Warn("Folder agent could not open its first ticket", logger.Fields{"workspace_id": created.ID, "error": err.Error()})
		}
		rec = &Record{
			WorkspaceID: created.ID, OwnerUserID: userID, FolderName: folder, WorkspaceName: created.Name,
			AgentName: created.AgentName, TicketID: ticketID, Brief: brief, State: StateLooking, KeepsToolbox: keepsToolbox,
			AsksPremise: true, FedFromHome: held.fedFromHome, OriginHomeID: held.originHomeID, InOriginHome: held.inHome, GuidedReturn: held.guidedReturn,
		}
	}
	err = s.deps.Store.Create(rec)
	endStarting() // only now: the record is written (or never will be)
	if err != nil {
		// The workspace exists and will have no record from this Start, so
		// nothing here asks the owner a question: its welcome is free to post.
		// Tell whoever waits, after the counter is down.
		s.deps.Store.notifyRelease(created.ID)
		return View{}, err
	}
	if rec.State == StateLooking {
		if !keepsToolbox {
			s.pin(created.ID, created.AgentName, false)
		}
		s.startLook(rec.Key(), nil)
	} else {
		// Carried over from the first look: what it learned goes where a fed
		// look puts it; nothing is looked at again.
		s.remember(rec)
	}
	// A linked folder handed to this hire card now has a workspace of its own:
	// its report there becomes the receipt, and its link becomes read only.
	s.handedOff(ctx, held.linkedFrom, created)
	view := s.viewOf(ctx, rec)
	view.Nested = created.Nested
	return view, nil
}

// handOffLinkWritable says the link a hand-off came from still lets agents
// change files there, checked again when the person presses Hire & build.
func (s *Service) handOffLinkWritable(owner string, key RecordKey) bool {
	if key.Link == "" || s.deps.Places == nil {
		return false
	}
	return s.deps.Places.PlaceCheck(owner, key.WorkspaceID, key.Link, "").Writable
}

// pin applies the Toolbox pin; a failure is logged, never fatal: the binding
// itself is read-only either way.
func (s *Service) pin(workspaceID, agentName string, readContents bool) {
	if s.deps.Pins == nil || agentName == "" {
		return
	}
	if err := s.deps.Pins.Pin(workspaceID, agentName, readContents); err != nil {
		logger.Warn("Folder agent could not pin its Toolbox", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
	}
}

// freeName is the folder's name, with a numeric suffix when a workspace
// already uses it.
func (s *Service) freeName(ctx context.Context, folder string) string {
	name := folder
	for i := 2; i < 100 && s.deps.Workspaces.NameTaken(ctx, name); i++ {
		name = fmt.Sprintf("%s %d", folder, i)
	}
	return name
}

// startLook runs the walk (and, from group 2, the agent's turn) in the
// background. first names folders the user asked to open first.
func (s *Service) startLook(key RecordKey, first []string) {
	s.mu.Lock()
	if s.running[key] {
		s.mu.Unlock()
		return
	}
	s.running[key] = true
	ctx, cancel := context.WithCancel(context.Background())
	s.cancels[key] = cancel
	// Linked folders in one workspace are looked at one at a time, in the
	// order their looks were started; a folder waits its turn (link-folder-look
	// PRD 12). The place in line is taken here, before the look's goroutine
	// exists, so looks started one after another (a hire's, in link order;
	// hire-starts-look PRD 15) keep that order.
	var turn <-chan struct{}
	if key.Link != "" {
		turn = s.joinLineLocked(key)
	}
	s.mu.Unlock()
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			delete(s.running, key)
			delete(s.cancels, key)
			s.mu.Unlock()
			cancel()
		}()
		if turn != nil {
			// Unlinking a waiting folder ends its wait.
			defer s.leaveLine(key)
			select {
			case <-turn:
			case <-ctx.Done():
				return
			}
		}
		s.look(ctx, key, first)
	}()
}

// turnLine is the order of a workspace's linked looks: the first runs, the
// rest wait. ready is closed when a look's turn comes.
type turnLine struct {
	keys  []RecordKey
	ready map[RecordKey]chan struct{}
}

// joinLineLocked puts a linked look at the end of its workspace's line and
// returns the channel closed when its turn comes. s.mu is held.
func (s *Service) joinLineLocked(key RecordKey) <-chan struct{} {
	if s.lines == nil {
		s.lines = make(map[string]*turnLine)
	}
	if s.waiting == nil {
		s.waiting = make(map[RecordKey]bool)
	}
	line := s.lines[key.WorkspaceID]
	if line == nil {
		line = &turnLine{ready: make(map[RecordKey]chan struct{})}
		s.lines[key.WorkspaceID] = line
	}
	ready := make(chan struct{})
	line.ready[key] = ready
	line.keys = append(line.keys, key)
	if len(line.keys) == 1 {
		close(ready)
	} else {
		s.waiting[key] = true
	}
	return ready
}

// leaveLine takes a linked look out of its workspace's line, whether it ran
// or stopped waiting, and gives the next one its turn.
func (s *Service) leaveLine(key RecordKey) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.leaveLineLocked(key)
}

// leaveLineLocked is leaveLine with s.mu held. Leaving twice is harmless: a
// look no longer in line is left alone.
func (s *Service) leaveLineLocked(key RecordKey) {
	delete(s.waiting, key)
	line := s.lines[key.WorkspaceID]
	if line == nil {
		return
	}
	index := slices.Index(line.keys, key)
	if index < 0 {
		return
	}
	line.keys = slices.Delete(line.keys, index, index+1)
	delete(line.ready, key)
	if len(line.keys) == 0 {
		delete(s.lines, key.WorkspaceID)
		return
	}
	if index == 0 {
		next := line.keys[0]
		delete(s.waiting, next)
		close(line.ready[next])
	}
}

// WaitingTurn says a linked look is waiting for another look in its workspace.
func (s *Service) WaitingTurn(key RecordKey) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.waiting[key]
}

// FolderWelcome says whether the lead's welcome waits on this workspace's
// folder agent (see WelcomeHold). A workspace made by feeding a folder is
// exactly one that has a record, and Start saves the record only after it has
// created the workspace, whose welcome the worker may try to post at once
// (measured: 45 ms before the record existed). The counter closes that gap.
//
// The ORDER below is the whole mechanism. Start raises the counter before it
// creates the workspace and lowers it only after the record is written, so a
// reader that reads the counter FIRST and the record SECOND either sees the
// counter above zero or sees the record already there. Reading the record
// first, or lowering the counter before the record is written, reopens the
// race, and no test from outside can tell. Do not reorder either.
//
// While any Start is in that span, a workspace with no record also reads as
// held: the host cannot tell which new workspace is the fed one until its record
// exists, and the span is a fraction of a second. A record that cannot be read
// is held, not released: unreadable storage is not proof the record is gone.
func (s *Service) FolderWelcome(workspaceID string) WelcomeHold {
	// A hire is starting its looks here: the welcome waits the moment it takes
	// (hire-starts-look), then BeginHire's end wakes the worker.
	if s.hiringNow(workspaceID) {
		return WelcomeHeld
	}
	s.mu.Lock()
	starting := s.starting > 0
	s.mu.Unlock()
	rec, err := s.deps.Store.Read(workspaceID)
	switch {
	case err == nil:
		return WelcomeHoldOf(rec)
	case errors.Is(err, ErrNoRecord):
		if starting {
			return WelcomeHeld
		}
		return WelcomeNotFed
	default:
		return WelcomeHeld
	}
}

// Wait blocks until background looks finish (tests, shutdown).
func (s *Service) Wait() { s.wg.Wait() }

// Running reports whether a look is in progress for the workspace's own record.
func (s *Service) Running(workspaceID string) bool {
	return s.RunningAt(RecordKey{WorkspaceID: workspaceID})
}

// AnyRunning includes both anchored and linked folder looks.
func (s *Service) AnyRunning() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.running) > 0
}

// RunningAt reports whether a look is in progress for the record at key.
func (s *Service) RunningAt(key RecordKey) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.running[key]
}

// rootCurrent says the folder the look started on is still the one it may
// look at: the assigned anchor rechecked, or the linked folder reverified.
func (s *Service) rootCurrent(ctx context.Context, rec *Record, root string) bool {
	if rec.Linked() {
		current, err := s.linkedRoot(rec)
		return err == nil && current == root
	}
	if !becameRootCurrent(rec, root) {
		return false
	}
	return rec.AssignedLink == "" || s.assignedRootCurrent(ctx, rec, root)
}

func (s *Service) look(ctx context.Context, key RecordKey, first []string) {
	workspaceID := key.WorkspaceID
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil {
		return
	}
	linked := rec.Linked()
	fail := func(sentence string, cause error) {
		fields := logger.Fields{"workspace_id": workspaceID}
		if linked {
			fields["link"] = key.Link
		}
		if cause != nil {
			fields["error"] = cause.Error()
		}
		if linked && ctx.Err() != nil {
			// Unlinked: its ticket is closed and its report removed already.
			return
		}
		logger.Warn("Folder agent look failed", fields)
		failed, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
			r.State, r.Failure = StateFailed, sentence
			return nil
		})
		if rec.TicketID != "" {
			_ = s.deps.Tickets.Finish(workspaceID, rec.TicketID, sentence, true)
		}
		if err == nil && !linked {
			s.announce(ctx, failed)
		}
	}
	var root string
	if linked {
		root, err = s.linkedRoot(rec)
		switch {
		case errors.Is(err, ErrLinkUnverified):
			fail("The folder or the lead agent changed. Nothing was scanned.", nil)
			return
		case err != nil:
			fail("The folder is no longer where it was.", err)
			return
		}
	} else {
		root, err = s.deps.Workspaces.AnchorRoot(workspaceID)
		if rec.AssignedLink != "" && !s.assignedRootCurrent(ctx, rec, root) {
			fail("The folder or its assigned agent changed. Nothing was scanned.", nil)
			return
		}
		if err != nil || root == "" {
			fail("The folder is no longer where it was.", err)
			return
		}
		if !becameRootCurrent(rec, root) {
			fail("The folder changed since it was looked at. Nothing was scanned.", nil)
			return
		}
	}
	opts := s.deps.Walk
	var last time.Time
	opts.Progress = func(p foldermap.WalkProgress) {
		if now := time.Now(); now.Sub(last) >= progressEvery {
			last = now
			folder := ProgressFolder(p.Folder, rec.FolderName)
			_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
				r.Progress = Progress{Entries: p.Entries, FoldersLeft: p.FoldersLeft, Opened: p.Opened, Folder: folder}
				return nil
			})
		}
	}
	m := rec.Map
	witness := s.documentsWitness(rec, root)
	if witness != "" {
		opts.MemberWitness = directoryid.Witness
	}
	// An explicit new look on Documents must not inherit evidence from an
	// unbound historical walk or a different directory at the same path.
	if witness != "" && rec.MapWitness != witness {
		m = nil
	}
	var loose *LooseDocumentObservation
	if rec.DocumentsLook != nil || rec.DesktopLook != nil {
		m, err = s.listEverydayRoot(rec, root)
	} else if m == nil {
		if strings.HasPrefix(rec.AssignedLink, GuidedDocumentsLinkPrefix) {
			loose, opts.ObserveRootFile = s.observeLooseDocuments(root)
		} else if !linked && rec.AssignedLink == "" && s.deps.StationAnchor != nil {
			if anchor, ok := s.deps.StationAnchor(rec.OwnerUserID, workspaceID, rec.AgentName); ok && anchor.Root == root {
				loose, opts.ObserveRootFile = s.observeLooseNames(root, stationFileName)
				loose.StationBinding = scopeHash(anchor)
			}
		}
		m, err = foldermap.Walk(root, opts)
	} else {
		err = foldermap.Continue(root, m, first, opts)
	}
	if err != nil {
		fail("Ori could not list this folder.", err)
		return
	}
	if !s.rootCurrent(ctx, rec, root) {
		fail("The folder assignment changed. No look was sent to the model.", nil)
		return
	}
	// The walk is done; the search and the turn come next. Until the turn
	// begins, the line says where the look stands as a whole.
	opened := 0
	for _, f := range m.Folders {
		if f.State != foldermap.StateUnopened {
			opened++
		}
	}
	whole := ProgressFolder("", rec.FolderName)
	_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Progress = Progress{Entries: m.Entries, FoldersLeft: len(m.Unopened()), Opened: opened, Folder: whole}
		return nil
	})
	var ready folderlook.Readiness
	if s.deps.Setups != nil {
		ready = s.deps.Setups.Readiness(ctx, rec.OwnerUserID)
	}
	identity := s.rootIdentity(rec)
	rec.RootPolicy, rec.PolicyBinding = identity.Policy, identity.Binding
	facts := foldermap.FactsFrom(m)
	// The agent is shown which way to a place is on offer (becoming or a
	// workspace of its own), so its plan never argues for the other
	// (linked-folder-becomes-place PRD 33). rec is this look's own copy.
	rec.Facts = facts
	s.projectPlace(ctx, rec)
	candidates := rec.setupCandidates(facts, ready)
	var model turnModel
	if rec.DocumentsLook == nil && rec.DesktopLook == nil {
		model = s.resolveModel(ctx, rec)
	}
	// Source (d), the marketplace search, runs only for a turn that can rank
	// it (PRD FR23), with the table's own words.
	var found []folderlook.Candidate
	// A linked folder of loose files is offered Filing only (link-folder-look).
	if rec.RootPolicy == folderlook.RootOrdinary && model.chat != nil && s.deps.Matches != nil && (!linked || !facts.Dump) {
		if words := folderlook.SearchWords(facts); len(words) > 0 {
			declined := make(map[string]bool, len(rec.Declined))
			for _, id := range rec.Declined {
				declined[id] = true
			}
			found = folderlook.SearchCandidates(s.deps.Matches.Search(ctx, words), candidates,
				s.deps.Matches.Installed(ctx), func(id string) bool { return declined[id] })
		}
	}
	var turn *TurnReceipt
	var sections *folderlook.Sections
	if rec.DocumentsLook != nil {
		// Never give this turn the generic look tool: only an owner can list a branch.
		rec.Map = m
		rec.DocumentsLook.Advice, err = s.reviewDocumentsNames(ctx, rec)
		if err != nil || !s.rootCurrent(ctx, rec, root) {
			fail("The folder or manager changed. The suggestion was not saved.", nil)
			return
		}
	} else if rec.DesktopLook == nil {
		turn, sections = s.runTurn(ctx, rec, root, m, facts, append(append([]folderlook.Candidate(nil), candidates...), found...), model)
	}
	// The agent's looks may have found more: the facts are the host's again.
	facts = foldermap.FactsFrom(m)
	stage := foldermap.StageFor(facts)
	if linked {
		stage = linkedStage(stage)
	}
	if rec.RootPolicy != folderlook.RootOrdinary {
		stage = foldermap.StageFolder
		if sections != nil {
			sections.Plan, sections.PlanSteps = "", nil
			sections.Goal, sections.Ticket, sections.TicketWhy, sections.Next = "", "", "", ""
		}
	}
	required := rec.setupCandidates(facts, ready)
	candidates = applyRanking(append(required, found...), sections)
	candidates = keepShown(candidates)
	var existing map[string]WorkspaceRef
	if !linked {
		existing = s.existingMembers(rec.WorkspaceID, root, stage, facts)
	}
	var askFolders []folderlook.AskFolder
	if sections != nil && sections.Question != "" {
		askFolders = folderlook.AskFolders(facts)
	}
	source := ""
	if sections != nil && len(sections.Rules) > 0 && s.deps.Rules != nil && ctx.Err() == nil && rec.RootPolicy != folderlook.RootUnresolved {
		source = rec.TicketID + "@" + turn.StartedAt.UTC().Format(time.RFC3339Nano)
		if _, err := s.deps.Rules.QueueRuleDrafts(workspaceID, workspace.ProposalFromLook, source, sections.Rules); err != nil {
			logger.Warn("Could not queue folder rule suggestions", logger.Fields{"workspace_id": workspaceID, "error": err})
		}
		sections.Rules = nil
	}
	updated, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		r.RuleSource = source
		if witness != "" && witness == s.documentsWitness(rec, root) {
			r.MapWitness = witness
		} else {
			r.MapWitness = ""
		}
		if loose != nil {
			r.LooseDocuments = loose
		}
		r.DocumentsLook = rec.DocumentsLook
		r.DesktopLook = rec.DesktopLook
		r.Map, r.Facts, r.Stage, r.Candidates, r.Turn = m, facts, stage, candidates, turn
		r.Sections, r.AskFolders, r.Hint = sections, askFolders, ""
		r.ExistingMembers = existing
		r.Progress = Progress{Entries: m.Entries, FoldersLeft: len(facts.Unopened)}
		r.State, r.Failure = StateReported, ""
		// A look after "something else" brings the report back, without the
		// Home or installs ticked (PRD FR7).
		if r.Premise != nil && r.Premise.Answer == PremiseSomethingElse {
			r.Premise.Relooked = true
		}
		return nil
	})
	if err != nil {
		logger.Warn("Folder agent could not save its look", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		return
	}
	if linked && ctx.Err() != nil {
		// Unlinked while it finished: Unlinked closed its ticket and removes
		// the report; closing the ticket again would mark it done.
		return
	}
	// A linked folder's look changes nothing workspace-wide: no quest, no
	// memory entry, no message in the Commander's conversation.
	if s.deps.OnReported != nil && !linked {
		s.deps.OnReported(ctx, updated.OwnerUserID, updated.WorkspaceID)
	}
	updated = s.effectiveRecord(updated)
	if !linked {
		if updated.DocumentsLook == nil && updated.DesktopLook == nil {
			s.remember(updated)
		}
		s.announce(ctx, updated)
	}
	if updated.TicketID != "" {
		result := foldermap.FactsLine(facts)
		if policy := folderlook.PolicyLine(updated.RootPolicy); policy != "" {
			result += "\n" + policy
		}
		steps := updated.steps(facts, candidates)
		if updated.DesktopLook != nil {
			result = updated.DesktopLook.Observation + "\n" + desktopNext
		} else if updated.DocumentsLook != nil {
			result = updated.documentsSummary().Observation + "\nOpen your manager’s first look to review the names. Nothing moved."
		} else {
			result += "\n" + folderlook.DefaultLine(steps)
		}
		if sections != nil && sections.Plan != "" {
			result += "\nPlan: " + folderlook.PlanWords(sections.Plan, steps)
		}
		if sections != nil && sections.WhatItIs != "" {
			result = sections.WhatItIs + "\n" + result
		}
		if err := s.deps.Tickets.Finish(workspaceID, updated.TicketID, result, false); err != nil {
			logger.Warn("Folder agent could not close its first ticket", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
		}
	}
}

// existingMembers finds, for the Group stage, the project folders another
// workspace is already anchored to (PRD FR36): they are included as members,
// never created twice.
func (s *Service) existingMembers(workspaceID, root string, stage foldermap.Stage, facts foldermap.Facts) map[string]WorkspaceRef {
	if stage != foldermap.StageGroup || s.deps.Workspaces == nil {
		return nil
	}
	byFolder := make(map[string]string)
	var folders []string
	for i, p := range facts.Members {
		if i == GroupMaxMembers {
			break
		}
		abs := filepath.Join(root, filepath.FromSlash(p.Path))
		byFolder[abs] = p.Path
		folders = append(folders, abs)
	}
	owners := s.deps.Workspaces.AnchorOwners(folders, workspaceID)
	if len(owners) == 0 {
		return nil
	}
	out := make(map[string]WorkspaceRef, len(owners))
	for abs, ref := range owners {
		if rel, ok := byFolder[abs]; ok {
			out[rel] = ref
		}
	}
	return out
}

// runTurn runs the agent's one bounded turn over the map (PRD FR11). Its
// looks write into m; its words come back parsed and gated by the host.
// turnModel is the folder agent's resolved model, or why there is none.
type turnModel struct {
	chat     folderlook.Chat
	name     string
	provider string
	reason   string
	// cause is why there is no usable model, when the host could say.
	cause *folderlook.Cause
}

// resolveModel asks the host for the agent's model. A resolve failure is
// reported before any call (PRD FR24): no model chosen is no_model; a provider
// that is not configured, not signed in, missing or not tool-capable is
// provider_unavailable, each with its own cause. The underlying error is
// logged once, never stored.
func (s *Service) resolveModel(ctx context.Context, rec *Record) turnModel {
	if s.deps.Turns == nil {
		return turnModel{reason: SkipNoModel, cause: &folderlook.Cause{Kind: folderlook.CauseNoModel}}
	}
	chat, ref, err := s.deps.Turns.Model(ctx, rec.WorkspaceID, rec.AgentName)
	if err == nil && chat != nil && strings.TrimSpace(ref.Model) != "" {
		return turnModel{chat: chat, name: ref.Model, provider: ref.Provider}
	}
	var failed *folderlook.ModelError
	switch {
	case errors.As(err, &failed):
		resolved := turnModel{name: failed.Cause.Model, provider: failed.Cause.Provider, reason: SkipProviderUnavailable, cause: &failed.Cause}
		if failed.Cause.Kind == folderlook.CauseNoModel {
			resolved.reason = SkipNoModel
		}
		s.logSkippedLook(rec, resolved, err)
		return resolved
	case err != nil && !errors.Is(err, folderlook.ErrNoModel):
		resolved := turnModel{name: ref.Model, provider: ref.Provider, reason: SkipProviderUnavailable}
		s.logSkippedLook(rec, resolved, err)
		return resolved
	}
	resolved := turnModel{reason: SkipNoModel, cause: &folderlook.Cause{Kind: folderlook.CauseNoModel}}
	if err != nil {
		s.logSkippedLook(rec, resolved, err)
	}
	return resolved
}

// logSkippedLook records a look that could not run, once, with the underlying
// error the card never shows (PRD FR23).
func (s *Service) logSkippedLook(rec *Record, model turnModel, err error) {
	fields := logger.Fields{"workspace_id": rec.WorkspaceID, "provider": model.provider, "model": model.name, "reason": model.reason}
	if err != nil {
		fields["error"] = err.Error()
	}
	logger.Warn("Folder agent look skipped", fields)
}

// causeOf words a cause for the turn receipt; an empty sentence when none.
func causeOf(cause *folderlook.Cause, agent string) (string, bool) {
	if cause == nil {
		return "", false
	}
	return folderlook.CauseSentence(*cause, agent)
}

// keepShown keeps what the report shows: required candidates, and the ones
// the agent ranked. Unranked search hits are left out.
func keepShown(candidates []folderlook.Candidate) []folderlook.Candidate {
	var out []folderlook.Candidate
	for _, c := range candidates {
		if c.Required || c.Ranked {
			out = append(out, c)
		}
	}
	return out
}

// narrate marks the agent's turn in the live progress and names the folder its
// look tool opens ("" between looks), for the Commander's line on the map.
func (s *Service) narrate(key RecordKey, folder string) {
	_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
		r.Progress.Turn, r.Progress.Folder = true, folder
		return nil
	})
}

func (s *Service) runTurn(ctx context.Context, rec *Record, root string, m *foldermap.Map, facts foldermap.Facts,
	candidates []folderlook.Candidate, resolved turnModel) (*TurnReceipt, *folderlook.Sections) {
	now := s.deps.Now().UTC()
	if resolved.chat == nil {
		receipt := &TurnReceipt{Status: TurnSkipped, Reason: resolved.reason, Model: resolved.name, StartedAt: now, FinishedAt: s.deps.Now().UTC()}
		receipt.Cause, receipt.CauseFixable = causeOf(resolved.cause, rec.AgentName)
		return receipt, nil
	}
	chat, model := resolved.chat, resolved.name
	s.narrate(rec.Key(), "")
	ask := folderlook.AskAllowed(facts)
	steps := agentSteps(rec, rec.steps(facts, candidates))
	reference := folderlook.BuildReference(folderlook.ReferenceInput{
		FolderName: rec.FolderName, Brief: rec.Brief, Map: m, Facts: facts,
		StageLine: folderlook.DefaultLine(steps), Steps: steps, Candidates: candidates,
		AskAllowed: ask, Hint: rec.Hint, Policy: rec.RootPolicy,
	})
	var mu sync.Mutex
	look := func(ctx context.Context, folder string) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		if !s.rootCurrent(ctx, rec, root) {
			return "", ErrWrongState
		}
		s.narrate(rec.Key(), ProgressFolder(folder, rec.FolderName))
		result, err := foldermap.Look(root, m, folder)
		if err != nil {
			if errors.Is(err, foldermap.ErrNotInMap) {
				return "", errors.New("that folder is not in the map; open one the map lists")
			}
			return "", errors.New("that folder could not be listed")
		}
		var payload any = result
		if policy := folderlook.PolicyLine(rec.RootPolicy); policy != "" {
			// Put policy first so the turn's bounded tool output cannot truncate
			// it away when a listing fills the result budget.
			payload = struct {
				Policy  string `json:"root_policy"`
				Listing any    `json:"listing"`
			}{policy, result}
		}
		raw, err := json.Marshal(payload)
		return string(raw), err
	}
	result := folderlook.RunTurn(ctx, folderlook.TurnInput{
		Chat: chat, Model: model, Provider: resolved.provider, AgentName: rec.AgentName, Reference: reference,
		AskAllowed: ask, Look: look, TokenBudget: s.deps.Turns.TokenBudget(),
	})
	receipt := &TurnReceipt{Status: result.Status, Reason: result.Reason, Model: model, Tokens: result.Tokens,
		ModelCalls: result.ModelCalls, ToolCalls: result.ToolCalls, Looks: result.Looks, StartedAt: now, FinishedAt: s.deps.Now().UTC()}
	if result.Status == TurnSkipped {
		receipt.Cause, receipt.CauseFixable = causeOf(result.Cause, rec.AgentName)
		if result.Err != nil {
			s.logSkippedLook(rec, turnModel{name: model, provider: resolved.provider, reason: result.Reason}, result.Err)
		}
	}
	if result.Reply == "" {
		return receipt, nil
	}
	ids := make(map[string]bool, len(candidates))
	for _, c := range candidates {
		ids[c.ID] = true
	}
	var nested []string
	for _, f := range m.Folders {
		if strings.Contains(f.Path, "/") {
			nested = append(nested, f.Path)
		}
	}
	parsed := folderlook.Parse(result.Reply, folderlook.ParseOptions{Candidates: ids, Steps: folderlook.StepHandles(steps), FolderPaths: nested})
	if !ask {
		// A question written when the facts are clear is not shown.
		parsed.Question = ""
	}
	parsed.Source, parsed.Model, parsed.TicketID = folderlook.SourceFirstLookModel, model, rec.TicketID
	return receipt, &parsed
}

// applyRanking marks the candidates the agent ranked and gives them its why
// line; ids it named that are not candidates were dropped by the parser.
func applyRanking(candidates []folderlook.Candidate, sections *folderlook.Sections) []folderlook.Candidate {
	if sections == nil {
		return candidates
	}
	why := make(map[string]string, len(sections.Tools))
	for _, tool := range sections.Tools {
		why[tool.ID] = tool.Why
	}
	for i := range candidates {
		if line, ok := why[candidates[i].ID]; ok {
			candidates[i].Ranked = true
			if line != "" {
				candidates[i].Why = line
			}
		}
	}
	return candidates
}

// MemoryTitle opens the one memory entry a folder agent keeps.
const MemoryTitle = "What this folder is:"

// maxMemorySentences bounds the memory note (PRD FR30: at most three lines).
const maxMemorySentences = 3

// remember writes, or replaces, the workspace memory entry "What this
// folder is" from the agent's sentence and the host's facts (PRD FR30). No
// model words, no entry; one with a path is refused.
func (s *Service) remember(rec *Record) {
	if s.deps.Memory == nil || rec == nil || rec.Sections == nil || rec.Sections.WhatItIs == "" {
		return
	}
	text := MemoryTitle + " " + rec.Sections.WhatItIs
	if facts := foldermap.FactsLine(rec.Facts); facts != "" {
		text += " Ori found: " + facts + "."
	}
	if sentences(text) > maxMemorySentences+1 || folderlook.NamesPath(text, nil) || utf8.RuneCountInString(text) > MemoryMaxRunes {
		logger.Warn("Folder agent memory note refused", logger.Fields{"workspace_id": rec.WorkspaceID})
		return
	}
	provenance := folderlook.SourceFirstLookModel + "/" + provenanceWord(rec.Sections.Model) + "/" + provenanceWord(rec.TicketID)
	if err := s.deps.Memory.Remember(rec.WorkspaceID, text, provenance); err != nil {
		logger.Warn("Folder agent could not write its memory note", logger.Fields{"workspace_id": rec.WorkspaceID, "error": err.Error()})
	}
}

// MemoryMaxRunes is workspace memory's own line cap.
const MemoryMaxRunes = 500

func sentences(text string) int {
	n := 0
	for i, r := range text {
		if (r == '.' || r == '!' || r == '?') && (i+1 == len(text) || text[i+1] == ' ') {
			n++
		}
	}
	return n
}

// provenanceWord keeps a provenance part inside memory's provenance slot.
func provenanceWord(text string) string {
	text = strings.Map(func(r rune) rune {
		if r == ',' || r == ']' || r == '[' || r == '/' || r == ' ' {
			return '-'
		}
		return r
	}, strings.TrimSpace(text))
	if text == "" {
		return "unknown"
	}
	return text
}

func (s *Service) assignedRootCurrent(ctx context.Context, rec *Record, root string) bool {
	verified, ok := s.assignedRoot(ctx, rec)
	return ok && verified == root
}

// Record reads a user's record for the workspace's own folder.
func (s *Service) Record(userID, workspaceID string) (*Record, error) {
	return s.RecordAt(userID, RecordKey{WorkspaceID: workspaceID})
}

// RecordAt reads a user's record at key. A linked folder that is no longer
// linked has no record; one that is linked but can no longer be verified keeps
// its report, which then offers nothing to set up (its policy is unresolved).
func (s *Service) RecordAt(userID string, key RecordKey) (*Record, error) {
	if s == nil || s.deps.Store == nil {
		return nil, ErrUnavailable
	}
	rec, err := s.deps.Store.ReadAt(key)
	if err != nil {
		return nil, err
	}
	if rec.OwnerUserID != userID {
		return nil, ErrNotOwner
	}
	if rec.Linked() {
		if _, err := s.linkedRoot(rec); errors.Is(err, ErrLinkGone) {
			return nil, ErrNoRecord
		}
		return s.effectiveRecord(rec), nil
	}
	if s.staleBecame(rec) {
		// A become press that never committed: the workspace is not the
		// folder's place, and its linked report still stands.
		return nil, ErrNoRecord
	}
	// A report from a previous anchor or assignment is not authority for
	// subsequent setup on a different folder or by a removed manager.
	if rec.AssignedLink != "" {
		if _, ok := s.assignedRoot(context.Background(), rec); !ok {
			return nil, ErrWrongState
		}
	}
	return s.effectiveRecord(rec), nil
}

// ViewAt reads the report at key; a linked key never falls back to the
// workspace's own report or station.
func (s *Service) ViewAt(ctx context.Context, userID string, key RecordKey) (View, error) {
	if key.Link == "" {
		return s.View(ctx, userID, key.WorkspaceID)
	}
	rec, err := s.RecordAt(userID, key)
	if err != nil {
		return View{}, err
	}
	return s.viewOf(ctx, rec), nil
}

// View reads the report for one workspace.
func (s *Service) View(ctx context.Context, userID, workspaceID string) (View, error) {
	rec, err := s.Record(userID, workspaceID)
	if errors.Is(err, ErrWrongState) {
		if v, ok := s.releasedAdviceView(ctx, userID, workspaceID); ok {
			return v, nil
		}
	}
	if errors.Is(err, ErrNoRecord) {
		if v, _, ok := s.inboxStation(userID, workspaceID); ok && s.deps.StationAvailable != nil && s.deps.StationAvailable(userID, workspaceID) {
			return v, nil
		}
	}
	if err != nil {
		return View{}, err
	}
	return s.viewOf(ctx, rec), nil
}

// List returns every folder record the user owns whose workspace still
// exists, for Needs you and the map.
func (s *Service) List(ctx context.Context, userID string) []View {
	if s == nil || s.deps.Workspaces == nil {
		return nil
	}
	ids, err := s.deps.Workspaces.IDs()
	if err != nil {
		return nil
	}
	var out []View
	for _, id := range ids {
		rec, err := s.deps.Store.Read(id)
		if err != nil || rec.OwnerUserID != userID || s.staleBecame(rec) {
			continue
		}
		// A completed guided recommendation may now be a receipt only. The
		// Map must not surface a richer report than its workspace can open.
		if strings.HasPrefix(rec.AssignedLink, GuidedDocumentsLinkPrefix) && completed(rec) && filingAdviceOnly(rec.Setup.Lines) {
			if v, err := s.View(ctx, userID, id); err == nil {
				out = append(out, v)
			}
			continue
		}
		out = append(out, s.viewOf(ctx, rec))
	}
	return out
}

// Keep puts the report aside (PRD FR27): the workspace stays at the Folder
// stage with its agent; no further look is scheduled.
func (s *Service) Keep(ctx context.Context, userID, workspaceID string) (View, error) {
	return s.KeepAt(ctx, userID, RecordKey{WorkspaceID: workspaceID})
}

// KeepAt is Keep for the record at key.
func (s *Service) KeepAt(ctx context.Context, userID string, key RecordKey) (View, error) {
	if _, err := s.RecordAt(userID, key); err != nil {
		return View{}, err
	}
	rec, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.State != StateReported {
			return ErrWrongState
		}
		r.State = StateKept
		return nil
	})
	if err != nil {
		return View{}, err
	}
	return s.viewOf(ctx, rec), nil
}

// LookFurther continues the walk from the unopened folders under a fresh
// budget, the named folders first (PRD FR18).
func (s *Service) LookFurther(ctx context.Context, userID, workspaceID string, first []string, hint string) (View, error) {
	return s.LookFurtherAt(ctx, userID, RecordKey{WorkspaceID: workspaceID}, first, hint)
}

// LookFurtherAt is LookFurther for the record at key. A linked folder is
// looked at again only while it is still the folder that was linked, and its
// lead's Toolbox is never touched.
func (s *Service) LookFurtherAt(ctx context.Context, userID string, key RecordKey, first []string, hint string) (View, error) {
	current, err := s.RecordAt(userID, key)
	if err != nil {
		return View{}, err
	}
	// A bounded Everyday look must not become a recursive walk.
	if (current.DocumentsLook != nil || current.DesktopLook != nil) && current.State != StateFailed {
		return View{}, ErrWrongState
	}
	if current.Linked() {
		if _, err := s.linkedRoot(current); err != nil {
			return View{}, ErrWrongState
		}
	}
	if len(first) > 3 {
		first = first[:3]
	}
	for i, rel := range first {
		cleaned, err := foldermap.CleanRel(rel)
		if err != nil {
			return View{}, fmt.Errorf("%w: %s", personalassistant.ErrValidation, "choose folders from the report")
		}
		first[i] = cleaned
	}
	// The owner's typed answer to the question: one line, no path, carried
	// into the next turn once.
	hint = strings.Join(strings.Fields(hint), " ")
	if utf8.RuneCountInString(hint) > folderlook.HintMaxRunes || folderlook.NamesPath(hint, nil) {
		return View{}, fmt.Errorf("%w: %s", personalassistant.ErrValidation, "answer in one line, without paths")
	}
	rec, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		if r.State != StateReported && r.State != StateKept && r.State != StateSetUp && r.State != StateFailed {
			return ErrWrongState
		}
		r.State, r.Failure, r.Hint = StateLooking, "", hint
		r.HireFaces, r.HireEdits = nil, nil
		r.Progress.Turn, r.Progress.Folder = false, ""
		// The lead now looks itself: the report is no longer the carried one.
		r.CarriedOver = false
		return nil
	})
	if err != nil {
		return View{}, err
	}
	if !rec.Linked() && !rec.KeepsToolbox && rec.DocumentsLook == nil {
		s.pin(key.WorkspaceID, rec.AgentName, true)
	}
	s.startLook(key, first)
	return s.viewOf(ctx, rec), nil
}

// SetUpRequest is what the owner confirmed on the plan card.
type SetUpRequest struct {
	PlanDigest string
	// Selected are the optional candidates left selected; required ones
	// always run. Set it up writes no workspace goal: the suggested goal is
	// offered once the run is done (AnswerGoal).
	Selected []string
	// HireEdits are pending create-only name/model choices by host hire identity.
	HireEdits map[string]HireEdit
	// HireFaces are the faces shown on the card, keyed by hire identity or name.
	// An empty character id explicitly chooses the generated face.
	HireFaces map[string]string
}

// SetUp confirms the plan and runs it in the background (PRD FR32).
func (s *Service) SetUp(ctx context.Context, userID, workspaceID string, req SetUpRequest) (View, error) {
	return s.SetUpAt(ctx, userID, RecordKey{WorkspaceID: workspaceID}, req)
}

// SetUpAt is SetUp for the record at key. A linked folder's plan never holds
// the group or Home step, and its run leaves the lead's Toolbox, memory and
// backlog alone (link-folder-look).
func (s *Service) SetUpAt(ctx context.Context, userID string, key RecordKey, req SetUpRequest) (View, error) {
	workspaceID := key.WorkspaceID
	current, err := s.RecordAt(userID, key)
	if err != nil {
		return View{}, err
	}
	if !setUpAllowed(current) {
		return View{}, ErrWrongState
	}
	linked := current.Linked()
	if linked {
		if _, err := s.linkedRoot(current); err != nil {
			return View{}, personalassistant.ErrFolderPlanChanged
		}
	} else if current.BecameFrom != "" {
		// The place's folder must still be the one that was looked at.
		if root, err := s.recordRoot(current); err != nil || !becameRootCurrent(current, root) {
			return View{}, personalassistant.ErrFolderPlanChanged
		}
	}
	selected, planDigest := req.Selected, req.PlanDigest
	edits, err := s.checkedHireEdits(ctx, *current, selected, req.HireEdits)
	if err != nil {
		return View{}, err
	}
	preview := *current
	preview.HireEdits = edits
	plan := BuildPlan(preview, selected)
	if s.legacyHomeChoice(current, plan) {
		return View{}, personalassistant.ErrFolderPlanChanged
	}
	if linked && !linkedPlanAllowed(plan) {
		return View{}, personalassistant.ErrFolderPlanChanged
	}
	if plan.BranchLook != "" {
		root, err := s.recordRoot(current)
		if err != nil || plan.CheckBranchWitnesses(root, current.Map) != nil {
			return View{}, personalassistant.ErrFolderPlanChanged
		}
	}
	if plan.Digest != planDigest {
		return View{}, personalassistant.ErrFolderPlanChanged
	}
	if len(plan.RuleIDs) > 0 {
		view, err := s.deps.Rules.RuleView(workspaceID)
		if err != nil || view.Revision != plan.RuleRevision {
			return View{}, personalassistant.ErrFolderPlanChanged
		}
		if view.Approved+len(plan.RuleIDs) > workspace.MaxWorkspaceRules {
			return View{}, &Refusal{Status: http.StatusConflict, Code: "rules_full", Message: workspace.RulesFullSentence}
		}
	}
	// Nothing runs until the owner confirmed what the folder is (PRD FR10),
	// and nothing is recommended after "something else" until a look with
	// their words followed it (PRD FR6).
	if premiseOwed(current) || premiseWithdrawn(current) {
		return View{}, ErrPremiseOwed
	}
	// The group and Home steps reshape or move the workspace: never while one
	// of its tickets runs or waits for a choice (PRD 18).
	if sentence := s.ticketOpen(workspaceID, plan); !linked && sentence != "" {
		return View{}, &Refusal{Code: "ticket_open", Status: http.StatusConflict, Message: sentence}
	}
	if !plan.Runnable {
		if current.RootPolicy != folderlook.RootOrdinary {
			return View{}, personalassistant.ErrFolderPlanChanged
		}
		return View{}, ErrNothingToSet
	}
	if s.deps.Setups == nil {
		return View{}, ErrUnavailable
	}
	faces, err := confirmedHireFaces(*current, plan.Hires, req.HireFaces)
	if err != nil {
		return View{}, err
	}
	applyHireFaces(&plan, faces)
	// Rules are a memory-only decision; accepting them with a Filing recommendation
	// must not release the first-look pin or opt into a wider follow-up.
	adviceOnly := adviceOrRulesOnly(plan)
	rec, err := s.deps.Store.UpdateAt(key, func(r *Record) error {
		if !setUpAllowed(r) {
			return ErrWrongState
		}
		if e := s.effectiveRecord(r); premiseOwed(e) || premiseWithdrawn(e) {
			return ErrPremiseOwed
		}
		if current.RootPolicy != folderlook.RootOrdinary {
			// Persist the choices actually confirmed, only on this mutation.
			// Otherwise a legacy model goal could resurface after the safe run
			// completed and its report became a historical receipt.
			r.Candidates, r.Sections, r.Stage = current.Candidates, current.Sections, current.Stage
		}
		r.State = StateSettingUp
		r.HireFaces, r.HireEdits = faces, cloneHireEdits(edits)
		// Once the run is done the Commander offers to learn the songs; a
		// folder set up before this build never is, nor a linked folder.
		r.OffersSongs = !adviceOnly && !linked
		// The first step is under way from this moment; the run marks each
		// line as it reaches it.
		lines := append([]personalassistant.FolderPlanLine(nil), plan.Lines...)
		for i := range lines {
			if lines[i].Kind != personalassistant.FolderPlanFolder {
				lines[i].State = personalassistant.FolderLineWorking
				break
			}
		}
		r.Setup = &Setup{Stage: plan.Stage, Selected: plan.Selected, Lines: lines,
			Status: personalassistant.FolderSetupRunning, StartedAt: s.deps.Now().UTC()}
		if selected != nil {
			kept := make([]string, 0, len(plan.Candidates))
			for _, c := range plan.Candidates {
				kept = append(kept, c.ID)
			}
			r.Declined = appendDeclined(r.Declined, r.Candidates, kept)
		}
		return nil
	})
	if err != nil {
		return View{}, err
	}
	// Recommending a station is not authority to widen OR release the
	// first-look pin. Leave the manager exactly as the owner had it. A linked
	// folder's lead was never pinned, and neither is the lead of a place that
	// keeps its write access (linked-folder-becomes-place PRD 43).
	keepsToolbox := linked || current.KeepsToolbox
	if !adviceOnly && !keepsToolbox {
		s.pin(workspaceID, rec.AgentName, true)
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		// The run outlives the request that confirmed it: the request's values
		// travel with it, its cancellation does not.
		result := RunResult{Status: personalassistant.FolderSetupStopped, StopReason: personalassistant.FolderStopPlanChanged}
		if s.CheckPlanAt(key, plan) == nil {
			result = s.deps.Setups.Run(context.WithoutCancel(ctx), *rec, plan, func(lines []personalassistant.FolderPlanLine) {
				_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
					if r.Setup != nil {
						r.Setup.Lines = lines
					}
					return nil
				})
			})
		}
		status, reason := result.Status, result.StopReason
		nextID := ""
		if status == personalassistant.FolderSetupDone && !adviceOnly && !linked {
			nextID = s.createNextTicket(s.effectiveRecord(rec))
			// The first look is over: the agent works with the workspace's
			// tools, including any the run just added.
			if s.deps.Pins != nil && !keepsToolbox {
				if err := s.deps.Pins.Release(workspaceID, rec.AgentName); err != nil {
					logger.Warn("Folder agent could not release its first-look pin", logger.Fields{"workspace_id": workspaceID, "error": err.Error()})
				}
			}
		}
		_, _ = s.deps.Store.UpdateAt(key, func(r *Record) error {
			if r.Setup != nil {
				r.Setup.Status, r.Setup.StopReason, r.Setup.FinishedAt = status, reason, s.deps.Now().UTC()
				r.Setup.Receipt = result.Receipt.Clean()
			}
			if nextID != "" {
				r.NextTicketID = nextID
			}
			r.State = StateSetUp
			return nil
		})
	}()
	return s.viewOf(ctx, rec), nil
}

// appendDeclined records the ranked optional candidates the owner unticked.
func appendDeclined(declined []string, candidates []folderlook.Candidate, selected []string) []string {
	kept := make(map[string]bool, len(selected))
	for _, id := range selected {
		kept[id] = true
	}
	seen := make(map[string]bool, len(declined))
	for _, id := range declined {
		seen[id] = true
	}
	for _, c := range candidates {
		if c.Required || !c.Ranked || c.Action == folderlook.ActionAlreadyHere || kept[c.ID] || seen[c.ID] {
			continue
		}
		seen[c.ID] = true
		declined = append(declined, c.ID)
	}
	return declined
}

// Plan returns the plan card for the owner's own choice among the offered
// steps, so the card can show the lines and digest the owner will confirm.
func (s *Service) Plan(userID, workspaceID string, selected []string) (PlanView, error) {
	rec, err := s.Record(userID, workspaceID)
	if err != nil {
		return PlanView{}, err
	}
	// Plan is a new preview, not the historical receipt returned by View.
	copy := *rec
	copy.State = StateReported
	return *planViewOf(BuildPlan(*s.effectiveRecord(&copy), selected)), nil
}

// createNextTicket adds the agent's suggested first ticket to the backlog,
// assigned to the folder's agent, once (PRD FR29). It never starts.
func (s *Service) createNextTicket(rec *Record) string {
	if rec.NextTicketID != "" || rec.Sections == nil || rec.Sections.Next == "" {
		return rec.NextTicketID
	}
	id, err := s.deps.Tickets.CreateBacklog(rec.WorkspaceID, rec.Sections.Next, rec.Sections.TicketWhy, rec.AgentName)
	if err != nil {
		logger.Warn("Folder agent could not add its first ticket", logger.Fields{"workspace_id": rec.WorkspaceID, "error": err.Error()})
		return ""
	}
	return id
}

// StartNext is the receipt's Start this: the owner's confirmed start of the
// agent's suggested first ticket.
func (s *Service) StartNext(ctx context.Context, userID, workspaceID string) (View, error) {
	current, err := s.Record(userID, workspaceID)
	if err != nil {
		return View{}, err
	}
	if current.NextTicketID == "" || current.NextStarted {
		return View{}, ErrWrongState
	}
	if err := s.deps.Tickets.Start(workspaceID, current.NextTicketID); err != nil {
		return View{}, err
	}
	rec, err := s.deps.Store.Update(workspaceID, func(r *Record) error {
		r.NextStarted = true
		return nil
	})
	if err != nil {
		return View{}, err
	}
	return s.viewOf(ctx, rec), nil
}

// Answers to the suggested-goal offer.
const (
	GoalUsed      = "used"
	GoalDismissed = "dismissed"
)

// goalOffered says whether the suggested goal is offered now: the run is done,
// the agent suggested a goal, the owner has not answered, and the workspace has
// no goal of its own (PRD FR17, FR19). The Commander asks one thing at a time:
// while the offer to learn the songs waits for an answer, the goal waits too.
func (s *Service) goalOffered(ctx context.Context, rec *Record) bool {
	if rec == nil || rec.State != StateSetUp || rec.Setup == nil || rec.Setup.Status != personalassistant.FolderSetupDone ||
		rec.GoalAnswer != "" {
		return false
	}
	// The goal the agent wrote after learning the songs, else the first look's.
	if goal, _ := offeredGoal(rec); goal == "" {
		return false
	}
	if s.deps.Workspaces == nil {
		return false
	}
	if learningRunning(rec) || s.songsOffer(ctx, rec) != nil {
		return false
	}
	// A workspace started before this build carries its brief as its goal;
	// that is not a goal the owner chose.
	goal := strings.TrimSpace(s.deps.Workspaces.Goal(rec.WorkspaceID))
	return goal == "" || goal == strings.TrimSpace(rec.Brief)
}

// AnswerGoal is the owner's answer to the goal offer: use sets the workspace
// goal to the suggested sentence, or to edited when given (one line, at most
// 300 characters, no path); otherwise the offer is dismissed and the goal
// stays empty. The offer is answered once (PRD FR18).
func (s *Service) AnswerGoal(ctx context.Context, userID, workspaceID string, use bool, edited *string) (View, error) {
	current, err := s.Record(userID, workspaceID)
	if err != nil {
		return View{}, err
	}
	if !s.goalOffered(ctx, current) {
		return View{}, ErrWrongState
	}
	goal, _ := offeredGoal(current)
	if use && edited != nil {
		goal = *edited
	}
	answer := GoalDismissed
	if use {
		goal, err = personalassistant.NormalizeFolderBrief(goal)
		if err != nil || goal == "" || folderlook.NamesPath(goal, nil) {
			return View{}, fmt.Errorf("%w: %s", personalassistant.ErrValidation, "goal")
		}
		answer = GoalUsed
	}
	rec, err := s.deps.Store.Update(workspaceID, func(r *Record) error {
		if r.GoalAnswer != "" {
			return ErrWrongState
		}
		r.GoalAnswer = answer
		return nil
	})
	if err != nil {
		return View{}, err
	}
	if use {
		if err := s.deps.Workspaces.SetGoal(workspaceID, goal); err != nil {
			// The answer is not kept when the goal could not be written: the
			// owner can try again.
			_, _ = s.deps.Store.Update(workspaceID, func(r *Record) error {
				r.GoalAnswer = ""
				return nil
			})
			return View{}, err
		}
	}
	return s.viewOf(ctx, rec), nil
}

// setUpAllowed: a report waiting for an answer, one put aside, or a setup
// that stopped (Set it up again carries on from there).
func setUpAllowed(r *Record) bool {
	switch r.State {
	case StateReported, StateKept:
		return true
	case StateSetUp:
		return r.Setup != nil && r.Setup.Status == personalassistant.FolderSetupStopped
	}
	return false
}

// SweepInterrupted closes looks and runs a previous process left running.
// It runs once at startup and never starts a look.
func (s *Service) SweepInterrupted() int {
	if s == nil || s.deps.Workspaces == nil {
		return 0
	}
	ids, err := s.deps.Workspaces.IDs()
	if err != nil {
		return 0
	}
	closed := 0
	for _, id := range ids {
		closed += s.sweepLinked(id)
		rec, err := s.deps.Store.Read(id)
		if err != nil || (rec.State != StateLooking && rec.State != StateSettingUp && !learningRunning(rec) && !hasRunningReview(rec)) {
			continue
		}
		swept, err := s.deps.Store.Update(id, func(r *Record) error {
			// A reading of the songs a previous process left running is over;
			// whatever it read is kept, and the goal offer is no longer held.
			for i := range r.OrganizationRuns {
				run := &r.OrganizationRuns[i]
				if run.Result.Status == reviewRunning {
					run.Result.Status = "interrupted"
					run.Result.Skipped = len(run.Result.Files)
				}
			}
			if learningRunning(r) {
				r.Learning.Status, r.Learning.Song, r.Learning.FinishedAt = LearningStopped, "", s.deps.Now().UTC()
				r.Learning.Reason = LearningReasonRestarted
			}
			switch r.State {
			case StateLooking:
				if r.Map == nil {
					r.State, r.Failure = StateFailed, InterruptedSentence
				} else {
					r.State = StateReported
					r.Turn = &TurnReceipt{Status: TurnSkipped, Reason: SkipInterrupted, FinishedAt: s.deps.Now().UTC()}
				}
			case StateSettingUp:
				r.State = StateSetUp
				if r.Setup != nil {
					r.Setup.Status, r.Setup.StopReason = personalassistant.FolderSetupStopped, personalassistant.FolderStopInterrupted
				}
			}
			return nil
		})
		if err == nil {
			closed++
			// A look this process never finished ends here: its report (or its
			// failure) reaches the conversation like any other look's.
			if rec.State == StateLooking {
				s.announce(context.Background(), s.effectiveRecord(swept))
			}
		}
	}
	return closed
}

func newToken() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	return "fa-" + hex.EncodeToString(buf)
}
