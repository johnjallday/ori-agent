package awayreview

import (
	"context"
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
	owner    string
	contents bool
	root     filesearch.AwayRoot
	stale    map[string]bool // file versions observed to have lost access; never revive on reconnect
}

type chosenScans struct {
	mu    sync.Mutex
	byRun map[string]*chosenScan
}

func (s *Service) bindChosen(id string, p pendingFolder) {
	c := &s.chosen
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.byRun == nil {
		c.byRun = make(map[string]*chosenScan)
	}
	c.byRun[id] = &chosenScan{owner: p.owner, contents: p.Contents, root: p.root, stale: make(map[string]bool)}
}

// Retire in memory first. A cancelled poll or a busy database must never
// turn revocation into a temporary refusal. Deleting the private inventory
// also erases the hits and anonymizes away_seen via the existing triggers.
func (s *Service) retireChosen(remove func(*chosenScan) bool) {
	c := &s.chosen
	c.mu.Lock()
	ids := make(map[string]string)
	for id, scan := range c.byRun {
		if remove(scan) {
			delete(c.byRun, id)
			ids[id] = scan.owner
		}
	}
	c.mu.Unlock()
	if len(ids) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for id, owner := range ids {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM away_files WHERE owner=? AND scope=? AND run=?`, owner, id, id)
		_, _ = s.db.ExecContext(ctx, `UPDATE away_history SET criteria='' WHERE owner=? AND run=?`, owner, id)
	}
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
	c := &s.chosen
	c.mu.Lock()
	defer c.mu.Unlock()
	g := c.byRun[sel.Proof]
	if g == nil {
		return false
	}
	if !ok {
		g.stale[file.Witness] = true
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
	 AND rowid=? AND priority>=? AND EXISTS(SELECT 1 FROM away_history WHERE owner=f.owner AND run=f.run)`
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
