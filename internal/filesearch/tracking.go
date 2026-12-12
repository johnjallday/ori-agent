package filesearch

import (
	"context"
	"time"
)

// OS events are hints, not a change journal. loss requests one bounded
// reconciliation; a nil stream uses periodic reconciliation instead.
type changeStream interface {
	changes() (relative []string, loss bool)
	close()
}

type tracker struct {
	cancel  context.CancelFunc
	state   string
	checked int
}

func (s *Service) resumeUpdates(ctx context.Context) error {
	if !s.Capabilities().ChangeTracking {
		return nil
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id,root,witness,generation FROM filename_sources WHERE background=1 LIMIT ?`, maxSources+1)
	if err != nil {
		return ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	var enabled []Source
	for rows.Next() {
		var v Source
		if rows.Scan(&v.ID, &v.root, &v.witness, &v.Generation) != nil {
			return ErrUnavailable
		}
		enabled = append(enabled, v)
	}
	if rows.Err() != nil || len(enabled) > maxSources {
		return ErrUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, v := range enabled {
		s.trackLocked(v)
	}
	return nil
}

func (s *Service) SetUpdates(ctx context.Context, owner, id string, gen int, enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.Capabilities().ChangeTracking {
		return ErrUnavailable
	}
	ss, err := s.sourcesLocked(ctx, owner, false)
	if err != nil {
		return err
	}
	for _, v := range ss {
		if v.ID != id || v.Generation != gen {
			continue
		}
		if enabled && !s.current(v) {
			return ErrUnavailable
		}
		release, err := s.Gate.Enter()
		if err != nil {
			return ErrUnavailable
		}
		defer release()
		res, err := s.DB.ExecContext(ctx, `UPDATE filename_sources SET background=? WHERE owner=? AND id=? AND generation=?`, enabled, owner, id, gen)
		if err != nil {
			return ErrUnavailable
		}
		if n, e := res.RowsAffected(); e != nil || n != 1 {
			return ErrMissing
		}
		if enabled {
			s.trackLocked(v)
		} else {
			s.stopTrackingLocked(id)
		}
		return nil
	}
	return ErrMissing
}

func (s *Service) stopTrackingLocked(id string) {
	if t := s.trackers[id]; t != nil {
		t.cancel()
		delete(s.trackers, id)
	}
}

func (s *Service) trackLocked(v Source) {
	if s.trackers[v.ID] != nil {
		return
	}
	life, release, err := s.Gate.EnterStream(s.life)
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(life)
	t := &tracker{cancel: cancel, state: "waiting"}
	s.trackers[v.ID] = t
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer release()
		defer cancel()
		s.monitor(ctx, v, t)
	}()
}

func (s *Service) monitor(ctx context.Context, v Source, t *tracker) {
	var stream changeStream
	stop := func() {
		if stream != nil {
			stream.close()
			stream = nil
		}
	}
	defer stop()
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	var nextCheck time.Time
	catchUp := true
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.mu.Lock()
		busy := s.jobs[v.ID] != nil
		s.mu.Unlock()
		if busy || ctx.Err() != nil {
			continue
		}
		if !s.current(v) {
			stop()
			nextCheck = time.Time{}
			catchUp = true
			s.mu.Lock()
			t.state = "waiting"
			s.mu.Unlock()
			continue
		}
		var paths []string
		recheck := catchUp && time.Now().After(nextCheck)
		if stream == nil && recheck {
			stream = watchRoot(v.root)
		}
		if stream != nil {
			var loss bool
			paths, loss = stream.changes()
			recheck = recheck || loss
		}
		if !recheck && (catchUp || len(paths) == 0) {
			continue
		}
		release, err := s.Gate.Enter()
		if err != nil {
			return
		}
		err = s.recheck(ctx, v, t, paths, recheck)
		release()
		catchUp = err != nil || stream == nil
		s.mu.Lock()
		switch {
		case err != nil:
			t.state = "retrying"
			nextCheck = time.Now().Add(5 * time.Minute)
			if !recheck {
				nextCheck = time.Now()
			}
		case stream == nil:
			t.state = "periodic"
			nextCheck = time.Now().Add(5 * time.Minute)
		default:
			t.state = "watching"
		}
		s.mu.Unlock()
	}
}

// Subscribe before catching up. Only complete, bounded snapshots can prove
// absence. A failed read or disconnect leaves all last known rows intact.
func (s *Service) recheck(parent context.Context, v Source, t *tracker, paths []string, full bool) error {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	select {
	case s.serial <- struct{}{}:
		defer func() { <-s.serial }()
	case <-ctx.Done():
		return ErrUnavailable
	}
	s.mu.Lock()
	t.state, t.checked = "checking", 0
	s.mu.Unlock()
	observed := map[string]entry{}
	if full {
		err := walk(ctx, v, func(batch []entry) error {
			if ctx.Err() != nil || !s.current(v) {
				return ErrUnavailable
			}
			for _, r := range batch {
				observed[r.relative] = r
			}
			s.mu.Lock()
			t.checked = len(observed)
			s.mu.Unlock()
			return nil
		})
		if err != nil {
			return err
		}
	} else {
		for _, rel := range paths {
			if ctx.Err() != nil {
				return ErrUnavailable
			}
			if !allowedRelative(rel) {
				continue
			}
			r, ok := inspect(v, rel)
			if !ok && !confirmedMissing(v, rel) {
				return ErrMissing
			}
			observed[rel] = r
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil || s.trackers[v.ID] != t || !s.current(v) {
		return ErrMissing
	}
	return s.applyChangesLocked(ctx, v, observed, full)
}
