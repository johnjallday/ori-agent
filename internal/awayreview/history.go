package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

type Review struct {
	ID        string `json:"id"`
	Started   string `json:"started,omitempty"`
	Ended     string `json:"ended,omitempty"`
	Outcome   string `json:"outcome"`
	SavedScan bool   `json:"saved_scan,omitempty"`
}

func timestamp() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// Take the counts while this run still owns away_coverage. Only store the
// selection proof and depth, never a projected folder, manager name or AI.
func snapshot(ctx context.Context, db queryRower, owner string, run session) ([]Folder, error) {
	var folders []Folder
	for _, sel := range run.Selected {
		sel.Share = ""
		f := Folder{Selection: sel}
		keepCounts := isScan(run.ID) || (run.Saved != nil && run.criteriaFor(sel.Key) != nil)
		if err := visitCoverage(ctx, db, owner, run.ID, &f, keepCounts); err != nil {
			return nil, err
		}
		folders = append(folders, f)
	}
	return folders, nil
}

func archive(ctx context.Context, tx *sql.Tx, owner string, run session) error {
	folders, err := snapshot(ctx, tx, owner, run)
	if err != nil {
		return err
	}
	data, err := json.Marshal(folders)
	if err != nil {
		return err
	}
	var criteria []byte
	if run.Criteria != nil && !run.chosen() {
		criteria, err = json.Marshal(run.Criteria)
		if err != nil {
			return err
		}
	}
	var saved []byte
	if run.Saved != nil && !run.chosen() {
		saved, err = run.archiveSaved(ctx, tx, owner, folders)
		if err != nil {
			return err
		}
	}
	categories, err := run.categoryArchive()
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO away_history(owner,run,started,ended,outcome,folders,criteria,saved_scan,categories) VALUES(?,?,?,?,?,?,?,?,?)`, owner, run.ID, run.Started, run.Ended, run.State, string(data), string(criteria), string(saved), categories)
	return err
}

// Completion can win while the caller joins the worker. End only that run,
// and expire its AI ledger in the very same commit as the history entry.
func (s *Service) end(ctx context.Context, owner, id string) error {
	run, err := s.load(ctx, owner)
	if err != nil || run.ID != id {
		return ErrChanged
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err = changedOne(tx.ExecContext(ctx, `DELETE FROM away_sessions WHERE owner=? AND session=?`, owner, run.persisted)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM away_inventory WHERE owner=?`, owner); err != nil {
		return err
	}
	if run.State != "complete" {
		run.State, run.Ended = "interrupted", timestamp()
		if err := releaseCategories(ctx, tx, run); err != nil {
			return err
		}
	}
	if err = archive(ctx, tx, owner, run); err != nil {
		return err
	}
	return tx.Commit()
}

