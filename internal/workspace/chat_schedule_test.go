package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestChatScheduleCivilTime(t *testing.T) {
	c := ScheduleConfig{Type: ScheduleWeekly, DayOfWeek: 0, TimeOfDay: "02:30", TimeZone: "America/New_York"}
	start := time.Date(2026, 3, 7, 16, 0, 0, 0, time.UTC)
	if next := NextChatRun(c, start); next == nil || next.Format(time.RFC3339) != "2026-03-15T02:30:00-04:00" {
		t.Fatalf("spring gap: %v", next)
	}
	c.Type = ScheduleDaily
	c.TimeOfDay = "01:30"
	first := NextChatRun(c, time.Date(2026, 11, 1, 4, 0, 0, 0, time.UTC))
	if first == nil || NextChatRun(c, *first).Day() != 2 {
		t.Fatal("double firing during fall fold")
	}
	c.TimeZone = "not-a-zone"
	if NextChatRun(c, start) != nil {
		t.Fatal("accepted unknown zone")
	}
}
func TestChatDownloadsScheduledRead(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	dir := filepath.Join(home, "Downloads")
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "private.txt")
	if err := os.WriteFile(file, []byte("not report data"), 0600); err != nil {
		t.Fatal(err)
	}
	store, ws, a, _ := chatFixture(t)
	ws.DirectoryReferences[0].Path = dir
	if err := store.Save(ws); err != nil {
		t.Fatal(err)
	}
	a.Directory = DownloadsLink(ws)
	a.Downloads = true
	a.Files = nil
	a.Executor = "local-downloads-v1"
	a.Schedule = &ScheduleConfig{Type: ScheduleDaily, TimeOfDay: "12:30", TimeZone: "UTC"}
	a.FirstRun = NextChatRun(*a.Schedule, time.Now())
	if err := a.Review(ws, "report"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := NewTicketService(store).CreateChatTicket("ticket", "report", a); err != nil {
		t.Fatal(err)
	}
	read := func() *Task { fresh, _ := store.Get(ws.ID); task, _ := fresh.GetTask("ticket"); return task }
	initial := read()
	if !initial.AwaitingExecutionIntent || initial.NextRun == nil || initial.ExecutionCount != 0 {
		t.Fatal("ran immediately")
	}
	change := func(version, action string) error {
		return ChangeChatSchedule(store, ws.ID, "ticket", a.Owner, a.Message, version, action, a.Schedule)
	}
	if change(initial.ChatScheduleVersion(), "pause") != nil || read().NextRun != nil || change(initial.ChatScheduleVersion(), "resume") == nil {
		t.Fatal("pause or stale write")
	}
	if change(read().ChatScheduleVersion(), "edit") != nil || read().ScheduleEnabled || change(read().ChatScheduleVersion(), "resume") != nil {
		t.Fatal("edit/resume")
	}
	// A scheduler snapshot read just before a pause must not enqueue a run.
	pending := read()
	if err := change(pending.ChatScheduleVersion(), "pause"); err != nil {
		t.Fatal(err)
	}
	NewTaskScheduler(store, SchedulerConfig{}).executeTaskSchedule(ws, pending, *pending.NextRun)
	if got := read(); got.LastRun != nil || got.NextRun != nil || got.ExecutionCount != 0 {
		t.Fatal("stale firing escaped pause")
	}
	if err := change(read().ChatScheduleVersion(), "resume"); err != nil {
		t.Fatal(err)
	}
	// Pause after the scheduler has enqueued, before the poller starts.
	pending = read()
	NewTaskScheduler(store, SchedulerConfig{}).executeTaskSchedule(ws, pending, *pending.NextRun)
	queued := read()
	if !chatFiringQueued(queued) {
		t.Fatal("no scheduler intent")
	}
	if change(queued.ChatScheduleVersion(), "pause") != nil || change(read().ChatScheduleVersion(), "resume") != nil {
		t.Fatal("pause queued run")
	}
	if got := read(); chatFiringQueued(got) || !got.AwaitingExecutionIntent || got.CanonicalState() != TicketStateReady {
		t.Fatal("queued firing escaped pause on resume")
	}
	handler := NewLLMTaskHandler(nil, nil, store)
	result, err := handler.ExecuteTask(context.Background(), a.Agent, *read())
	if err != nil || !strings.Contains(result, "1 visible") || strings.Contains(result, "private") || strings.Contains(result, "not report data") {
		t.Fatalf("report %q %v", result, err)
	}
	if err := store.Update(ws.ID, func(fresh *Workspace) error { fresh.DirectoryReferences = nil; return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := handler.ExecuteTask(context.Background(), a.Agent, *read()); err == nil {
		t.Fatal("ran after revocation")
	}
	if change(read().ChatScheduleVersion(), "cancel") != nil || read().NextRun != nil || read().Schedule != nil {
		t.Fatal("cancel after revocation")
	}
	if !strings.Contains(downloadsSummary(DirectoryListing{Incomplete: true}, time.Now()), "Incomplete") {
		t.Fatal("partial reported as complete")
	}
}
