package awayreview

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/homecategories"
	"github.com/johnjallday/ori-agent/internal/resetstate"
)

// Unattended reviews conservatively check presence, not transport state.
// Return only the matched application name, never the list or a path.
func mediaApp(list string) string {
	// Audio tool identities belong to the host capability table. Reading
	// its inert metadata does not discover installed apps or invoke tools.
	audio, _ := folderdigest.CapabilityForShape(folderdigest.ShapeAudio)
	for _, line := range strings.Split(list, "\n") {
		name := filepath.Base(strings.TrimSpace(line))
		for _, tool := range audio.Tools {
			if strings.EqualFold(name, tool.ToolName) {
				return tool.ToolName
			}
		}
		switch strings.ToLower(name) {
		case "garageband", "audacity", "obs", "screencapture", "quicktime player", "final cut pro", "davinci resolve", "resolve", "blender", "ffmpeg", "handbrake", "handbrakecli", "compressor", "aerender", "adobe premiere pro", "adobe media encoder", "live":
			return name
		}
	}
	return ""
}

const memoryPressure = "Mac memory pressure is high."

type sample struct {
	cpu   [4]uint32 // Darwin user, system, idle, nice ticks
	block string
}

type window struct {
	last, since time.Time
	cpu         [4]uint32
	manual      bool
	cpuBusy     bool
}

func (w *window) check(now time.Time, s sample) string {
	var total, idle uint64
	for i, v := range s.cpu {
		delta := uint64(v - w.cpu[i]) // Mach counters wrap.
		total += delta
		if i == 2 {
			idle = delta
		}
	}
	first := w.last.IsZero()
	gap := now.Sub(w.last) > 5*time.Second
	w.last, w.cpu = now, s.cpu
	if w.manual {
		// Start on the first healthy sample, without interpreting ticks
		// since boot as current load. Require fresh readings after sleep.
		if first || s.block != "" {
			return s.block
		}
		if gap || total == 0 {
			return "Checking current CPU use."
		}
		// Yield at 90% utilization and resume below 80% to avoid flapping.
		if idle*10 <= total {
			w.cpuBusy = true
		} else if idle*5 > total {
			w.cpuBusy = false
		}
		if w.cpuBusy {
			return "High CPU use. Resumes below 80%."
		}
		return ""
	}
	if first || gap || total == 0 || idle*4 <= total*3 || s.block != "" {
		w.since = now
	}
	if s.block != "" {
		return s.block
	}
	if now.Sub(w.since) < 2*time.Minute {
		return "CPU must stay below 25% for 2 minutes."
	}
	return ""
}

// Host work and native probes are independent. Only the worker holds a
// finite reset permit, and only while it can read or persist a checkpoint.
type Host struct {
	Categories    func(context.Context, string) (homecategories.Boundary, string, error)
	PickFolder    func(context.Context) (string, bool, error)
	ChosenRoot    func(ctx context.Context, owner, path string) (filesearch.AwayRoot, error)
	ScanManager   func(Requester) bool
	ScanProcessor func(Requester) Processor
	Assistant     func(context.Context, string) Assistant
	Gate          *resetstate.WorkGate
	Busy          func() bool
	Analyzer      func() Processor
	Choices       func(ctx context.Context, owner, key string, scope Scope, path string) Choices
	Desktop       func(ctx context.Context, owner string, scope Scope) func(string) Choices
}

type worker struct {
	mu                       sync.Mutex
	id, claim, state, reason string
	cancel                   context.CancelFunc
	done                     chan struct{}
}

func (w *worker) status() (string, string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.state, w.reason
}
func (w *worker) set(state, reason string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.state, w.reason = state, reason
}
func (w *worker) stop() { w.cancel(); <-w.done }

func (s *Service) start(owner string, run session, confirmed time.Time) {
	ctx, cancel := context.WithCancel(context.Background())
	w := &worker{id: run.ID, claim: run.Claim, state: "waiting", reason: run.Reason, cancel: cancel, done: make(chan struct{})}
	s.worker = w
	go func() {
		defer close(w.done)
		defer cancel()
		s.watch(ctx, w, owner, run, confirmed)
	}()
}

func (s *Service) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.worker != nil {
		s.worker.stop()
	}
	s.choice = pendingFolder{}
	s.retireChosen(func(*chosenScan) bool { return true })
}

type reviewResult struct {
	categories *categoryVisit
	update     *homecategories.Document
	err        error
	ideas      map[string][]int64
}

