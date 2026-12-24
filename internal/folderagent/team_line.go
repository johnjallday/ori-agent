package folderagent

// One look at a time across every workspace, while the person's team looks
// around (Quick setup's Have everyone look around). The line itself is the
// host's: it holds the reviews and decides which place is next. This is only
// the gate every look goes through in startLook. While a line runs, a look
// started anywhere else waits behind it and is let go when the line ends. With
// no line, a look goes straight through, as it always did.

import (
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// lookGate is guarded by Service.mu.
type lookGate struct {
	// team says a line runs; turn is the place whose look it is starting now.
	team bool
	turn RecordKey
	// underway are the looks past every wait; held are the ones the line keeps
	// waiting, in the order they came.
	underway map[RecordKey]bool
	held     []RecordKey
	open     map[RecordKey]chan struct{}
	// ended wakes the line when a look ends.
	ended *sync.Cond
}

// TeamTurn starts one place's look and returns when that look has ended. When
// start refuses, nothing is waited for and its error is returned.
type TeamTurn func(key RecordKey, start func() error) error

// RunTeamLine runs a line of looks in the background and reports whether it
// could: there is one line at a time. The line begins once every look already
// under way has ended.
func (s *Service) RunTeamLine(run func(TeamTurn)) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	if s.gate.team {
		s.mu.Unlock()
		return false
	}
	s.gate.team = true
	s.wg.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.wg.Done()
		defer s.endTeamLine()
		s.mu.Lock()
		for len(s.gate.underway) > 0 {
			s.gate.ended.Wait()
		}
		s.mu.Unlock()
		run(s.teamTurn)
	}()
	return true
}

// TeamLineRunning says a line runs, also between two of its looks.
func (s *Service) TeamLineRunning() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.gate.team
}

func (s *Service) teamTurn(key RecordKey, start func() error) error {
	s.mu.Lock()
	s.gate.turn = key
	s.mu.Unlock()
	err := start()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gate.turn = RecordKey{}
	if err != nil {
		return err
	}
	// startLook lets the line's own look through before start returns, so this
	// waits for that look and never for one the line itself keeps waiting.
	for s.gate.underway[key] {
		s.gate.ended.Wait()
	}
	return nil
}

func (s *Service) endTeamLine() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gate.team = false
	held := s.gate.held
	s.gate.held = nil
	for _, key := range held {
		s.letGoLocked(key)
	}
}

// reachGateLocked is a look whose turn in its own workspace has come. s.mu is
// held.
func (s *Service) reachGateLocked(key RecordKey) {
	s.gate.open[key] = make(chan struct{})
	if s.gate.team && s.gate.turn != key {
		s.gate.held = append(s.gate.held, key)
		return
	}
	s.letGoLocked(key)
}

func (s *Service) letGoLocked(key RecordKey) {
	s.gate.underway[key] = true
	close(s.gate.open[key])
}

func (s *Service) gateOf(key RecordKey) <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.gate.open[key]
}

// leaveGateLocked is a look that ended, or stopped waiting. s.mu is held.
func (s *Service) leaveGateLocked(key RecordKey) {
	s.gate.held = slices.DeleteFunc(s.gate.held, func(k RecordKey) bool { return k == key })
	delete(s.gate.open, key)
	delete(s.gate.underway, key)
	s.gate.ended.Broadcast()
}

// WaitingLine is what a look that has not begun says in place of its progress.
const WaitingLine = "Waiting to look"

func (s *Service) sayWaiting(v *View, rec *Record) {
	if s.WaitingTurn(rec.Key()) {
		v.Waiting, v.Receipt, v.ProgressLine = true, WaitingLine, ""
	}
}

func lookFields(key RecordKey) logger.Fields {
	fields := logger.Fields{"workspace_id": key.WorkspaceID}
	if key.Link != "" {
		fields["link"] = key.Link
	}
	return fields
}

// logLookEnded closes a look's line in the log with the model its turn ran on,
// if it had one. Never a folder or a file name.
func (s *Service) logLookEnded(key RecordKey, started time.Time) {
	fields := lookFields(key)
	fields["ms"] = time.Since(started).Milliseconds()
	if rec, err := s.deps.Store.ReadAt(key); err == nil {
		fields["state"] = string(rec.State)
		if rec.Turn != nil && rec.Turn.ModelCalls > 0 {
			fields["model"] = rec.Turn.Model
		}
	}
	logger.Info("Folder look ended", fields)
}
