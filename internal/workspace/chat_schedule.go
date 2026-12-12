package workspace

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/knownfolder"
)

// Only a scheduler firing can grant the poller one start. LastRun also exists
// after a manual run, so assignment and timestamps alone cannot convey intent.
const chatFiring = "chat_firing"

func chatFiringQueued(t *Task) bool {
	a, ok := ChatAssignmentOf(t)
	return ok && a.Schedule != nil && t.Status == TaskStatusAssigned && t.LastRun != nil &&
		t.ScheduleEnabled && t.Schedule != nil && t.CanonicalState() == TicketStateInProgress &&
		!t.AwaitingExecutionIntent && t.Context[chatFiring] == t.LastRun.UTC().Format(time.RFC3339Nano)
}

func changedChatFiring(t, snapshot *Task) bool {
	return FirstTaskRecipe(t) == ChatRecipe && (t.Schedule == nil || !t.ScheduleEnabled ||
		t.NextRun == nil || snapshot.NextRun == nil || !t.NextRun.Equal(*snapshot.NextRun) ||
		t.ChatScheduleVersion() != snapshot.ChatScheduleVersion() || t.CanonicalState().Terminal())
}

// NextChatRun uses civil days, not multiples of 24 hours. On a spring gap skip
// that day; on a fall fold pick only one instance of the requested wall time.
func NextChatRun(c ScheduleConfig, after time.Time) *time.Time {
	if c.Type != ScheduleDaily && c.Type != ScheduleWeekly || c.DayOfWeek < 0 || c.DayOfWeek > 6 || c.TimeZone == "" || c.TimeZone == "Local" || len(c.TimeZone) > 80 {
		return nil
	}
	clock, err := time.Parse("15:04", c.TimeOfDay)
	if err != nil || len(c.TimeOfDay) != 5 {
		return nil
	}
	zone, err := time.LoadLocation(c.TimeZone)
	if err != nil {
		return nil
	}
	local := after.In(zone)
	for i := 0; i <= 14; i++ {
		day := local.AddDate(0, 0, i)
		if c.Type == ScheduleWeekly && int(day.Weekday()) != c.DayOfWeek {
			continue
		}
		next := time.Date(day.Year(), day.Month(), day.Day(), clock.Hour(), clock.Minute(), 0, 0, zone)
		if next.After(after) && next.Day() == day.Day() && next.Hour() == clock.Hour() && next.Minute() == clock.Minute() {
			return &next
		}
	}
	return nil
}

const chatScheduleRevision = "chat_schedule_revision"

// Firings change the ticket, not the reviewed cadence. Only management
// actions invalidate another tab's schedule controls.
func (t *Task) ChatScheduleVersion() string {
	return assignmentDigest(t.ID, t.Schedule, t.ScheduleEnabled, t.Context[chatScheduleRevision])
}

// ChangeChatSchedule never starts work. A stale receipt cannot resurrect or
// override a later edit. Pausing/cancelling remains possible after revocation.
func ChangeChatSchedule(store Store, wsID, id, owner, message, version, action string, config *ScheduleConfig) error {
	stale := errors.New("schedule changed; check the ticket and try again")
	return store.Update(wsID, func(ws *Workspace) error {
		if !InboxReviewDestination(ws, owner) {
			return stale
		}
		return ws.MutateTask(id, func(t *Task) error {
			a, ok := ChatAssignmentOf(t)
			if !ok || a.Owner != owner || a.Message != message || t.Schedule == nil || t.ChatScheduleVersion() != version {
				return stale
			}
			// Pausing or editing between the scheduler and the executor must
			// not leave an old firing to be picked up on resume.
			queued := chatFiringQueued(t)
			switch action {
			case "pause":
				t.ScheduleEnabled = false
			case "cancel":
				t.ScheduleEnabled = false
				t.Schedule = nil
				t.ScheduleName = ""
			case "edit", "resume":
				if t.CanonicalState() == TicketStateDone || t.CanonicalState() == TicketStateCancelled || t.CanonicalState() == TicketStateBacklog {
					return stale
				}
				if action == "resume" {
					config = t.Schedule
				}
				if config == nil || NextChatRun(*config, time.Now()) == nil {
					return stale
				}
				t.Schedule = config
				if action == "resume" {
					t.ScheduleEnabled = true
				}
			default:
				return stale
			}
			if queued {
				if err := t.TransitionTicket(TicketStateReady, TicketStateChange{Actor: TicketActorUser, ActorID: owner, Reason: "Schedule changed before starting"}); err != nil {
					return err
				}
				t.AwaitingExecutionIntent = true
				delete(t.Context, chatFiring)
			}
			t.NextRun = nil
			if t.ScheduleEnabled {
				t.NextRun = NextChatRun(*t.Schedule, time.Now())
			}
			touchTicket(t)
			t.Context[chatScheduleRevision] = fmt.Sprint(t.TicketVersion)
			return nil
		})
	})
}