func (s *Service) beginRead(ctx context.Context, owner string, run session) (chan reviewResult, context.CancelFunc) {
	work, cancel := context.WithCancel(ctx)
	done := make(chan reviewResult, 1)
	go func() {
		result := reviewResult{err: s.review(work, owner, run)}
		if result.err == nil && len(run.WorkspaceIdeas) > 0 {
			result.ideas, result.err = s.collectIdeaRows(work, owner, run)
		}
		if result.err == nil && run.Categories != nil {
			result.categories, result.update, result.err = s.reviewCategories(work, owner, run)
		}
		done <- result
	}()
	return done, cancel
}

// watch stays responsive to system-wide user input even while ps, the
// directory walk, a parser or the database is blocked. Only an explicit
// resume creates a new input baseline. Never schedule a wake-up.
func (s *Service) watch(ctx context.Context, w *worker, owner string, run session, started time.Time) {
	poll := time.NewTicker(150 * time.Millisecond)
	defer poll.Stop()
	checks := make(chan sample, 1)
	go func() {
		for {
			v := s.resources(ctx, run.KeepRunning)
			select {
			case checks <- v:
			case <-ctx.Done():
				return
			}
			select {
			case <-time.After(2 * time.Second):
			case <-ctx.Done():
				return
			}
		}
	}()
	cpu := window{manual: run.KeepRunning}
	var done chan reviewResult
	var cancel context.CancelFunc
	var release func()
	stop := func() error {
		if done == nil {
			return nil
		}
		cancel()
		err := (<-done).err // Join the canceled read before releasing the reset permit.
		release()
		done = nil
		return err
	}
	defer func() { _ = stop() }()
	block := "Checking this Mac."
	for {
		select {
		case <-ctx.Done():
			return
		case result := <-done:
			err := result.err
			if run.Categories != nil && err == nil {
				// A small tree can finish between input polls. Check once more
				// before committing, while the reset permit is still held.
				gate := s.host.Gate.Snapshot()
				if ctx.Err() != nil || s.idle() < time.Since(started) || !gate.Known || gate.Fenced || s.host.Busy == nil || s.host.Busy() || gate.Active > gate.ReadRequests+1 || time.Since(cpu.last) > 5*time.Second {
					w.set("paused", "Review interrupted. Resume when you’re heading out again.")
					cancel()
					done = nil
					release()
					return
				}
				run.Categories, run.update = result.categories, result.update
			}
			cancel()
			done = nil
			if errors.Is(err, errPriority) {
				w.set("paused", "Couldn’t start a low-priority review. Try resuming.")
			} else if err != nil {
				w.set("paused", "Review interrupted. Check access and resume.")
			} else {
				run.IdeaRows = result.ideas
				run.State, run.Reason = "complete", "Review complete. No files changed."
				if s.transition(ctx, owner, &run) != nil {
					w.set("paused", "Couldn’t save progress. Resume to check again.")
				} else {
					w.set(run.State, run.Reason)
				}
			}
			release()
			return
		case v := <-checks:
			block = cpu.check(time.Now(), v)
		case <-poll.C:
		}
		if (run.Saved != nil || run.Categories != nil) && run.checkSession(ctx, s.db, owner) != nil {
			// A resume in another process has taken over. Join and cancel
			// even an in-flight read rather than waiting for its checkpoint.
			w.set("paused", "Review changed. Check the current review.")
			return
		}
		now := time.Now()
		idle := s.idle()
		if idle < 0 {
			w.set("paused", "Mac activity check unavailable. Resume when available.")
			return
		}
		// A manual review tolerates input, not missing checks, contention
		// or resource pressure. Ordinary Heading out still pauses on return.
		if !run.KeepRunning && idle < now.Sub(started) {
			w.set("paused", "Welcome back. Resume when you’re heading out again.")
			return
		}
		gate := s.host.Gate.Snapshot()
		reason := block
		switch {
		case !gate.Known || gate.Fenced || s.host.Busy == nil:
			reason = "Ori activity check unavailable."
		case s.host.Busy() || (done == nil && gate.Active > gate.ReadRequests) || (done != nil && gate.Active > gate.ReadRequests+1):
			reason = "Other Ori work is running."
		case !cpu.last.IsZero() && now.Sub(cpu.last) > 5*time.Second:
			reason = "Refreshing Mac checks."
		}
		if reason != "" {
			w.set("waiting", reason)
			if err := stop(); err != nil && !errors.Is(err, context.Canceled) {
				w.set("paused", "Review interrupted. Check access and resume.")
				return
			}
			continue
		}
		if done == nil && s.review != nil {
			var err error
			release, err = s.host.Gate.Enter()
			if err != nil {
				w.set("paused", "Ori activity check unavailable.")
				return
			}
			if run.AI != nil {
				w.set("running", "Reviewing files with your AI choices.")
			} else {
				w.set("running", "Reviewing files locally.")
			}
			done, cancel = s.beginRead(ctx, owner, run)
		}
	}
}
