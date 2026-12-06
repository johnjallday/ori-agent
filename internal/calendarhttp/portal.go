// The Home/Personal HQ Calendar Ops portal (FR49-51, task 7.2/7.3): a single
// bounded read, resolved for the current user via ActiveWorkspace (FR49),
// that never widens into a full agenda scan and never blocks its caller on a
// slow/broken connector -- a per-calendar failure degrades to data_gap
// rather than an error response.
package calendarhttp

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/calendar"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	agentworkspace "github.com/johnjallday/ori-agent/internal/workspace"
)

type portalSummaryResponse struct {
	// HasWorkspace: a Calendar Ops workspace answers, or one exists that was
	// never finished (FR22; then State is its setup state). WorkspaceID and
	// WorkspaceSlug name it.
	HasWorkspace  bool   `json:"has_workspace"`
	WorkspaceID   string `json:"workspace_id,omitempty"`
	WorkspaceSlug string `json:"workspace_slug,omitempty"`
	// Source is where the calendar comes from: "calendar_ops", "mac", or
	// empty when nothing is connected.
	Source string `json:"source,omitempty"`
	// State is the source's state: a calendar.SetupState for Calendar Ops, a
	// Mac state (MacStateAccessDenied, ...) for a Mac connection.
	State calendar.SetupState `json:"state,omitempty"`
	// MacOffered: nothing is connected and the calendars on this Mac can be
	// connected here, so "Connect calendar" starts the station's own flow.
	MacOffered bool `json:"mac_offered,omitempty"`
	// MacAccess is the macOS permission when MacOffered: "not_asked",
	// "denied", "restricted", "add_only", "allowed", or "unavailable".
	MacAccess string `json:"mac_access,omitempty"`
	// StationURL opens the Personal HQ's Calendar station, the one door to a
	// Mac connection (FR48); empty with no Personal HQ.
	StationURL    string          `json:"station_url,omitempty"`
	NextMeeting   *calendar.Event `json:"next_meeting,omitempty"`
	EventCount    int             `json:"event_count"`
	ConflictCount int             `json:"conflict_count"`
	DataGap       bool            `json:"data_gap,omitempty"`
}

// PortalSummary handles GET /api/calendar-ops/home-portal-summary. Unlike
// every other route in this package, it takes no workspace_id: the one
// resolver (CalendarSource) finds where the current user's calendar comes
// from, if anywhere.
func (h *Handler) PortalSummary(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	ctx := r.Context()
	userID, err := h.currentUserID(ctx)
	if err != nil {
		orihttp.InternalError(w, "failed to resolve current user: "+err.Error())
		return
	}

	src, err := h.CalendarSource(ctx, userID, SourceRead)
	if err != nil {
		orihttp.InternalError(w, "failed to read the calendar connection")
		return
	}
	resp := portalSummaryResponse{Source: string(src.Kind), MacOffered: src.MacOffered, MacAccess: src.MacAccess}
	if src.Kind == SourceMac || src.MacOffered {
		resp.StationURL = h.calendarStationURL(ctx)
	}
	switch src.Kind {
	case SourceNone:
		if src.Unfinished != nil {
			resp.HasWorkspace, resp.WorkspaceID, resp.WorkspaceSlug = true, src.Unfinished.ID, src.Unfinished.FolderSlug
			resp.State = src.UnfinishedState
			// A lookup race (the workspace deleted or reassigned between the
			// two reads) is a transient gap, not a setup state.
			resp.DataGap = resp.State == ""
		}
		_ = orihttp.RespondSuccess(w, resp)
		return
	case SourceCalendarOps:
		resp.HasWorkspace, resp.WorkspaceID, resp.WorkspaceSlug = true, src.Workspace.ID, src.Workspace.FolderSlug
		if src.gwErr != nil {
			if isSetupStateRefusal(src.gwErr) {
				resp.State = calendar.SetupState(src.gwErr.code)
			} else {
				// Ownership/not-found only happens on a lookup race; a
				// transient gap rather than an internal error code typed as
				// a SetupState.
				resp.DataGap = true
			}
			_ = orihttp.RespondSuccess(w, resp)
			return
		}
	case SourceMac:
		resp.State = calendar.SetupState(src.State)
		if !src.Ready() {
			_ = orihttp.RespondSuccess(w, resp)
			return
		}
	}
	gw := src.gw
	resp.State = calendar.SetupReady

	events, failed, attempted := h.loadTodayEvents(ctx, gw)
	resp.DataGap = failed > 0
	if attempted > 0 && failed == attempted {
		// No selected calendar could be read: that is a connector that is
		// temporarily unavailable, not a day with no meetings (FR19).
		resp.State = calendar.SetupDegraded
		_ = orihttp.RespondSuccess(w, resp)
		return
	}
	resp.EventCount = len(events)
	resp.ConflictCount = calendar.CountConflicts(events)
	resp.NextMeeting = calendar.NextMeeting(events, nowUTC())
	_ = orihttp.RespondSuccess(w, resp)
}

