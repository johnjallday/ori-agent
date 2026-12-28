package filesearch

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/knownfolder"
	"github.com/johnjallday/ori-agent/internal/resetstate"
)

const maxSources = 8

var errUnreadable = errors.New("unreadable search entry")

type Source struct {
	ID            string          `json:"id"`
	Label         string          `json:"label"`
	Generation    int             `json:"generation"`
	State         string          `json:"state"`
	Reason        string          `json:"reason,omitempty"`
	Count         int             `json:"count"`
	MappedAt      int64           `json:"mapped_at,omitempty"`
	Workspace     *WorkspaceMatch `json:"workspace,omitempty"`
	Background    bool            `json:"background"`
	Tracking      string          `json:"tracking,omitempty"`
	Checked       int             `json:"checked,omitempty"`
	root, witness string
}

type Options struct {
	LibraryHQ           func(context.Context, string) string
	LibraryTicket       func(context.Context, string, string, LibraryDeadline) (string, error)
	LibraryReviewed     func(context.Context, string, string) bool
	LibraryDestinations func(string) []LibraryDestination
	LibraryPreference   func(context.Context, string, string, string) string
	LibraryModel        func(string, string) LibraryModel
	Librarian           func(context.Context, string, string) string
	FolderShelf         func(owner, workspace string) *FolderShelf
	DB                  *sql.DB
	Policy              func() Policy
	Native              NativeSearch // optional; nil keeps search entirely on Ori's index
	Pick                func(context.Context) (string, bool, error)
	Gate                *resetstate.WorkGate
	ResolveAgent        ResolveRecipient
	// ValidLink checks the live workspace sidecar against its SQL directory reference.
	ValidLink func(owner, path string, match WorkspaceMatch) bool
}
type choice struct {
	id, kind      string
	chatTarget    foldercontext.Target // zero for a Files-only selection
	chatRevision  string
	expires       time.Time
	started       bool
	offered       []WorkspaceMatch
	source        string // previously reviewed source, if any
	root, witness string // only populated for a host-selected, unconfirmed review
}
type Service struct {
	Options
	tagApprovals     map[string]libraryConsent
	libraryApprovals map[string]libraryConsent
	libraryJobs      map[string]context.CancelFunc
	librarySerial    chan struct{}
	setupMu          sync.Mutex           // serialize setup confirmation; never held while waiting for user input
	mu               sync.Mutex           // serializes grant changes, publication, and snapshots
	places           map[tabKey]*tabPlace // ephemeral view descriptors, never written to the index
	intents          map[string]choice
	shares           map[string]pendingShare
	jobs             map[string]context.CancelFunc
	trackers         map[string]*tracker
	serial           chan struct{}
	lookups          []lookup // bounded, short-lived native candidates and pagination state
	nativeBusy       chan struct{}
	life             context.Context
	cancel           context.CancelFunc
	wg               sync.WaitGroup
	dispatch         func(context.Context, string, string) error // nil uses the fixed native document adapter
	afterPublish     func(context.Context)                       // deterministic test barrier, set before starting work
}

func New(ctx context.Context, o Options) (*Service, error) {
	if o.DB == nil || o.Policy == nil || o.Pick == nil {
		return nil, ErrUnavailable
	}
	// Never resume an interrupted manual scan. Only an explicit background
	// preference below starts a new watcher on reopen.
	if _, err := o.DB.ExecContext(ctx, `UPDATE filename_sources SET state='interrupted',reason='Refresh to finish mapping.' WHERE state IN ('queued','mapping')`); err != nil {
		return nil, ErrUnavailable
	}
	life, cancel := context.WithCancel(context.Background())
	s := &Service{
		Options:          o,
		libraryApprovals: make(map[string]libraryConsent),
		libraryJobs:      make(map[string]context.CancelFunc),
		librarySerial:    make(chan struct{}, 1),
		places:           make(map[tabKey]*tabPlace),
		intents:          map[string]choice{},
		shares:           map[string]pendingShare{},
		jobs:             map[string]context.CancelFunc{},
		trackers:         map[string]*tracker{},
		serial:           make(chan struct{}, 1),
		nativeBusy:       make(chan struct{}, 1),
		life:             life, cancel: cancel,
	}
	if err := s.resumeUpdates(ctx); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}
