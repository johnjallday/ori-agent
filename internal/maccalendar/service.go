package maccalendar

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"
)

// maxEventWindow bounds one list_events read. Ori's own reads ask for a day or
// a few weeks; the bound only stops a runaway request.
const maxEventWindow = 400 * 24 * time.Hour

// occurrenceSearchSpan is how far either side of an occurrence's scheduled date
// get_event looks for it. An occurrence moved further than this from the date
// it was scheduled for is not found again by its id.
const occurrenceSearchSpan = 31 * 24 * time.Hour

// occurrenceLayout is the suffix of a repeating event's occurrence id: the
// occurrence's scheduled date, in UTC.
const occurrenceLayout = "20060102T150405Z"

// AccessError reports a read refused because calendar access is not "allowed".
// It is returned in place of a result, so a read made without access, or after
// access was switched off, can never look like an empty calendar.
type AccessError struct {
	Status Status
}

func (e *AccessError) Error() string {
	if e.Status.Reason != "" {
		return fmt.Sprintf("calendar access is not allowed (%s: %s)", e.Status.Access, e.Status.Reason)
	}
	return fmt.Sprintf("calendar access is not allowed (%s)", e.Status.Access)
}

// ErrEventNotFound reports a get_event id that names no event.
var ErrEventNotFound = errors.New("no event on this Mac has that id")

// Service turns what a Store returns into the calendars and events the helper
// hands out. It keeps nothing between calls.
type Service struct {
	store Store
	// loc is the zone all-day events are anchored in and times are written in:
	// the Mac's own zone in the helper.
	loc *time.Location
}

// NewService builds a Service over store. A nil loc means time.Local.
func NewService(store Store, loc *time.Location) *Service {
	if loc == nil {
		loc = time.Local
	}
	return &Service{store: store, loc: loc}
}

// Status reports the permission state without causing a dialog.
func (s *Service) Status() Status {
	return s.store.Access()
}

// RequestAccess asks macOS for full access, unless the store cannot read
// calendars at all or the answer is already known, and reports the state
// afterwards.
func (s *Service) RequestAccess(ctx context.Context) (Status, error) {
	before := s.store.Access()
	switch before.Access {
	case AccessUnsupported, AccessAllowed, AccessRestricted:
		return before, nil
	}
	if err := s.store.RequestFullAccess(ctx); err != nil {
		return s.store.Access(), err
	}
	return s.store.Access(), nil
}

func (s *Service) requireAccess() error {
	status := s.store.Access()
	if status.Access != AccessAllowed {
		return &AccessError{Status: status}
	}
	return nil
}

