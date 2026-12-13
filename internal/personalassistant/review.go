package personalassistant

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Review is an observational projection, not an action token. Only a fresh
// read in the workspace that owns a decision can authorize an action.
type Review struct {
	HQ       string     `json:"hq"`
	Slug     string     `json:"slug"`
	Rows     []Decision `json:"rows"`
	Partial  bool       `json:"partial"`
	Sleeping []string   `json:"sleeping,omitempty"`
	Timezone string     `json:"timezone,omitempty"`
}

type Decision struct {
	Key       string    `json:"key"`
	Revision  string    `json:"revision"`
	Kind      string    `json:"kind"`
	ID        string    `json:"id"`
	Workspace string    `json:"workspace"`
	Slug      string    `json:"slug"`
	Owner     string    `json:"owner"`
	Title     string    `json:"title"`
	Reason    string    `json:"reason"`
	Priority  int       `json:"priority"`
	Waiting   bool      `json:"waiting,omitempty"`
	Question  string    `json:"question_revision,omitempty"`
	ReadOnly  bool      `json:"read_only,omitempty"`
	Snoozable bool      `json:"snoozable,omitempty"`
	Updated   time.Time `json:"-"`
	State     string    `json:"-"`
	day       string
}

const (
	overdue = iota
	dueToday
	dueTomorrow
	waiting
	failed
	RoutineReview
)

// FolderReviews returns only saved review descriptors. A cleanup request
// may additionally resolve Desktop links; only the local workbench reads them.
type FolderReviews func(context.Context, string, *workspace.Workspace, bool) ([]Decision, bool)

func (s *TodayService) SetReviewSources(hq PersonalHQReader, config BriefConfigReader, folders FolderReviews) {
	s.reviewHQ, s.reviewConfig, s.reviewFolders = hq, config, folders
}

var ErrReviewUnavailable = errors.New("personal review unavailable")

func decisionKey(owner, kind, id string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+kind+"\x00"+id)))[:32]
}

// Compare civil dates in HQ time, including on either side of a DST change.
func (d *Decision) deadline(due *time.Time, now time.Time) {
	if due == nil || due.IsZero() {
		return
	}
	day := due.In(now.Location()).Format(time.DateOnly)
	if day > now.AddDate(0, 0, 1).Format(time.DateOnly) || (d.day != "" && d.day <= day) {
		return
	}
	d.day = day
	switch today := now.Format(time.DateOnly); {
	case day < today:
		d.Priority, d.Reason = overdue, "Overdue"
	case day == today:
		d.Priority, d.Reason = dueToday, "Due today"
	default:
		d.Priority, d.Reason = dueTomorrow, "Due tomorrow"
	}
}

func (d *Decision) bind(ws dailybrief.ScopedWorkspace) bool {
	if !todaySafeSlug.MatchString(ws.Slug) || d.ID == "" || strings.TrimSpace(d.Title) == "" {
		return false
	}
	d.Workspace, d.Slug, d.Owner = ws.ID, ws.Slug, truncateRunes(ws.Name, 100)
	d.Title = truncateRunes(strings.Join(strings.Fields(d.Title), " "), 160)
	if d.Key == "" {
		d.Key = decisionKey(ws.ID, d.Kind, d.ID)
	}
	return true
}

func (r *Review) add(ws dailybrief.ScopedWorkspace, d Decision) {
	if !d.bind(ws) {
		r.Partial = true
		return
	}
	r.Rows = append(r.Rows, d)
}

