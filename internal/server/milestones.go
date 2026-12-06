package server

import (
	"context"
	"sync"

	"github.com/johnjallday/ori-agent/internal/economy"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// finishedTickets keeps the finished-ticket count Finish 10 tickets shows
// (quests-milestones FR41). Counting reads every active workspace's tickets
// from disk, and the Quests list is polled every 20 seconds, so the count is
// kept here and counted again only after an event that can change it: a ticket
// finished or deleted. Nothing counts once the milestone is reached.
type finishedTickets struct {
	mu      sync.Mutex
	counted bool
	count   int
	known   bool
	// armed is set once the startup passes have run. Before that, a count that
	// reaches the target is left to them, so a ticket finishing during startup
	// never pays for history (D14).
	armed bool
}

// forget drops the kept count, so the next read counts again.
func (f *finishedTickets) forget() {
	f.mu.Lock()
	f.counted = false
	f.mu.Unlock()
}

// arm lets a count that reaches the target reach the milestone.
func (f *finishedTickets) arm() {
	f.mu.Lock()
	f.armed = true
	f.mu.Unlock()
}

// countFinishedTickets counts the tickets whose status is completed in every
// active workspace: the rule the economy's one-time grant counts by. ok is
// false when the workspaces cannot be listed.
func (b *ServerBuilder) countFinishedTickets() (int, bool) {
	if b == nil || b.workspaceStore == nil {
		return 0, false
	}
	count, err := economy.NewWorkspaceTasks(b.workspaceStore).CountCompletedTasks()
	if err != nil {
		logger.Debug("Finished tickets not counted", logger.Fields{"error": err.Error()})
		return 0, false
	}
	return int(count), true
}

// finishedTicketCount returns the kept count of finished tickets, counting
// only when nothing is kept. A count that reaches the target reaches Finish 10
// tickets, once the startup passes have run: reaching it is observed wherever
// the count is, so a ticket restored with its workspace is not left showing
// "10 of 10" without its tick.
func (b *ServerBuilder) finishedTicketCount() (int, bool) {
	f := &b.finishedTickets
	f.mu.Lock()
	if f.counted {
		count, known := f.count, f.known
		f.mu.Unlock()
		return count, known
	}
	count, known := b.countFinishedTickets()
	f.count, f.known, f.counted = count, known, true
	armed := f.armed
	f.mu.Unlock()

	if armed && known && b.progressionEngine != nil {
		if b.progressionEngine.ReachMilestone(progression.FinishTenTicketsQuestID, count) {
			logger.Info("Milestone reached", logger.Fields{"quest": progression.FinishTenTicketsQuestID, "tickets": count})
		}
	}
	return count, known
}

// finishTenTicketsOpen reports whether Finish 10 tickets is still to reach.
func (b *ServerBuilder) finishTenTicketsOpen() bool {
	return b.progressionEngine == nil || !b.progressionEngine.HasCompleted(progression.FinishTenTicketsQuestID)
}

// watchFinishedTickets counts again after each ticket finished or deleted,
// while Finish 10 tickets is open. A finished ticket is counted at once, so the
// milestone is reached, and paid, when the tenth finishes rather than on the
// next read of the list.
func (b *ServerBuilder) watchFinishedTickets() {
	if b.eventBus == nil {
		return
	}
	b.eventBus.SubscribeToEventType(workspace.EventTaskCompleted, func(workspace.Event) {
		if !b.finishTenTicketsOpen() {
			return
		}
		b.finishedTickets.forget()
		b.finishedTicketCount()
	})
	b.eventBus.SubscribeToEventType(workspace.EventTaskDeleted, func(workspace.Event) {
		if b.finishTenTicketsOpen() {
			b.finishedTickets.forget()
		}
	})
}

// milestoneEarned keeps what each reached milestone paid, read once from the
// ledger: what was paid never changes, and a milestone reached before
// milestones paid is never paid later (D14). The payment itself records what
// it paid here.
type milestoneEarned struct {
	mu   sync.Mutex
	paid map[string]int64
}

// record notes what a milestone just paid.
func (m *milestoneEarned) record(questID string, amount int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.paid == nil {
		m.paid = map[string]int64{}
	}
	m.paid[questID] = amount
}

// milestoneEarnedContext returns what each reached milestone paid, for "Earned
// +N" on its row, leaving out those that paid nothing. The ledger is read once
// per milestone, under the lock, so a payment recorded meanwhile is never
// overwritten by an older read.
func (b *ServerBuilder) milestoneEarnedContext(ctx context.Context) map[string]int64 {
	engine := b.progressionEngine
	if engine == nil {
		return nil
	}
	m := &b.milestoneEarned
	m.mu.Lock()
	defer m.mu.Unlock()
	var earned map[string]int64
	for _, id := range engine.MilestoneIDs() {
		if !engine.HasCompleted(id) {
			continue
		}
		amount, kept := m.paid[id]
		if !kept {
			read := false
			amount, read = b.economyService.QuestCraftPaid(ctx, id)
			if !read {
				continue
			}
			if m.paid == nil {
				m.paid = map[string]int64{}
			}
			m.paid[id] = amount
		}
		if amount > 0 {
			if earned == nil {
				earned = map[string]int64{}
			}
			earned[id] = amount
		}
	}
	return earned
}
