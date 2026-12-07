// The connection to the calendars on this Mac, made from the HQ Calendar
// station with no workspace and no agent (FR20, FR23-FR30): the calendars the
// card lists, and saving, changing and removing which of them Ori reads.
//
// Asking macOS for access is not here: it is PR 2's host action on a person's
// click (MacAccess, POST /api/calendar-ops/setup/mac-access), which needs no
// workspace. Nothing here can cause the macOS dialog.
package calendarhttp

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/calendar"
	"github.com/johnjallday/ori-agent/internal/connections"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/maccalendar"
)

// macCalendarView is one calendar on the card.
type macCalendarView struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AccountName string `json:"account_name"`
	Color       string `json:"color,omitempty"`
	Subscribed  bool   `json:"subscribed"`
	Birthdays   bool   `json:"birthdays"`
	// Ticked: the user's saved tick, or for a new connection the default
	// (everything but birthdays and subscribed calendars, FR26).
	Ticked bool `json:"ticked"`
}

type macCalendarsResponse struct {
	// Access is the macOS permission (maccalendar.Access values).
	Access    string            `json:"access"`
	Connected bool              `json:"connected"`
	Calendars []macCalendarView `json:"calendars"`
}

type macConnectionResponse struct {
	Connected   bool       `json:"connected"`
	CalendarIDs []string   `json:"calendar_ids,omitempty"`
	ConnectedAt *time.Time `json:"connected_at,omitempty"`
	UpdatedAt   *time.Time `json:"updated_at,omitempty"`
}

type macConnectionSaveRequest struct {
	CalendarIDs []string `json:"calendar_ids"`
}

func macConnectionView(conn connections.MacCalendarConnection) macConnectionResponse {
	connectedAt, updatedAt := conn.ConnectedAt, conn.UpdatedAt
	return macConnectionResponse{Connected: true, CalendarIDs: conn.CalendarIDs, ConnectedAt: &connectedAt, UpdatedAt: &updatedAt}
}

var errMacNotOffered = &gatewayError{status: http.StatusConflict, code: string(calendar.SetupConnectorMissing), message: "Calendars on this Mac are not available here"}

// macAccessRefusal is a Mac state other than "allowed", said as a refusal.
func macAccessRefusal(access maccalendar.Access) *gatewayError {
	state := MacStateAccessNotAsked
	switch access {
	case maccalendar.AccessDenied:
		state = MacStateAccessDenied
	case maccalendar.AccessRestricted:
		state = MacStateAccessRestricted
	case maccalendar.AccessAddOnly:
		state = MacStateAccessAddOnly
	case maccalendar.AccessUnsupported:
		return errMacNotOffered
	}
	return &gatewayError{status: http.StatusConflict, code: state, message: "Ori does not have access to the calendars on this Mac"}
}

// macReadyStatus checks that the calendars on this Mac can be read now: the
// helper is here and answers, and access is allowed.
func (h *Handler) macReadyStatus(ctx context.Context) (maccalendar.Status, *gatewayError) {
	if h.mac == nil || h.macConnections == nil || !h.macOffered(ctx) {
		return maccalendar.Status{}, errMacNotOffered
	}
	statusCtx, cancel := context.WithTimeout(ctx, macStatusBudget)
	defer cancel()
	status, err := h.mac.Status(statusCtx)
	if err != nil {
		return maccalendar.Status{}, gwSetupState(calendar.SetupDegraded, "Calendars on this Mac are temporarily unavailable")
	}
	return status, nil
}

// MacCalendars handles GET /api/calendar-ops/mac-calendars: the calendars on
// this Mac for the station's card, each with its tick. It reports the macOS
// permission and lists nothing until access is allowed; it never asks.
func (h *Handler) MacCalendars(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	ctx := r.Context()
	status, gerr := h.macReadyStatus(ctx)
	if gerr != nil {
		writeGatewayError(w, gerr)
		return
	}
	userID, err := h.currentUserID(ctx)
	if err != nil {
		orihttp.InternalError(w, "failed to resolve current user")
		return
	}
	conn, connected, err := h.macConnections.Get(userID)
	if err != nil {
		orihttp.InternalError(w, "failed to read the calendar connection")
		return
	}
	resp := macCalendarsResponse{Access: string(status.Access), Connected: connected, Calendars: []macCalendarView{}}
	if status.Access != maccalendar.AccessAllowed {
		_ = orihttp.RespondSuccess(w, resp)
		return
	}

	cals, err := h.listMacCalendars(ctx, h.macGateway(userID, nil))
	if err != nil {
		writeGatewayError(w, gwSetupState(calendar.SetupDegraded, "Calendars on this Mac are temporarily unavailable"))
		return
	}
	saved := map[string]bool{}
	for _, id := range conn.CalendarIDs {
		saved[id] = true
	}
	anySaved := false
	for _, c := range cals {
		if saved[c.ID] {
			anySaved = true
			break
		}
	}
	for _, c := range cals {
		ticked := !c.Birthdays && !c.Subscribed
		if anySaved {
			// The user's own ticks; calendars added since start unticked.
			ticked = saved[c.ID]
		}
		resp.Calendars = append(resp.Calendars, macCalendarView{
			ID: c.ID, Name: c.Name, AccountName: c.AccountName, Color: c.Color,
			Subscribed: c.Subscribed, Birthdays: c.Birthdays, Ticked: ticked,
		})
	}
	_ = orihttp.RespondSuccess(w, resp)
}