// Read the same operational scope as Watchtower *before* its per-workspace
// cap. Follow-ups keep Today's narrower, provenance-checked owner scope.
func (s *TodayService) Review(ctx context.Context, user, hq string, cleanup bool) (*Review, error) {
	if s == nil || s.reviewHQ == nil || user == "" || hq == "" {
		return nil, ErrReviewUnavailable
	}
	status, err := s.reviewHQ.Status(ctx, user)
	if err != nil || status == nil || !status.Valid || status.WorkspaceID != hq {
		return nil, ErrReviewUnavailable
	}
	r := &Review{HQ: hq, Rows: []Decision{}}
	scope := dailybrief.ResolveWorkspaceScope(s.workspaces, dailybrief.Config{Scope: dailybrief.ScopeAll, IncludeFutureWorkspaces: true}, user)
	r.Partial = !scope.Complete
	permitted := make(map[string]dailybrief.ScopedWorkspace)
	for _, ws := range scope.Workspaces {
		if ws.Workspace.OwnerUserID == "" && user != "local" {
			continue
		}
		permitted[ws.ID] = ws
	}
	r.Slug = permitted[hq].Slug
	if r.Slug == "" {
		return nil, ErrReviewUnavailable
	}
	cfg := dailybrief.Config{WorkspaceID: hq, Scope: dailybrief.ScopeSelected}
	if s.reviewConfig != nil {
		if saved, err := s.reviewConfig.GetConfig(ctx, hq); err == nil && saved != nil && saved.WorkspaceID == hq {
			cfg = *saved
		} else if !errors.Is(err, dailybrief.ErrConfigNotFound) {
			r.Partial = true
		}
	}
	loc, err := dailybrief.ResolveTimezone(cfg.Timezone)
	if err != nil {
		loc, r.Partial = time.UTC, true
	}
	if err == nil && cfg.Timezone != "Local" {
		r.Timezone = cfg.Timezone
	}
	now := s.now().In(loc)
	links := s.reviewFollowUps(ctx, user, cfg, permitted, r, now)
	for _, ws := range scope.Workspaces {
		if _, ok := permitted[ws.ID]; !ok {
			continue
		}
		for _, t := range ws.Workspace.Tasks {
			if t.WorkspaceID != "" && t.WorkspaceID != ws.ID || t.CanonicalState().Terminal() {
				continue
			}
			d, ok := ticketDecision(t, now)
			if !ok {
				continue
			}
			index, linked := links[decisionKey(ws.ID, "ticket", t.ID)]
			if !linked && t.SourceType == workspace.TicketSourceFollowUp && t.SourceID != "" {
				index, linked = links[decisionKey(hq, "follow_up", t.SourceID)]
				// Never advertise an unverified reminder when its source is down.
				if !linked && r.Partial {
					continue
				}
			}
			if !linked {
				r.add(ws, d)
				continue
			}
			if index < 0 { // sleeping under both identities
				continue
			}
			original := &r.Rows[index]
			// An answerable question wins over a passive follow-up, but a
			// confirmed deadline retains its own review and reminder controls.
			if d.Priority < original.Priority && original.Priority >= waiting {
				d.Key = original.Key
				if d.bind(ws) {
					*original = d
				} else {
					r.Partial = true
				}
			} else if d.day != "" {
				original.deadline(t.DueDate, now)
			}
		}
		for _, schedule := range ws.Workspace.ScheduledTasks {
			if schedule.Enabled && (schedule.FailureCount > 0 || schedule.LastError != "") && (schedule.WorkspaceID == "" || schedule.WorkspaceID == ws.ID) {
				r.add(ws, Decision{Kind: "schedule", ID: schedule.ID, Title: schedule.Name, Reason: "Schedule failed", Priority: failed, Updated: schedule.UpdatedAt})
			}
		}
		if s.reviewFolders != nil {
			rows, partial := s.reviewFolders(ctx, user, ws.Workspace, cleanup)
			r.Partial = r.Partial || partial
			for _, row := range rows {
				row.Priority = RoutineReview
				r.add(ws, row)
			}
		}
	}
	readOnly := map[string]bool{}
	for i := range r.Rows {
		d := &r.Rows[i]
		if _, checked := readOnly[d.Workspace]; !checked {
			readOnly[d.Workspace] = workspace.RequireWorkspaceExecution(ctx, s.workspaces, d.Workspace, false) != nil
		}
		d.ReadOnly = readOnly[d.Workspace]
		d.Snoozable = d.Snoozable && !d.ReadOnly && r.Timezone != ""
		// Hash the final, linked decision. A changed question, date, owner or
		// source revision invalidates an open review, not just the title.
		data, err := json.Marshal([]any{d, d.State, d.Updated, d.day})
		if err != nil {
			return nil, ErrReviewUnavailable
		}
		d.Revision = decisionKey(d.Key, d.Kind, string(data))
	}
	sort.Slice(r.Rows, func(i, j int) bool {
		a, b := r.Rows[i], r.Rows[j]
		if a.Priority != b.Priority {
			return a.Priority < b.Priority
		}
		if a.day != b.day {
			return a.day < b.day
		}
		if !a.Updated.Equal(b.Updated) {
			return a.Updated.Before(b.Updated)
		}
		return a.Key < b.Key
	})
	return r, ctx.Err()
}