// ListCalendars lists the event calendars, ordered by account, then name.
func (s *Service) ListCalendars() ([]CalendarInfo, error) {
	if err := s.requireAccess(); err != nil {
		return nil, err
	}
	raw, err := s.store.Calendars()
	if err != nil {
		return nil, err
	}
	out := make([]CalendarInfo, 0, len(raw))
	for _, c := range raw {
		id := strings.TrimSpace(c.ID)
		if id == "" {
			continue
		}
		out = append(out, CalendarInfo{
			ID:          id,
			Name:        strings.TrimSpace(c.Title),
			AccountName: strings.TrimSpace(c.AccountName),
			Color:       normalizeColor(c.Color),
			Subscribed:  c.Subscribed,
			Birthdays:   c.Birthdays,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if c := compareFold(a.AccountName, b.AccountName); c != 0 {
			return c < 0
		}
		if c := compareFold(a.Name, b.Name); c != 0 {
			return c < 0
		}
		return a.ID < b.ID
	})
	return out, nil
}

// compareFold orders names as a person reads them, ignoring case.
func compareFold(a, b string) int {
	if c := strings.Compare(strings.ToLower(a), strings.ToLower(b)); c != 0 {
		return c
	}
	return strings.Compare(a, b)
}

// ListEvents lists the events overlapping the window, each occurrence of a
// repeating event as its own event, ordered by start.
func (s *Service) ListEvents(in ListEventsInput) ([]EventInfo, error) {
	start, end, err := parseWindow(in.Start, in.End)
	if err != nil {
		return nil, err
	}
	if err := s.requireAccess(); err != nil {
		return nil, err
	}
	var calendarIDs []string
	if id := strings.TrimSpace(in.CalendarID); id != "" {
		calendarIDs = []string{id}
	}
	raw, err := s.store.Events(start, end, calendarIDs)
	if err != nil {
		return nil, err
	}
	out := make([]EventInfo, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, r := range raw {
		evt, ok := s.toEventInfo(r)
		if !ok || seen[evt.ID] {
			continue
		}
		seen[evt.ID] = true
		out = append(out, evt)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].StartTime != out[j].StartTime {
			return startBefore(out[i].StartTime, out[j].StartTime)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

// GetEvent returns the event, or the one occurrence of a repeating event, that
// id names.
func (s *Service) GetEvent(in GetEventInput) (EventInfo, error) {
	id := strings.TrimSpace(in.ID)
	if id == "" {
		return EventInfo{}, fmt.Errorf("id is required")
	}
	if err := s.requireAccess(); err != nil {
		return EventInfo{}, err
	}
	identifier, occurrence, isOccurrence := ParseEventID(id)
	if !isOccurrence {
		raw, found, err := s.store.Event(identifier)
		if err != nil {
			return EventInfo{}, err
		}
		if !found {
			return EventInfo{}, ErrEventNotFound
		}
		evt, ok := s.toEventInfo(raw)
		// A one-off event's id is its identifier. One that has since become
		// repeating has occurrence ids now, and this id no longer names any.
		if !ok || evt.ID != id {
			return EventInfo{}, ErrEventNotFound
		}
		return evt, nil
	}

	var calendarIDs []string
	if calID := strings.TrimSpace(in.CalendarID); calID != "" {
		calendarIDs = []string{calID}
	}
	raw, err := s.store.Events(occurrence.Add(-occurrenceSearchSpan), occurrence.Add(occurrenceSearchSpan), calendarIDs)
	if err != nil {
		return EventInfo{}, err
	}
	for _, r := range raw {
		if r.Identifier != identifier {
			continue
		}
		evt, ok := s.toEventInfo(r)
		if ok && evt.ID == id {
			return evt, nil
		}
	}
	return EventInfo{}, ErrEventNotFound
}

// toEventInfo converts one framework event. ok is false for an event with no
// identifier, which cannot be fetched again and so is not handed out.
func (s *Service) toEventInfo(r RawEvent) (EventInfo, bool) {
	identifier := strings.TrimSpace(r.Identifier)
	if identifier == "" || r.Start.IsZero() {
		return EventInfo{}, false
	}
	start, end := r.Start.In(s.loc), r.End.In(s.loc)
	if r.End.IsZero() || end.Before(start) {
		end = start
	}
	if r.AllDay {
		start, end = allDayBounds(start, end, s.loc)
	}

	id := identifier
	if r.Recurring {
		scheduled := r.OccurrenceDate
		if scheduled.IsZero() {
			scheduled = r.Start
		}
		id = OccurrenceID(identifier, scheduled)
	}

	evt := EventInfo{
		ID:          id,
		CalendarID:  strings.TrimSpace(r.CalendarID),
		Title:       strings.TrimSpace(r.Title),
		Description: strings.TrimSpace(r.Notes),
		Location:    strings.TrimSpace(r.Location),
		StartTime:   start.Format(time.RFC3339),
		EndTime:     end.Format(time.RFC3339),
		TimeZone:    strings.TrimSpace(r.TimeZone),
		AllDay:      r.AllDay,
		Recurring:   r.Recurring,
		Canceled:    r.Canceled,
		SourceLink:  webLink(r.URL),
	}
	organizer := emailFromURL(r.Organizer)
	for _, a := range r.Attendees {
		email := emailFromURL(a.URL)
		name := strings.TrimSpace(a.Name)
		status := responseStatus(a.Status)
		if a.Self {
			evt.ResponseStatus = status
		}
		if email == "" && name == "" {
			continue
		}
		evt.Attendees = append(evt.Attendees, AttendeeInfo{
			Email:          email,
			DisplayName:    name,
			ResponseStatus: status,
			Organizer:      organizer != "" && strings.EqualFold(email, organizer),
		})
	}
	return evt, true
}

// OccurrenceID names one occurrence of a repeating event: the event's
// identifier, which every occurrence shares, and the date this occurrence was
// scheduled for, which stays put when the occurrence is moved.
func OccurrenceID(identifier string, scheduled time.Time) string {
	return identifier + "#" + scheduled.UTC().Format(occurrenceLayout)
}

// ParseEventID splits an id from list_events. For an occurrence of a
// repeating event it returns the shared identifier and the scheduled date;
// any other id is the event's identifier as it is.
func ParseEventID(id string) (identifier string, scheduled time.Time, isOccurrence bool) {
	cut := strings.LastIndex(id, "#")
	if cut <= 0 {
		return id, time.Time{}, false
	}
	when, err := time.Parse(occurrenceLayout, id[cut+1:])
	if err != nil {
		return id, time.Time{}, false
	}
	return id[:cut], when, true
}

// allDayBounds turns the framework's all-day span (midnight to 23:59:59 of the
// last day) into midnight to the following midnight in loc, so an all-day
// event carries full timestamps and the usual [start, end) meaning.
func allDayBounds(start, end time.Time, loc *time.Location) (time.Time, time.Time) {
	first := midnight(start, loc)
	last := end
	if last.After(start) {
		// An end exactly at midnight already closes the previous day.
		last = last.Add(-time.Nanosecond)
	}
	after := midnight(last, loc).AddDate(0, 0, 1)
	if !after.After(first) {
		after = first.AddDate(0, 0, 1)
	}
	return first, after
}

func midnight(t time.Time, loc *time.Location) time.Time {
	local := t.In(loc)
	return time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
}

func parseWindow(startRaw, endRaw string) (time.Time, time.Time, error) {
	start, err := time.Parse(time.RFC3339, strings.TrimSpace(startRaw))
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("start is required and must be an RFC3339 timestamp")
	}
	end, err := time.Parse(time.RFC3339, strings.TrimSpace(endRaw))
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("end is required and must be an RFC3339 timestamp")
	}
	if !end.After(start) {
		return time.Time{}, time.Time{}, fmt.Errorf("end must be after start")
	}
	if end.Sub(start) > maxEventWindow {
		return time.Time{}, time.Time{}, fmt.Errorf("the window may span at most %d days", int(maxEventWindow/(24*time.Hour)))
	}
	return start, end, nil
}

func startBefore(a, b string) bool {
	ta, errA := time.Parse(time.RFC3339, a)
	tb, errB := time.Parse(time.RFC3339, b)
	if errA != nil || errB != nil {
		return a < b
	}
	return ta.Before(tb)
}

// emailFromURL reads the address out of a participant's mailto: URL.
func emailFromURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(strings.ToLower(raw), "mailto:") {
		return ""
	}
	addr := raw[len("mailto:"):]
	if decoded, err := url.PathUnescape(addr); err == nil {
		addr = decoded
	}
	if i := strings.IndexByte(addr, '?'); i >= 0 {
		addr = addr[:i]
	}
	addr = strings.TrimSpace(addr)
	if !strings.Contains(addr, "@") {
		return ""
	}
	return addr
}

// webLink keeps an event's link only when it is an http(s) address.
func webLink(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return ""
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		return u.String()
	}
	return ""
}

// responseStatus maps the framework's participant status onto the canonical
// response values.
func responseStatus(raw string) string {
	switch status := strings.ToLower(strings.TrimSpace(raw)); status {
	case "accepted", "declined", "tentative":
		return status
	case "pending":
		return "needs_action"
	default:
		// unknown, delegated, completed, in_process: nothing the agenda uses.
		return ""
	}
}

// normalizeColor keeps a colour only in the #RRGGBB form.
func normalizeColor(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) != 7 || raw[0] != '#' {
		return ""
	}
	for _, r := range raw[1:] {
		if !strings.ContainsRune("0123456789abcdefABCDEF", r) {
			return ""
		}
	}
	return strings.ToUpper(raw)
}