// A newer selection is a ceiling, including after End review and before
// inventory starts. An unrelated review doesn't erase other managers' work.
func (s *Service) latest(ctx context.Context, owner string, live session, f *Folder) (session, error) {
	for _, sel := range live.Selected {
		if live.ID != "" && sel.Key == f.Key {
			if sel.Proof != f.Proof {
				return session{}, ErrChanged
			}
			f.Selection = sel
			return s.published(ctx, owner, live, f)
		}
	}
	var last session
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT h.run,j.value FROM away_history h,json_each(h.folders) j
	 WHERE h.owner=? AND json_extract(j.value,'$.key')=? ORDER BY h.rowid DESC LIMIT 1`, owner, f.Key).Scan(&last.ID, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		// Pre-history profiles have only the last published inventory.
		err = s.db.QueryRowContext(ctx, `SELECT run,problem FROM away_coverage WHERE owner=? AND scope=?`, owner, f.Proof).Scan(&last.ID, &f.Problem)
		if errors.Is(err, sql.ErrNoRows) {
			return session{}, nil
		}
		if err == nil && f.Problem == revoked {
			return session{}, ErrChanged
		}
		f.Problem = ""
		return last, err
	}
	if err != nil {
		return session{}, err
	}
	var saved Folder
	if err := json.Unmarshal([]byte(raw), &saved); err != nil {
		return session{}, err
	}
	if saved.Proof != f.Proof || saved.Problem != "" {
		// A manager can still open an empty list, not a previous seat's files.
		return session{}, nil
	}
	f.Selection = saved.Selection
	return s.published(ctx, owner, last, f)
}

// An interrupted walk may never have published an inventory. It shouldn't
// silently settle an earlier decision. Only fall back to a published review
// when every subsequent selection kept the exact same proof and depth.
func (s *Service) published(ctx context.Context, owner string, latest session, f *Folder) (session, error) {
	var id, problem string
	err := s.db.QueryRowContext(ctx, `SELECT run,problem FROM away_coverage WHERE owner=? AND scope=?`, owner, f.Proof).Scan(&id, &problem)
	if errors.Is(err, sql.ErrNoRows) {
		return latest, nil
	}
	if err != nil {
		return session{}, err
	}
	if problem == revoked {
		return session{}, ErrChanged
	}
	if id == latest.ID {
		return latest, nil
	}
	var compatible bool
	err = s.db.QueryRowContext(ctx, `SELECT count(*)>0 AND min(json_extract(j.value,'$.proof')=? AND json_extract(j.value,'$.contents')=?)
	 FROM away_history h,json_each(h.folders) j WHERE h.owner=? AND json_extract(j.value,'$.key')=?
	 AND h.rowid >= (SELECT rowid FROM away_history WHERE owner=? AND run=?)`, f.Proof, f.Contents, owner, f.Key, owner, id).Scan(&compatible)
	if err != nil || !compatible {
		return latest, err
	}
	f.Share = ""
	return session{ID: id}, nil
}

// Do holds mu for commands. A full projection must not delay a pause or
// consent withdrawal. Discard it if a command won while we were reading.
func (s *Service) history(ctx context.Context, owner string, live session, req Request) (v View, err error) {
	revision := s.revision
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.closed || s.revision != revision {
			v, err = View{}, ErrChanged
		}
	}()
	v = View{Unattended: live.Categories != nil, Revision: revision, State: live.State, Reason: live.Reason, KeepRunning: live.KeepRunning, Review: req.Review, Scan: isScan(live.ID)}
	if live.ID != "" {
		v.History = append(v.History, Review{live.ID, live.Started, live.Ended, live.State, live.Saved != nil})
	}
	rows, err := s.db.QueryContext(ctx, `SELECT run,started,ended,outcome,saved_scan<>'' FROM away_history WHERE owner=? AND run<>? ORDER BY rowid DESC`, owner, live.ID)
	if err != nil {
		return View{}, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var h Review
		if err = rows.Scan(&h.ID, &h.Started, &h.Ended, &h.Outcome, &h.SavedScan); err != nil {
			return View{}, err
		}
		v.History = append(v.History, h)
	}
	if err = rows.Err(); err != nil {
		return View{}, err
	}
	scanReport := req.Action == "scan-report"
	if scanReport {
		v.History = slices.DeleteFunc(v.History, func(h Review) bool {
			return (!isScan(h.ID) && !h.SavedScan) || (h.Outcome != "complete" && h.Outcome != "interrupted")
		})
	}
	if len(v.History) == 0 {
		return View{}, ErrChanged
	}
	if v.Review == "" {
		v.Review = v.History[0].ID
	}
	selected := slices.IndexFunc(v.History, func(h Review) bool { return h.ID == v.Review })
	if selected < 0 {
		return View{}, ErrChanged
	}
	// Connections get only their authorized projection. In particular, do
	// not bundle the private list (or ordinary filenames) with this response.
	if req.Action == "connections" {
		v.History = nil
		v.Discovery, err = s.discovery(ctx, owner, live, v.Review)
		return v, err
	}
	v.References = &ReferenceIndex{Incomplete: v.History[selected].Outcome != "complete"}
	v.Saved = true
	var raw, savedScan, categories string
	err = s.db.QueryRowContext(ctx, `SELECT folders,saved_scan,categories FROM away_history WHERE owner=? AND run=?`, owner, v.Review).Scan(&raw, &savedScan, &categories)
	if errors.Is(err, sql.ErrNoRows) && v.Review == live.ID {
		v.Folders, err = snapshot(ctx, s.db, owner, live)
	} else if err == nil {
		err = json.Unmarshal([]byte(raw), &v.Folders)
	}
	if err != nil {
		return View{}, err
	}
	if v.Folders == nil {
		v.Folders = []Folder{}
	}
	if scanReport && savedScan != "" {
		var visit savedVisit
		if json.Unmarshal([]byte(savedScan), &visit) != nil {
			return View{}, ErrChanged
		}
		v.Folders = visit.scope(v.Folders)
	}
	if v.Review == live.ID && req.References == nil && !scanReport {
		v.AI, err = s.aiView(ctx, owner, live)
		if err != nil {
			return View{}, err
		}
	}
	// The consolidated view carries forward decisions from managers not
	// selected this time, without re-announcing their observations.
	if req.Review == "" {
		for _, key := range keys {
			if slices.ContainsFunc(v.Folders, func(f Folder) bool { return f.Key == key }) {
				continue
			}
			f := s.offer(ctx, owner, key)
			last, err := s.latest(ctx, owner, live, &f)
			if errors.Is(err, ErrChanged) {
				continue
			}
			if err != nil {
				return View{}, err
			}
			if last.ID != "" && f.Problem == "" {
				v.Folders = append(v.Folders, Folder{Selection: f.Selection, Earlier: true, visit: last.ID})
			}
		}
	}
	var chosen Selection
	var visits []participant
	for i, saved := range v.Folders {
		if !saved.Earlier && (saved.Contents || isScan(v.Review)) {
			v.References.Approved = v.References.Approved || saved.Contents
			p := saved.Progress
			if p == nil || p.Remaining+p.Incomplete+p.Unavailable > 0 || p.Warning != "" || (isScan(v.Review) && p.Unsupported > 0) {
				v.References.Incomplete = true
			}
		}
		if saved.Key == chosenKey {
			v.References.Chosen = true
			chosen = saved.Selection
			// Only the scan and private Explorer project chosen evidence. Never
			// dispatch a managed finding, decision or sharing offer for it.
			f := Folder{Selection: Selection{Key: chosenKey, Contents: saved.Contents}, Progress: saved.Progress}
			root, ok := s.current(ctx, owner, saved.Selection)
			if !ok || saved.Proof != v.Review || saved.Problem != "" {
				f.Problem = accessLost
			} else {
				if scanReport {
					f.Location = root.Label
				}
				if saved.Contents && saved.Progress != nil {
					visits = append(visits, participant{folder: saved, latest: v.Review})
				}
			}
			v.Folders[i] = f
			continue
		}
		f := s.offer(ctx, owner, saved.Key)
		last, err := s.latest(ctx, owner, live, &f)
		if err != nil && !errors.Is(err, ErrChanged) {
			return View{}, err
		}
		// An exact scan report carries the original depth and anonymous counts
		// even when access is gone, but no current file pages or decisions.
		if scanReport {
			v.Folders[i] = Folder{Selection: Selection{Key: saved.Key, Contents: saved.Contents}, Progress: saved.Progress}
		}
		if err != nil || last.ID == "" || f.Proof != saved.Proof || saved.Problem != "" {
			v.Folders[i].Problem = revoked
			v.Folders[i].Proof = ""
			continue
		}
		if f.Contents != saved.Contents {
			v.Folders[i].Problem = "Review depth changed. Details hidden."
			v.Folders[i].Proof = ""
			continue
		}
		if !saved.Earlier && saved.Contents && saved.Progress != nil && f.Problem == "" {
			visits = append(visits, participant{folder: f, latest: last.ID})
		}
		if req.References != nil || scanReport {
			continue // private projections never need ordinary file pages or follow-ups
		}
		f.Progress, f.Earlier, f.visit = saved.Progress, saved.Earlier, v.Review
		if saved.Earlier {
			f.visit = saved.visit
		}
		if live.ID != v.Review {
			last.AI, f.Share = nil, ""
		}
		if f.Progress != nil {
			if err := s.project(ctx, owner, last, &f, req.Offsets[f.Key]); err != nil {
				return View{}, err
			}
		}
		if req.Review == "" && f.Progress == nil && last.ID != v.Review {
			f.visit = last.ID
		}
		if f.Problem == "" && (f.Progress != nil || f.visit != v.Review) {
			if err := s.collectDecisions(ctx, owner, last.ID, &f); err != nil {
				return View{}, err
			}
		}
		if f.Problem != "" {
			f = Folder{Selection: Selection{Key: saved.Key}, Problem: revoked}
		}
		for _, d := range f.Decisions {
			if d.State == "pending" {
				v.Pending++
			}
		}
		v.Folders[i] = f
	}
	for _, f := range v.Folders {
		if !f.Earlier && f.Problem != "" {
			v.References.Incomplete = true
		}
	}
	// Generic reference groups are not matches for a saved question.
	if !scanReport || (savedScan == "" && s.chosenComparison(owner, v.Review) == nil) {
		if err := s.privateReferences(ctx, owner, v, visits, req.References); err != nil {
			return View{}, err
		}
	}
	if scanReport {
		v.Scan, v.State, v.Reason, v.KeepRunning = true, v.History[selected].Outcome, "", false
		if slices.ContainsFunc(v.Folders, func(f Folder) bool { return f.Key == chosenKey && f.Problem != "" }) {
			return v, nil // no saved criteria, matches or file names after loss
		}
		v.Matches, err = s.scanMatches(ctx, owner, req)
		// Metadata deletions need not advance the sharing epoch. Recheck the
		// entire visit after projecting matches, including an empty page.
		if chosen.Key != "" {
			if _, ok := s.current(ctx, owner, chosen); !ok {
				v.Matches = nil
				v.Folders[0].Location, v.Folders[0].Problem = "", accessLost
				v.References = &ReferenceIndex{Chosen: true, Approved: chosen.Contents, Incomplete: true}
				return v, nil
			}
		}
		if err != nil {
			return View{}, err
		}
		if v.Matches != nil && v.Matches.Comparison != nil {
			c := v.Matches.Comparison
			c.Incomplete = c.Incomplete || v.Matches.Limited || v.References.Incomplete
			v.References.Incomplete = c.Incomplete
		}
		if v.Matches != nil && (v.Matches.Limited || slices.ContainsFunc(v.Folders, func(f Folder) bool { return !f.Contents })) {
			v.References.Incomplete = true
		}
		return v, nil
	}
	if req.References != nil {
		v.History, v.Folders = nil, nil
		return v, nil // no assistant lookup or cross-workspace comparison
	}
	v.Discovery, err = s.discovery(ctx, owner, live, v.Review)
	if err != nil {
		return View{}, err
	}
	for _, card := range v.Discovery.Connections {
		if !card.Confirmed {
			v.Pending++
		}
	}
	// Ideas are private to the current owner's live Away report. Never
	// attach them to history selections, connection or reference responses.
	if req.Review == "" && live.ID == v.Review && !v.Scan && len(live.WorkspaceIdeas) > 0 {
		v.Suggesting = true
		if live.State == "complete" {
			v.WorkspaceIdeas, err = s.workspaceIdeas(ctx, owner, live, v.Folders)
		}
		if err != nil {
			return View{}, err
		}
	}
	if !v.Scan || req.Review != "" {
		if err := s.categoryReport(ctx, owner, &v, live, categories, v.History[selected].Outcome); err != nil {
			return View{}, err
		}
	}
	return v, nil
}