// ConfirmReminder re-resolves the displayed decision. Its revision is a
// precondition, never authority to update a client-selected follow-up ID.
func (s *TodayService) ConfirmReminder(ctx context.Context, user, hq, key, revision string, until time.Time) error {
	writer, ok := s.followUps.(interface {
		SnoozeInHQ(context.Context, string, string, string, time.Time, time.Time) error
	})
	if !ok {
		return ErrReviewUnavailable
	}
	current, err := s.Review(ctx, user, hq, false)
	if err != nil {
		return err
	}
	for _, d := range current.Rows {
		if d.Key == key && d.Revision == revision && d.Snoozable && d.Workspace == hq && d.Kind == "follow_up" {
			return writer.SnoozeInHQ(ctx, user, hq, d.ID, d.Updated, until)
		}
	}
	return ErrReviewUnavailable
}

func ticketDecision(t workspace.Task, now time.Time) (Decision, bool) {
	d := Decision{Kind: "ticket", ID: t.ID, Title: t.Description, Priority: RoutineReview, Updated: taskSourceTime(t), Revision: t.CurrentRunID, State: string(t.CanonicalState())}
	switch workspace.TaskAttentionState(t) {
	case "needs_input":
		d.Priority, d.Reason, d.Waiting = waiting, "Waiting for your answer", true
		d.Question = workspace.QuestionRevision(t)
		if t.To != "" {
			d.Reason = truncateRunes(t.To, 60) + " is waiting"
		}
	case "failed", "timed_out", "blocked":
		d.Priority, d.Reason = failed, "Needs intervention"
	case "skipped", "cancelled":
		return d, false
	default:
		if t.CanonicalState() == workspace.TicketStateReview {
			// A successful run also lands in Review. Keep its result on the
			// ticket, not in the queue of decisions the user still owes.
			if t.Status == workspace.TaskStatusCompleted && t.Result != "" {
				return d, false
			}
			d.Reason = "Ready for review"
		}
	}
	d.deadline(t.DueDate, now)
	return d, d.Reason != ""
}

func (s *TodayService) reviewFollowUps(ctx context.Context, user string, cfg dailybrief.Config, permitted map[string]dailybrief.ScopedWorkspace, r *Review, now time.Time) map[string]int {
	links := make(map[string]int)
	if s.followUps == nil {
		r.Partial = true
		return links
	}
	scope := dailybrief.ResolveWorkspaceScope(s.followUpWorkspaces, cfg, user)
	owners := dailybrief.ResolveFollowUpOwnerScope(s.followUpWorkspaces, scope, r.HQ, user)
	r.Partial = r.Partial || len(owners.Gaps) > 0
	for _, owner := range owners.Owners {
		ws, ok := permitted[owner.WorkspaceID]
		if !ok || ws.Slug != owner.WorkspaceSlug {
			r.Partial = true
			continue
		}
		items, err := s.followUps.List(ctx, followup.Filter{UserID: user, WorkspaceID: ws.ID, Statuses: []followup.Status{followup.StatusActive, followup.StatusReopened, followup.StatusSnoozed}})
		if err != nil {
			r.Partial = true
			continue
		}
		for _, item := range items {
			if item == nil || item.WorkspaceID != ws.ID || item.UserID != user || item.ID == "" || !item.IsOpen() || item.Status == followup.StatusCandidate {
				continue
			}
			key := decisionKey(ws.ID, "follow_up", item.ID)
			if _, seen := links[key]; seen {
				continue
			}
			index := -1
			if item.Status == followup.StatusSnoozed {
				r.Sleeping = append(r.Sleeping, key)
			} else {
				d := Decision{Kind: "follow_up", ID: item.ID, Title: item.Title, Reason: "Follow-up", Priority: RoutineReview, State: string(item.Status), Updated: item.UpdatedAt, Snoozable: ws.ID == r.HQ && !item.UpdatedAt.IsZero()}
				d.deadline(item.DueAt, now)
				if d.day == "" && item.DueAt != nil && item.Category != followup.CategoryNeedsDecision {
					continue
				}
				index = len(r.Rows)
				r.add(ws, d)
				if len(r.Rows) == index {
					continue
				}
			}
			links[key] = index
			if ref := item.RelatedTask; ref != nil {
				links[decisionKey(ref.WorkspaceID, "ticket", ref.TaskID)] = index
			}
		}
	}
	return links
}
