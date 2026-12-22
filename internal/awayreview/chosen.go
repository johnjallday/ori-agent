package awayreview

import (
	"context"
	"encoding/json"
	"path/filepath"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/filesearch"
)

const chosenKey = "chosen" // deliberately absent from the managed keys
const accessLost = "Folder access lost. Choose the folder again for a new scan."

// A choice can create exactly one inventory. Its scope is the visit ID, not
// a reusable path hash. The DB retains counts but cannot reconstruct this
// binding. Workers and unlocked projections must not take the command lock.
type chosenScan struct {
	owner      string
	contents   bool
	root       filesearch.AwayRoot
	criteria   string // never serialize a one-time question into a session or archive
	comparison *Comparison
	saved      ScanRef // only in memory: a new grant can never reuse this one's rows
	cancel     context.CancelFunc
	stale      map[string]bool
	denied     map[string]bool
}

type chosenScans struct {
	mu      sync.Mutex
	byRun   map[string]*chosenScan
	pending map[string]string // failed cleanup: run -> owner
	recover bool
}

func (s *Service) bindChosen(run session, p pendingFolder) {
	c := &s.chosen
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.byRun == nil {
		c.byRun = make(map[string]*chosenScan)
	}
	g := &chosenScan{owner: p.owner, contents: p.Contents, root: p.root, stale: make(map[string]bool), denied: make(map[string]bool)}
	if run.Criteria != nil {
		data, _ := json.Marshal(run.Criteria)
		g.criteria = string(data)
	}
	if run.Saved != nil {
		comparison := run.Saved.Comparison
		g.comparison = &comparison
		g.saved = run.Saved.Definition.ScanRef
	}
	c.byRun[run.ID] = g
}

func (s *Service) chosenVisit(owner string, ref ScanRef) string {
	s.chosen.mu.Lock()
	defer s.chosen.mu.Unlock()
	for id, grant := range s.chosen.byRun {
		if grant.owner == owner && grant.saved == ref {
			return id
		}
	}
	return ""
}

func (s *Service) chosenComparison(owner, review string) *Comparison {
	s.chosen.mu.Lock()
	defer s.chosen.mu.Unlock()
	if g := s.chosen.byRun[review]; g != nil && g.owner == owner && g.comparison != nil {
		c := *g.comparison
		return &c
	}
	return nil
}

func (s *Service) chosenCriteria(owner, review string) string {
	s.chosen.mu.Lock()
	defer s.chosen.mu.Unlock()
	if g := s.chosen.byRun[review]; g != nil && g.owner == owner {
		return g.criteria
	}
	return ""
}

// A poll can detect revocation in the middle of a read. Cancel the same
// context used by the bounded disk reader and parser, not just publication.
func (s *Service) reviewChosen(ctx context.Context, owner string, run session) error {
	work, cancel := context.WithCancel(ctx)
	defer cancel()
	s.chosen.mu.Lock()
	g := s.chosen.byRun[run.ID]
	if g != nil && g.owner == owner {
		g.cancel = cancel
	}
	s.chosen.mu.Unlock()
	if g == nil || g.owner != owner || g.contents != run.Selected[0].Contents {
		return s.skip(ctx, owner, run, run.Selected[0])
	}
	err := s.reviewFolder(work, owner, run, run.Selected[0])
	if work.Err() != nil && ctx.Err() == nil {
		return s.skip(ctx, owner, run, run.Selected[0])
	}
	return err
}

// Retire in memory first. A cancelled poll or a busy database must never
// turn revocation into a temporary refusal. Deleting the private inventory
// also erases the hits and anonymizes away_seen via the existing triggers.
func (s *Service) retireChosen(remove func(*chosenScan) bool) {
	c := &s.chosen
	c.mu.Lock()
	for id, scan := range c.byRun {
		if remove(scan) {
			if scan.cancel != nil {
				scan.cancel()
			}
			delete(c.byRun, id)
			if c.pending == nil {
				c.pending = make(map[string]string)
			}
			c.pending[id] = scan.owner
		}
	}
	c.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// A failed delete remains queued for the next command and startup.
	_ = s.cleanChosen(ctx)
}