// GetMacConnection handles GET /api/calendar-ops/mac-connection: the current
// user's saved connection, or connected:false.
func (h *Handler) GetMacConnection(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	userID, err := h.currentUserID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "failed to resolve current user")
		return
	}
	if h.macConnections == nil {
		_ = orihttp.RespondSuccess(w, macConnectionResponse{})
		return
	}
	conn, connected, err := h.macConnections.Get(userID)
	if err != nil {
		orihttp.InternalError(w, "failed to read the calendar connection")
		return
	}
	if !connected {
		_ = orihttp.RespondSuccess(w, macConnectionResponse{})
		return
	}
	_ = orihttp.RespondSuccess(w, macConnectionView(conn))
}

// SaveMacConnection handles PUT /api/calendar-ops/mac-connection: Use these.
// It saves which calendars Ori reads, the first time or as a change of ticks.
// Access must already be allowed, at least one calendar ticked, and every
// ticked calendar one this Mac has. It creates no workspace and no agent, and
// no model sees anything (D2, D6).
func (h *Handler) SaveMacConnection(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPut) {
		return
	}
	var req macConnectionSaveRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	ids := make([]string, 0, len(req.CalendarIDs))
	seen := map[string]bool{}
	for _, id := range req.CalendarIDs {
		id = strings.TrimSpace(id)
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		orihttp.BadRequest(w, "Tick at least one calendar.")
		return
	}

	ctx := r.Context()
	status, gerr := h.macReadyStatus(ctx)
	if gerr != nil {
		writeGatewayError(w, gerr)
		return
	}
	if status.Access != maccalendar.AccessAllowed {
		writeGatewayError(w, macAccessRefusal(status.Access))
		return
	}
	userID, err := h.currentUserID(ctx)
	if err != nil {
		orihttp.InternalError(w, "failed to resolve current user")
		return
	}
	cals, err := h.listMacCalendars(ctx, h.macGateway(userID, nil))
	if err != nil {
		writeGatewayError(w, gwSetupState(calendar.SetupDegraded, "Calendars on this Mac are temporarily unavailable"))
		return
	}
	present := map[string]bool{}
	for _, c := range cals {
		present[c.ID] = true
	}
	for _, id := range ids {
		if !present[id] {
			orihttp.BadRequest(w, "One of the ticked calendars is not on this Mac any more.")
			return
		}
	}

	conn, err := h.macConnections.Save(userID, ids, time.Now())
	if err != nil {
		orihttp.InternalError(w, "failed to save the calendar connection")
		return
	}
	h.cache.invalidateBinding(macBindingID)
	h.rememberMacState(userID, string(calendar.SetupReady))
	if h.onMacConnected != nil {
		h.onMacConnected(userID)
	}
	_ = orihttp.RespondSuccess(w, macConnectionView(conn))
}

// DeleteMacConnection handles DELETE /api/calendar-ops/mac-connection:
// Disconnect. It removes Ori's connection only: macOS still lists Ori under
// Calendars in Privacy & Security, and only the person can switch that off.
func (h *Handler) DeleteMacConnection(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodDelete) {
		return
	}
	userID, err := h.currentUserID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "failed to resolve current user")
		return
	}
	if h.macConnections == nil {
		writeGatewayError(w, errMacNotOffered)
		return
	}
	if err := h.macConnections.Delete(userID); err != nil {
		orihttp.InternalError(w, "failed to remove the calendar connection")
		return
	}
	h.cache.invalidateBinding(macBindingID)
	h.forgetMacState(userID)
	// Nothing reads through the station's helper now; a later read starts it.
	_ = h.StopMacConnection()
	_ = orihttp.RespondSuccess(w, macConnectionResponse{})
}