func (s *Service) Close() {
	s.mu.Lock()
	s.cancel()
	clear(s.intents)
	clear(s.shares)
	s.lookups = nil
	for _, v := range s.places {
		v.expires.Stop()
	}
	clear(s.places)
	s.mu.Unlock()
	s.wg.Wait()
}

// Begin is a mutation, not a status read. At most one short-lived choice per local owner.
func (s *Service) Begin(owner, kind string) (string, error) {
	return s.begin(owner, kind, foldercontext.Target{}, "")
}

func (s *Service) begin(owner, kind string, target foldercontext.Target, revision string) (string, error) {
	if owner == "" || (kind != "documents" && kind != "downloads" && kind != "custom") {
		return "", ErrRequest
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.life.Err() != nil {
		return "", ErrUnavailable
	}
	if prev := s.intents[owner]; prev.started && prev.root == "" && time.Now().Before(prev.expires) {
		return "", ErrChoice
	}
	id := rand.Text()
	s.intents[owner] = choice{id: id, kind: kind, chatTarget: target, chatRevision: revision, expires: time.Now().Add(2 * time.Minute)}
	return id, nil
}

// Select accepts only this owner's single-use intent. Even if the dialog is still
// open, removal/expiry invalidates it before it can commit or start work.
func (s *Service) Select(ctx context.Context, owner, id string) (*Source, error) {
	review, err := s.pickReview(ctx, owner, id, false)
	if err != nil || review == nil {
		return nil, err
	}
	return s.GrantReviewed(ctx, owner, review.ID)
}

// FolderReview discloses no raw path or filesystem identity to the browser.
// Its ID names one volatile selection, not a grant or workspace.
type FolderReview struct {
	ID      string           `json:"id"`
	Label   string           `json:"label"`
	Kind    string           `json:"kind"` // host-classified, not the pressed chip
	Matches []WorkspaceMatch `json:"matches,omitempty"`
	Source  string           `json:"source,omitempty"`
}

// Review resolves the folder on the host. No source exists and no filenames
// are enumerated as a consequence of this selection.
func (s *Service) Review(ctx context.Context, owner, id string) (*FolderReview, error) {
	return s.pickReview(ctx, owner, id, true)
}

func (s *Service) pickReview(ctx context.Context, owner, id string, workspace bool) (*FolderReview, error) {
	s.mu.Lock()
	c := s.intents[owner]
	if id == "" || c.id != id || c.started || time.Now().After(c.expires) || s.life.Err() != nil {
		s.mu.Unlock()
		return nil, ErrChoice
	}
	c.started = true
	s.intents[owner] = c
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	ctx, cancel := context.WithDeadline(ctx, c.expires)
	stop := context.AfterFunc(s.life, cancel)
	defer stop()
	defer cancel()
	defer func() {
		s.mu.Lock()
		if s.intents[owner].id == id {
			delete(s.intents, owner)
		}
		s.mu.Unlock()
	}()
	var path string
	var err error
	if c.kind == "custom" {
		var chosen bool
		path, chosen, err = s.Pick(ctx)
		if err != nil {
			return nil, ErrUnavailable
		}
		if !chosen {
			return nil, nil
		}
	} else {
		home, e := physicalGuard(s.Policy().Home)
		if e != nil {
			return nil, ErrUnavailable
		}
		name := map[string]string{"documents": "Documents", "downloads": "Downloads"}[c.kind]
		path, err = knownfolder.Resolve(home, c.kind, nil)
		if err != nil {
			return nil, ErrUnavailable
		}
		if path != filepath.Join(home, name) {
			return nil, ErrRoot
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.intents[owner].id != id || ctx.Err() != nil || s.life.Err() != nil {
		return nil, ErrChoice
	}
	if !s.Policy().allows(path) {
		return nil, ErrRoot
	}
	w, err := rootWitness(path)
	if err != nil {
		return nil, ErrUnavailable
	}
	source, err := s.sourceMatchLocked(ctx, owner, path, w)
	if err != nil {
		return nil, err
	}
	c.id, c.root, c.witness = rand.Text(), path, w
	c.kind = s.knownKind(path, w)
	if workspace {
		if source != nil {
			c.source = source.ID
		}
		c.offered, err = s.matchesLocked(ctx, owner, c)
		if err != nil {
			return nil, err
		}
	}
	c.expires = time.Now().Add(10 * time.Minute)
	s.intents[owner] = c
	return c.review(), nil
}

func (c choice) review() *FolderReview {
	return &FolderReview{ID: c.id, Label: filepath.Base(c.root), Kind: c.kind, Matches: slices.Clone(c.offered), Source: c.source}
}

// A basename is display only. Check the known location using the same
// physical-home and no-alias rules as the corresponding chip. Do not open
// unrelated known directories while reviewing an ordinary project.
func (s *Service) knownKind(path, witness string) string {
	home, err := physicalGuard(s.Policy().Home)
	if err != nil {
		return "custom"
	}
	for kind, name := range map[string]string{"documents": "Documents", "downloads": "Downloads"} {
		expected := filepath.Join(home, name)
		if folded(expected) != folded(path) {
			continue
		}
		p, err := knownfolder.Resolve(home, kind, nil)
		if err != nil || p != expected {
			continue
		}
		w, err := rootWitness(p)
		if err == nil && w == witness {
			return kind
		}
	}
	return "custom"
}

func (s *Service) sourceMatchLocked(ctx context.Context, owner, path, w string) (*Source, error) {
	sources, err := s.sourcesLocked(ctx, owner, false)
	if err != nil {
		return nil, err
	}
	for _, v := range sources {
		if v.witness == w && v.root == path {
			return &v, nil
		}
		if overlap(path, v.root) || v.witness == w {
			return nil, ErrOverlap
		}
	}
	if len(sources) >= maxSources {
		return nil, ErrLimit
	}
	return nil, nil
}

func (s *Service) reviewedLocked(owner, id string) (choice, error) {
	c := s.intents[owner]
	if id == "" || c.id != id || c.root == "" || time.Now().After(c.expires) || s.life.Err() != nil {
		return choice{}, ErrChoice
	}
	if !s.current(Source{root: c.root, witness: c.witness}) {
		return choice{}, ErrRoot
	}
	return c, nil
}

// ReviewedRoot is for the host's workspace creator, never serialized. Only
// the selected root can be linked, and policy is rechecked at use time.
func (s *Service) ReviewedRoot(ctx context.Context, owner, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.reviewedLocked(owner, id)
	if err != nil {
		return "", err
	}
	if _, err = s.sourceMatchLocked(ctx, owner, c.root, c.witness); err != nil {
		return "", err
	}
	return c.root, nil
}

// ResumeReview returns only display information for an unchanged live pick.
func (s *Service) ResumeReview(ctx context.Context, owner, id string) (*FolderReview, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.resumeLocked(ctx, owner, id)
	if err != nil {
		return nil, err
	}
	return c.review(), nil
}

// PickForChat binds the target before opening the native picker. An ordinary
// Files review cannot subsequently be claimed for an arbitrary conversation.
func (s *Service) PickForChat(ctx context.Context, owner string, target foldercontext.Target, revision, kind string) (*FolderReview, error) {
	if !target.Valid() {
		return nil, ErrChoice
	}
	intent, err := s.begin(owner, kind, target, revision)
	if err != nil {
		return nil, err
	}
	return s.Review(ctx, owner, intent)
}

// ResumeForChat returns display data and a host-only root, never a new pick.
func (s *Service) ResumeForChat(ctx context.Context, owner string, target foldercontext.Target, revision, id string) (*FolderReview, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !target.Valid() || s.intents[owner].chatTarget != target || s.intents[owner].chatRevision != revision {
		return nil, "", ErrChoice
	}
	c, err := s.resumeLocked(ctx, owner, id)
	if err != nil {
		return nil, "", err
	}
	return c.review(), c.root, nil
}

func (s *Service) resumeLocked(ctx context.Context, owner, id string) (choice, error) {
	c, err := s.reviewedLocked(owner, id)
	if err != nil {
		return choice{}, err
	}
	existing, err := s.sourceMatchLocked(ctx, owner, c.root, c.witness)
	if err != nil {
		return choice{}, err
	}
	if (existing != nil && existing.ID != c.source) || (existing == nil && c.source != "") {
		return choice{}, ErrChoice
	}
	matches, err := s.matchesLocked(ctx, owner, c)
	if err != nil {
		return choice{}, err
	}
	if !slices.Equal(c.offered, matches) {
		return choice{}, ErrChoice
	}
	return c, nil
}

func (s *Service) GrantReviewed(ctx context.Context, owner, id string) (*Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, err := s.reviewedLocked(owner, id)
	if err != nil {
		return nil, err
	}
	delete(s.intents, owner)
	if existing, e := s.sourceMatchLocked(ctx, owner, c.root, c.witness); e != nil || existing != nil {
		return existing, e
	}
	path, w := c.root, c.witness
	v := Source{ID: rand.Text(), Label: filepath.Base(path), Generation: 1, State: "queued", root: path, witness: w}
	release, err := s.Gate.Enter()
	if err != nil {
		return nil, ErrUnavailable
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES(?,?,?,?,1,'queued')`, v.ID, owner, path, w)
	if err != nil {
		release()
		return nil, ErrUnavailable
	}
	s.startLocked(v, release)
	return &v, nil
}
func (s *Service) Sources(ctx context.Context, owner string) ([]Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.visibleSourcesLocked(ctx, owner)
}

func (s *Service) visibleSourcesLocked(ctx context.Context, owner string) ([]Source, error) {
	sources, err := s.sourcesLocked(ctx, owner, true)
	if err != nil {
		return nil, err
	}
	for i := range sources {
		v := &sources[i]
		// An unavailable folder keeps its saved connection, so the workspace's
		// row can say the folder is unavailable instead of "not searchable".
		// The listing projects only the link recorded for this source and
		// compares stored identities; it never observes the missing folder.
		matches, e := s.matchesLocked(ctx, owner, choice{root: v.root, witness: v.witness, source: v.ID})
		if e != nil {
			return nil, e
		}
		for _, m := range matches {
			if m.Connected {
				v.Workspace = &m
				break
			}
		}
	}
	return sources, nil
}
func (s *Service) sourcesLocked(ctx context.Context, owner string, verify bool) ([]Source, error) {
	if owner == "" || s.life.Err() != nil {
		return nil, ErrUnavailable
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id,root,witness,generation,state,reason,mapped_at,background,(SELECT COUNT(*) FROM filename_entries WHERE source=g.id AND generation=g.generation) FROM filename_sources g WHERE owner=? ORDER BY rowid LIMIT 9`, owner)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	out := []Source{}
	for rows.Next() {
		var v Source
		if err = rows.Scan(&v.ID, &v.root, &v.witness, &v.Generation, &v.State, &v.Reason, &v.MappedAt, &v.Background, &v.Count); err != nil {
			return nil, ErrUnavailable
		}
		if t := s.trackers[v.ID]; t != nil {
			v.Tracking, v.Checked = t.state, t.checked
		}
		v.Label = filepath.Base(v.root)
		if verify && !s.current(v) {
			if s.Policy().allows(v.root) && disconnected(v) {
				v.State = "offline"
				v.Reason = "Drive offline. Showing last known locations only."
				out = append(out, v)
				continue
			}
			v.State = "unavailable"
			v.Reason = "Reconnect the original folder and refresh, or remove it and choose another."
			v.Count = 0
		}
		out = append(out, v)
	}
	if rows.Err() != nil || len(out) > maxSources {
		return nil, ErrUnavailable
	}
	return out, nil
}
func (s *Service) current(v Source) bool {
	if !s.Policy().allows(v.root) {
		return false
	}
	w, err := rootWitness(v.root)
	return err == nil && w == v.witness
}
func (s *Service) Remove(ctx context.Context, owner, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if owner == "" || s.life.Err() != nil {
		return ErrUnavailable
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `DELETE FROM filename_sources WHERE id=? AND owner=?`, id, owner)
	if err != nil {
		return ErrUnavailable
	}
	n, err := res.RowsAffected()
	if err != nil || n != 1 {
		return ErrMissing
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM filename_entries WHERE source=?`, id); err != nil {
		return ErrUnavailable
	}
	if tx.Commit() != nil {
		return ErrUnavailable
	}
	delete(s.intents, owner)
	s.cancelLibraryLocked(id)
	s.forgetLocked(id)
	s.stopTrackingLocked(id)
	for key, place := range s.places {
		if key.owner == owner {
			place.desk = nil
			place.files = nil
		}
	}
	if cancel := s.jobs[id]; cancel != nil {
		cancel()
	}
	return nil
}
func (s *Service) Refresh(ctx context.Context, owner, id string, gen int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, err := s.sourcesLocked(ctx, owner, false)
	if err != nil {
		return err
	}
	for _, v := range ss {
		if v.ID != id || v.Generation != gen {
			continue
		}
		// A prior failed read is retryable only on the same physical root.
		if !s.current(v) || s.jobs[id] != nil {
			return ErrUnavailable
		}
		release, e := s.Gate.Enter()
		if e != nil {
			return ErrUnavailable
		}
		tx, e := s.DB.BeginTx(ctx, nil)
		if e == nil {
			defer func() { _ = tx.Rollback() }()
			// Retain only the previous generation for first-seen attribution while
			// remapping. It is not queryable or actionable in the new generation.
			_, e = tx.ExecContext(ctx, `DELETE FROM filename_entries WHERE source=? AND generation<>?`, v.ID, gen)
			if e == nil {
				_, e = tx.ExecContext(ctx, `UPDATE filename_sources SET generation=generation+1,state='queued',reason='' WHERE id=? AND owner=?`, id, owner)
			}
			if e == nil {
				e = tx.Commit()
			}
		}
		if e != nil {
			release()
			return ErrUnavailable
		}
		s.forgetLocked(id)
		v.Generation++
		s.stopTrackingLocked(id)
		s.startLocked(v, release)
		if v.Background {
			s.trackLocked(v)
		}
		return nil
	}
	return ErrMissing
}

func (s *Service) startLocked(v Source, release func()) {
	ctx, cancel := context.WithCancel(s.life)
	s.jobs[v.ID] = cancel
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer release()
		defer cancel()
		defer func() { s.mu.Lock(); delete(s.jobs, v.ID); s.mu.Unlock() }()
		select {
		case s.serial <- struct{}{}:
			defer func() { <-s.serial }()
		case <-ctx.Done():
			return
		}
		s.scan(ctx, v)
	}()
}
func (s *Service) scan(ctx context.Context, v Source) {
	update := func(state, reason string, done bool) error {
		t := int64(0)
		if done {
			t = time.Now().Unix()
		}
		_, err := s.DB.ExecContext(ctx, `UPDATE filename_sources SET state=?,reason=?,mapped_at=CASE WHEN ?>0 THEN ? ELSE mapped_at END WHERE id=? AND generation=?`, state, reason, t, t, v.ID, v.Generation)
		return err
	}
	if update("mapping", "", false) != nil {
		return
	}
	scanCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	err := walk(scanCtx, v, func(rows []entry) error {
		if !s.current(v) {
			return ErrUnavailable
		}
		if err := s.publish(scanCtx, v, rows); err != nil {
			return err
		}
		if s.afterPublish != nil {
			s.afterPublish(scanCtx)
		}
		return nil
	})
	if ctx.Err() != nil {
		return
	}
	state, reason := "ready", ""
	switch {
	case errors.Is(err, ErrUnavailable) || !s.current(v):
		state, reason = "unavailable", "Cannot read this folder."
	case errors.Is(err, errUnreadable):
		state, reason = "partial", "Some folders or filenames could not be read."
	case errors.Is(err, ErrMissing):
		state, reason = "partial", "A folder changed or could not be checked during mapping."
	case err != nil:
		state, reason = "partial", "Not every entry fit within the search limits."
	}
	_, _ = s.DB.ExecContext(ctx, `DELETE FROM filename_entries WHERE source=? AND generation<?`, v.ID, v.Generation)
	_ = update(state, reason, state == "ready" || state == "partial")
}