// No picker binding survives a process restart. Only a one-time visit uses
// its scan ID as scope; managed scopes are hashes. Also remove unpublished
// staging left by a crash without touching another owner's managed review.
func (s *Service) cleanChosen(ctx context.Context) error {
	c := &s.chosen
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.recover {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM away_inventory WHERE owner IN
		 (SELECT owner FROM away_sessions WHERE json_extract(session,'$.Selected[0].key')='chosen')`); err != nil {
			return err
		}
		if _, err := s.db.ExecContext(ctx, `DELETE FROM away_files WHERE scope=run AND run GLOB 'scan-*'`); err != nil {
			return err
		}
		c.recover = false
	}
	for id, owner := range c.pending {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM away_files WHERE owner=? AND scope=? AND run=?`, owner, id, id); err != nil {
			return err
		}
		delete(c.pending, id)
	}
	return nil
}

func (s *Service) chosenRoot(ctx context.Context, owner string, sel Selection) (filesearch.AwayRoot, bool) {
	c := &s.chosen
	c.mu.Lock()
	g := c.byRun[sel.Proof]
	c.mu.Unlock()
	if g == nil || owner != g.owner || sel.Contents != g.contents || sel.Share != "" {
		return filesearch.AwayRoot{}, false
	}
	if !s.stillChosen(ctx, owner, g.root) {
		if ctx.Err() == nil {
			s.retireChosen(func(scan *chosenScan) bool { return scan == g })
		}
		return filesearch.AwayRoot{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return g.root, c.byRun[sel.Proof] == g && ctx.Err() == nil
}

// A new marker or a replaced ancestor below a chosen root can invalidate
// one file without invalidating the other citations from this visit.
func (s *Service) evidenceCurrent(ctx context.Context, root filesearch.AwayRoot, sel Selection, file filesearch.AwayFile) bool {
	ok := root.Current(ctx, file)
	if sel.Key != chosenKey || ctx.Err() != nil {
		return ok && ctx.Err() == nil
	}
	var blocked string
	if !ok {
		blocked = root.BlockedAncestor(file)
	}
	c := &s.chosen
	c.mu.Lock()
	defer c.mu.Unlock()
	g := c.byRun[sel.Proof]
	if g == nil {
		return false
	}
	if !ok {
		g.stale[file.Witness] = true
		if blocked != "" {
			g.denied[blocked] = true
		}
	}
	for dir := filepath.Dir(file.Path); dir != "." && dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		if g.denied[dir] {
			return false
		}
	}
	return !g.stale[file.Witness]
}

func (run session) chosen() bool {
	return len(run.Selected) == 1 && run.Selected[0].Key == chosenKey
}

// Never enter the manager's file/advice/edit path. Return only the cited
// reference, not other passages, suggestions, related files or decisions.
func (s *Service) chosenReference(ctx context.Context, owner string, req Request) (View, error) {
	var r record
	const query = `SELECT ` + recordColumns + ` FROM away_files f WHERE owner=? AND scope=? AND run=? AND contents=1
	 AND rowid=? AND priority>=? AND (EXISTS(SELECT 1 FROM away_history WHERE owner=f.owner AND run=f.run)
	 OR EXISTS(SELECT 1 FROM away_sessions WHERE owner=f.owner AND json_extract(session,'$.ID')=f.run))`
	load := func(dst *record) bool {
		return dst.scan(s.db.QueryRowContext(ctx, query, owner, req.Review, req.Review, req.Citation.Row, finished)) == nil && dst.ref(req.Review) == *req.Citation
	}
	if !load(&r) || (r.finding.Status != "readable" && r.finding.Status != "partial") {
		return View{}, ErrChanged
	}
	code := r.finding.Understanding.CitedReference()
	sel := Selection{Key: chosenKey, Proof: req.Review, Contents: true}
	root, ok := s.chosenRoot(ctx, owner, sel)
	if !ok || code == "" || !s.evidenceCurrent(ctx, root, sel, r.file) || !load(&record{}) {
		return View{}, ErrChanged
	}
	u := &filesearch.Understanding{Reference: code, Sources: map[string]fileparser.Passage{"reference": r.finding.Understanding.Sources["reference"]}}
	d := Finding{Ref: req.Citation, Observation: filesearch.Observation{Understanding: u}}
	return View{Revision: s.revision, Folders: []Folder{{Selection: Selection{Key: chosenKey}, Location: root.Label, Findings: []Finding{d}}}}, nil
}
