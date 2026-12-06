package server

import (
	"context"
	"strings"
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
}

// forget drops the kept count, so the next read counts again.
func (f *finishedTickets) forget() {
	f.mu.Lock()
	f.counted = false
	f.mu.Unlock()
}

// reachMilestone completes a milestone the server observed, once the startup
// passes have run (b.milestonesArmed). Before that, what is already there is
// left to those passes, which mark it without paying, so a ticket finishing or
// a list read during startup never pays for history (D14). Completing one
// already reached does nothing.
func (b *ServerBuilder) reachMilestone(questID string) {
	engine := b.progressionEngine
	if engine == nil || !b.milestonesArmed.Load() || engine.HasCompleted(questID) {
		return
	}
	if engine.Complete(questID) {
		logger.Info("Milestone reached", logger.Fields{"quest": questID})
	}
}

// milestoneOpen reports whether a milestone is still to reach, so an observer
// skips its reads once it is.
func (b *ServerBuilder) milestoneOpen(questID string) bool {
	return b.progressionEngine != nil && !b.progressionEngine.HasCompleted(questID)
}

// teamWorkspaces counts the active workspaces, not groups, holding two or more
// agents: Add a second agent (quests-milestones). The folder store's cached
// copies carry each workspace's agents, so nothing is read from disk.
func teamWorkspaces(src starterWorkspaceSource) int {
	if src == nil {
		return 0
	}
	teams := 0
	for _, ws := range src.CachedWorkspaces() {
		if ws != nil && ws.Kind != "group" && ws.GetStatus() == workspace.StatusActive && len(ws.AgentInstances) >= 2 {
			teams++
		}
	}
	return teams
}

// observeTeamWorkspace reaches Add a second agent when a workspace holds two
// agents. Adding an agent to a workspace publishes no event, so the list read,
// which already reads the cached workspaces, is where it is seen.
func (b *ServerBuilder) observeTeamWorkspace() {
	if b.milestoneOpen(progression.SecondAgentQuestID) && teamWorkspaces(b.starterWorkspaces()) > 0 {
		b.reachMilestone(progression.SecondAgentQuestID)
	}
}

// watchTicketMilestones reads a ticket when one is created or saved, while Give
// an agent a ticket or Set up a trigger or schedule is still open: a ticket
// with an agent reaches the first, one with its schedule on the second. The
// events name the ticket but not its agent or schedule, so the folder store,
// which recorded both, is read for them.
func (b *ServerBuilder) watchTicketMilestones() {
	if b.eventBus == nil {
		return
	}
	observe := func(ev workspace.Event) {
		delegate := b.milestoneOpen(progression.DelegateQuestID)
		trigger := b.milestoneOpen(progression.CreateTriggerQuestID)
		if !delegate && !trigger {
			return
		}
		task := b.eventTicket(ev)
		if task == nil {
			return
		}
		if delegate && progression.IsAgentAssignee(task.To) {
			b.reachMilestone(progression.DelegateQuestID)
		}
		if trigger && task.ScheduleEnabled && task.Schedule != nil {
			b.reachMilestone(progression.CreateTriggerQuestID)
		}
	}
	for _, eventType := range []workspace.EventType{workspace.EventTaskCreated, workspace.EventTicketCreated, workspace.EventTicketUpdated} {
		b.eventBus.SubscribeToEventType(eventType, observe)
	}
}

// eventTicket reads the ticket an event names from the folder store, or nil.
func (b *ServerBuilder) eventTicket(ev workspace.Event) *workspace.Task {
	src := b.starterWorkspaces()
	if src == nil || strings.TrimSpace(ev.WorkspaceID) == "" {
		return nil
	}
	taskID, _ := ev.Data["task_id"].(string)
	if strings.TrimSpace(taskID) == "" {
		taskID, _ = ev.Data["ticket_id"].(string)
	}
	if strings.TrimSpace(taskID) == "" {
		return nil
	}
	ws, err := src.Get(ev.WorkspaceID)
	if err != nil || ws == nil {
		return nil
	}
	task, err := ws.GetTask(strings.TrimSpace(taskID))
	if err != nil {
		return nil
	}
	return task
}

// memoryEntrySaved reaches Write to workspace memory when an entry is saved in
// a workspace's Memory station. An agent's memory write in a ticket run is
// matched by the engine from its tool result.
func (b *ServerBuilder) memoryEntrySaved(string) {
	b.reachMilestone(progression.MemoryQuestID)
}

// milestoneEvidence is what the startup passes read to mark the milestones an
// install had already reached when milestones started paying, without paying
// them (D14, FR44). It reads every workspace's tickets and memory from disk,
// once, in the one-time passes.
type milestoneEvidence struct {
	finished, agentDone, scheduled, memory int
}

func (b *ServerBuilder) scanMilestoneEvidence() milestoneEvidence {
	var evidence milestoneEvidence
	if b == nil || b.workspaceStore == nil {
		return evidence
	}
	active, err := b.workspaceStore.ListActive()
	if err != nil {
		return evidence
	}
	var memory *workspace.MemoryStore
	if b.workspaceFileStore != nil {
		memory = workspace.NewMemoryStore(b.workspaceFileStore)
	}
	for _, lean := range active {
		if lean == nil {
			continue
		}
		ws, err := b.workspaceStore.Get(lean.ID)
		if err != nil || ws == nil {
			continue
		}
		for i := range ws.Tasks {
			task := &ws.Tasks[i]
			if task.Status == workspace.TaskStatusCompleted {
				evidence.finished++
				if progression.IsAgentAssignee(task.To) {
					evidence.agentDone++
				}
			}
			// A schedule set up before, on or off now: a one-time schedule
			// turns itself off once it has run.
			if task.Schedule != nil {
				evidence.scheduled++
			}
		}
		if memory != nil {
			if doc, err := memory.Read(ws.ID); err == nil && len(doc.Entries()) > 0 {
				evidence.memory++
			}
		}
	}
	return evidence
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
	f.mu.Unlock()

	if b.milestonesArmed.Load() && known && b.progressionEngine != nil {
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