// loadTodayEvents fetches today's events (in the workspace's display
// timezone, else UTC) across the user's selected calendars, isolating
// per-calendar failures exactly like Events() does: one bad calendar must
// never blank the whole summary. failed and attempted let the caller show
// partial data with an honest caveat, and tell "none could be read" from an
// empty day.
func (h *Handler) loadTodayEvents(ctx context.Context, gw *gatewayContext) (events []calendar.Event, failed, attempted int) {
	settings := calendar.ReadBindingSettings(gw.Binding.Config)
	start, end := todayWindow(settings.DisplayTimeZone, nowUTC())
	return h.loadWindowEvents(ctx, gw, start, end)
}

// loadWindowEvents is the selected-calendars loop behind loadTodayEvents, and
// behind TodayAgenda, whose "today" can fall back to a timezone the binding does
// not configure. It returns the connector's events as-is (the window is passed
// to the connector, never re-applied here), plus how many calendars it tried
// and how many failed, so a caller can tell "one calendar failed" from "none
// could be read".
func (h *Handler) loadWindowEvents(ctx context.Context, gw *gatewayContext, start, end time.Time) (events []calendar.Event, failed, attempted int) {
	op, mapped := gw.Mapping.Operation(calendar.OpListEvents)
	if !mapped {
		return nil, 1, 1
	}
	settings := calendar.ReadBindingSettings(gw.Binding.Config)
	calendarIDs := settings.SelectedCalendarIDs
	if len(calendarIDs) > maxAgendaCalendars {
		calendarIDs = calendarIDs[:maxAgendaCalendars]
	}
	if len(calendarIDs) == 0 {
		// No calendars selected is a legitimate empty state, not a gap.
		return nil, 0, 0
	}

	startStr, endStr := start.Format(time.RFC3339), end.Format(time.RFC3339)

	events = make([]calendar.Event, 0, maxAgendaEvents)
	for _, calID := range calendarIDs {
		calID = strings.TrimSpace(calID)
		if calID == "" {
			continue
		}
		attempted++
		input := map[string]any{
			"calendar_id": calID,
			"start_time":  startStr,
			"end_time":    endStr,
		}
		if settings.DisplayTimeZone != "" {
			input["time_zone"] = settings.DisplayTimeZone
		}
		args, err := calendar.BuildArguments(input, op)
		if err != nil {
			failed++
			continue
		}
		raw, cached := h.cachedCall(ctx, gw, calendar.OpListEvents, args, func(ctx context.Context, call calendar.ToolCaller, op agentworkspace.OperationMapping) (any, error) {
			return listEventsRaw(ctx, call, op, args, calID)
		})
		if cached.err != nil {
			failed++
			continue
		}
		calEvents, _ := raw.([]calendar.Event)
		events = append(events, calEvents...)
	}
	return events, failed, attempted
}

// todayWindow returns [start,end) for "today" in tz (UTC if empty/invalid).
func todayWindow(tz string, now time.Time) (time.Time, time.Time) {
	loc := time.UTC
	if tz != "" {
		if l, err := time.LoadLocation(tz); err == nil {
			loc = l
		}
	}
	local := now.In(loc)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	return start, start.Add(24 * time.Hour)
}