// Downloads authority is an existing, user-visible link to the actual known
// folder. Neither a workspace name nor a similarly named directory is a grant.
func DownloadsLink(ws *Workspace) string {
	if ws == nil || len(ws.DirectoryReferences) == 0 {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	path, err := knownfolder.Resolve(home, "downloads", nil)
	if err != nil {
		return ""
	}
	known, err := os.Stat(path) // #nosec G304 G703 -- resolved platform Downloads directory, never supplied by the request.
	if err != nil {
		return ""
	}
	for _, ref := range ws.DirectoryReferences {
		if ref.WorkspaceID != ws.ID || ref.ID == "" || ref.Purpose != "" {
			continue
		}
		info, err := os.Lstat(ref.Path) // #nosec G304 G703 -- workspace Files link; identity compared with platform Downloads.
		if err == nil && info.IsDir() && os.SameFile(info, known) {
			return ref.ID
		}
	}
	return ""
}

func (a ChatAssignment) downloadsReport(ws *Workspace, read bool) (string, string, error) {
	// Look up the saved grant first. Once revoked, not even a stat of the
	// known Downloads location belongs to this firing.
	ref, err := ws.GetDirectoryReference(a.Directory)
	if err != nil || ref == nil || ref.Purpose != "" || ref.WorkspaceID != ws.ID || a.Directory == "" || len(a.Files) != 0 || DownloadsLink(ws) != a.Directory {
		return "", "", errChatAccess
	}
	info, err := os.Lstat(ref.Path) // #nosec G304 G703 -- verified linked Downloads; listing checks the same witness again.
	if err != nil || !info.IsDir() {
		return "", "", errChatAccess
	}
	root := directoryid.Witness(info)
	scope := assignmentDigest(ref.ID, ref.CreatedAt, root)
	if root == "" || (read && scope != a.Scope) {
		return "", "", errChatAccess
	}
	if !read {
		return scope, "", nil
	}
	page, err := ListWitnessedPage(ref.Path, "", root, root)
	if err != nil {
		return "", "", errChatAccess
	}
	return scope, downloadsSummary(page, time.Now()), nil
}

func downloadsSummary(page DirectoryListing, now time.Time) string {
	files, old, large, skipped := 0, 0, 0, 0
	for _, e := range page.Entries {
		if e.Kind != "file" || e.Version.Identity == "" || e.Version.Placeholder {
			skipped++
			continue
		}
		files++
		if e.Size >= 100<<20 {
			large++
		}
		if e.ModTime.Before(now.AddDate(0, 0, -30)) {
			old++
		}
	}
	var b strings.Builder
	noun := "files"
	if files == 1 {
		noun = "file"
	}
	fmt.Fprintf(&b, "Downloads review · %d visible %s checked. %d older than 30 days; %d at least 100 MiB.\n", files, noun, old, large)
	if page.Truncated || page.Incomplete || skipped > 0 {
		fmt.Fprintf(&b, "Incomplete coverage: the listing was limited, unreadable or skipped entries (%d skipped). ", skipped)
	}
	b.WriteString("Top-level metadata only; hidden entries and folder contents excluded. Review older or large downloads first and verify backups before cleanup. Nothing was opened, moved or deleted.")
	return b.String()
}
