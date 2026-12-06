package maccalendar

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

var newYork = mustLoad("America/New_York")

func mustLoad(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		panic(err)
	}
	return loc
}

func at(y int, m time.Month, d, hh, mm int) time.Time {
	return time.Date(y, m, d, hh, mm, 0, 0, newYork)
}

func window(start, end time.Time) ListEventsInput {
	return ListEventsInput{Start: start.Format(time.RFC3339), End: end.Format(time.RFC3339)}
}

func TestService_ReadsRefuseWithoutAccessInsteadOfReturningNothing(t *testing.T) {
	for _, access := range []Access{AccessNotAsked, AccessDenied, AccessRestricted, AccessAddOnly, AccessUnsupported} {
		t.Run(string(access), func(t *testing.T) {
			store := newFakeStore(access)
			store.calendars = []RawCalendar{{ID: "home", Title: "Home"}}
			svc := NewService(store, newYork)

			var accessErr *AccessError
			if _, err := svc.ListCalendars(); !errors.As(err, &accessErr) || accessErr.Status.Access != access {
				t.Fatalf("ListCalendars error = %v, want AccessError for %s", err, access)
			}
			if _, err := svc.ListEvents(window(at(2026, 12, 5, 0, 0), at(2026, 12, 6, 0, 0))); !errors.As(err, &accessErr) {
				t.Fatalf("ListEvents error = %v, want AccessError", err)
			}
			if _, err := svc.GetEvent(GetEventInput{ID: "x"}); !errors.As(err, &accessErr) {
				t.Fatalf("GetEvent error = %v, want AccessError", err)
			}
			if store.reads != 0 {
				t.Fatalf("store was read %d times without access; a read must never touch it", store.reads)
			}
			if store.requests != 0 {
				t.Fatalf("a read asked for access %d times; only request-access may ask", store.requests)
			}
		})
	}
}

func TestService_AccessChangesWhileRunningShowOnTheNextRead(t *testing.T) {
	store := newFakeStore(AccessNotAsked)
	store.calendars = []RawCalendar{{ID: "home", Title: "Home", AccountName: "iCloud"}}
	svc := NewService(store, newYork)

	if _, err := svc.ListCalendars(); err == nil {
		t.Fatal("expected a refusal before access is granted")
	}
	store.setAccess(AccessAllowed)
	cals, err := svc.ListCalendars()
	if err != nil || len(cals) != 1 {
		t.Fatalf("after access was granted: cals=%v err=%v", cals, err)
	}
	// A calendar added in the Calendar app shows without a restart.
	store.mu.Lock()
	store.calendars = append(store.calendars, RawCalendar{ID: "work", Title: "Work", AccountName: "Work"})
	store.mu.Unlock()
	if cals, _ = svc.ListCalendars(); len(cals) != 2 {
		t.Fatalf("a new calendar did not show on the next read: %v", cals)
	}
	store.setAccess(AccessDenied)
	var accessErr *AccessError
	if _, err := svc.ListCalendars(); !errors.As(err, &accessErr) || accessErr.Status.Access != AccessDenied {
		t.Fatalf("after access was switched off: err=%v, want a denied AccessError", err)
	}
}

func TestService_ListCalendars(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{
		{ID: "w", Title: "Meetings", AccountName: "Work", Color: "#1a2b3c"},
		{ID: "", Title: "No id is skipped"},
		{ID: "b", Title: "Birthdays", AccountName: "iCloud", Birthdays: true, Color: "blue"},
		{ID: "u", Title: "  ", AccountName: "iCloud", Color: "#ABCDEF"},
		{ID: "h", Title: "Holidays", AccountName: "iCloud", Subscribed: true},
	}
	cals, err := NewService(store, newYork).ListCalendars()
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, c := range cals {
		got = append(got, c.AccountName+"/"+c.Name)
	}
	want := "iCloud//iCloud/Birthdays/iCloud/Holidays/Work/Meetings" // case ignored: iCloud before Work
	if strings.Join(got, "/") != want {
		t.Fatalf("order = %v, want account then name: %s", got, want)
	}
	if cals[0].ID != "u" || cals[0].Name != "" {
		t.Fatalf("a calendar with no name keeps an empty name: %+v", cals[0])
	}
	if cals[0].Color != "#ABCDEF" || cals[1].Color != "" || cals[3].Color != "#1A2B3C" {
		t.Fatalf("colours = %q %q %q, want #RRGGBB or empty", cals[0].Color, cals[1].Color, cals[3].Color)
	}
	if !cals[1].Birthdays || !cals[2].Subscribed || cals[3].Birthdays || cals[3].Subscribed {
		t.Fatalf("markers wrong: %+v", cals)
	}
}

func TestService_ListCalendars_NoCalendarsIsAnEmptyListNotAnError(t *testing.T) {
	cals, err := NewService(newFakeStore(AccessAllowed), newYork).ListCalendars()
	if err != nil || cals == nil || len(cals) != 0 {
		t.Fatalf("cals=%#v err=%v, want an empty non-nil list", cals, err)
	}
}

func TestService_ListEvents_EachOccurrenceHasItsOwnStableID(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{{ID: "work"}}
	for day := 1; day <= 3; day++ {
		store.events = append(store.events, RawEvent{
			Identifier: "SERIES:1", CalendarID: "work", Title: "Standup",
			Start: at(2026, 12, day, 9, 0), End: at(2026, 12, day, 9, 15),
			OccurrenceDate: at(2026, 12, day, 9, 0), Recurring: true,
		})
	}
	// The framework can hand the same occurrence back twice (an event shared
	// between calendars); it is listed once.
	store.events = append(store.events, store.events[1])
	svc := NewService(store, newYork)

	events, err := svc.ListEvents(window(at(2026, 12, 1, 0, 0), at(2026, 12, 4, 0, 0)))
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 {
		t.Fatalf("got %d events, want each of 3 occurrences once: %+v", len(events), events)
	}
	ids := map[string]bool{}
	for _, e := range events {
		if ids[e.ID] {
			t.Fatalf("duplicate id %q", e.ID)
		}
		ids[e.ID] = true
		if !e.Recurring || !strings.HasPrefix(e.ID, "SERIES:1#") {
			t.Fatalf("occurrence id = %q recurring=%v", e.ID, e.Recurring)
		}
	}
	// Reading again gives the same ids.
	again, _ := svc.ListEvents(window(at(2026, 12, 1, 0, 0), at(2026, 12, 4, 0, 0)))
	for i := range again {
		if again[i].ID != events[i].ID {
			t.Fatalf("ids changed between reads: %q vs %q", again[i].ID, events[i].ID)
		}
	}
	// And each can be fetched again by it.
	for _, e := range events {
		got, err := svc.GetEvent(GetEventInput{ID: e.ID})
		if err != nil || got.ID != e.ID || got.StartTime != e.StartTime {
			t.Fatalf("GetEvent(%q) = %+v, %v", e.ID, got, err)
		}
	}
}

func TestService_GetEvent_FindsAMovedOccurrenceByTheDateItWasScheduledFor(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{{ID: "work"}}
	scheduled := at(2026, 12, 2, 9, 0)
	store.events = []RawEvent{
		{Identifier: "S", CalendarID: "work", Start: at(2026, 12, 1, 9, 0), End: at(2026, 12, 1, 10, 0), OccurrenceDate: at(2026, 12, 1, 9, 0), Recurring: true},
		// Moved to the afternoon of the next day; still the 2 December occurrence.
		{Identifier: "S", CalendarID: "work", Title: "moved", Start: at(2026, 12, 3, 15, 0), End: at(2026, 12, 3, 16, 0), OccurrenceDate: scheduled, Recurring: true},
	}
	svc := NewService(store, newYork)
	got, err := svc.GetEvent(GetEventInput{ID: OccurrenceID("S", scheduled), CalendarID: "work"})
	if err != nil || got.Title != "moved" {
		t.Fatalf("GetEvent = %+v, %v; want the moved occurrence", got, err)
	}
	if _, err := svc.GetEvent(GetEventInput{ID: OccurrenceID("S", at(2026, 12, 9, 9, 0))}); !errors.Is(err, ErrEventNotFound) {
		t.Fatalf("an occurrence that does not exist: err=%v, want ErrEventNotFound", err)
	}
}

func TestService_GetEvent_OneOffEvents(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.events = []RawEvent{
		{Identifier: "ONE", Title: "Dentist", Start: at(2026, 12, 5, 14, 0), End: at(2026, 12, 5, 15, 0)},
		// A single lookup of a repeating event returns its first occurrence.
		{Identifier: "NOW-REPEATING", Start: at(2026, 12, 5, 8, 0), End: at(2026, 12, 5, 9, 0), OccurrenceDate: at(2026, 12, 5, 8, 0), Recurring: true},
	}
	svc := NewService(store, newYork)
	if got, err := svc.GetEvent(GetEventInput{ID: "ONE"}); err != nil || got.Title != "Dentist" {
		t.Fatalf("GetEvent(ONE) = %+v, %v", got, err)
	}
	if _, err := svc.GetEvent(GetEventInput{ID: "MISSING"}); !errors.Is(err, ErrEventNotFound) {
		t.Fatalf("missing: err=%v", err)
	}
	// A plain id for an event that has since become repeating names no single
	// occurrence any more.
	if _, err := svc.GetEvent(GetEventInput{ID: "NOW-REPEATING"}); !errors.Is(err, ErrEventNotFound) {
		t.Fatalf("now repeating: err=%v", err)
	}
	if _, err := svc.GetEvent(GetEventInput{ID: "  "}); err == nil {
		t.Fatal("an empty id must be refused")
	}
}

func TestService_AllDayEventsKeepFullTimestamps(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.events = []RawEvent{
		// EventKit's own shape: midnight to 23:59:59 of the last day.
		{Identifier: "one-day", AllDay: true, Start: at(2026, 12, 5, 0, 0), End: at(2026, 12, 5, 23, 59).Add(59 * time.Second)},
		{Identifier: "two-days", AllDay: true, Start: at(2026, 12, 5, 0, 0), End: at(2026, 12, 6, 23, 59).Add(59 * time.Second)},
		// Some sources end exactly at the next midnight.
		{Identifier: "midnight-end", AllDay: true, Start: at(2026, 12, 5, 0, 0), End: at(2026, 12, 6, 0, 0)},
		// Some end where they start.
		{Identifier: "zero-length", AllDay: true, Start: at(2026, 12, 5, 0, 0), End: at(2026, 12, 5, 0, 0)},
	}
	events, err := NewService(store, newYork).ListEvents(window(at(2026, 12, 5, 0, 0), at(2026, 12, 8, 0, 0)))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][2]string{
		"one-day":      {"2026-12-05T00:00:00-05:00", "2026-12-06T00:00:00-05:00"},
		"two-days":     {"2026-12-05T00:00:00-05:00", "2026-12-07T00:00:00-05:00"},
		"midnight-end": {"2026-12-05T00:00:00-05:00", "2026-12-06T00:00:00-05:00"},
		"zero-length":  {"2026-12-05T00:00:00-05:00", "2026-12-06T00:00:00-05:00"},
	}
	for _, e := range events {
		w := want[e.ID]
		if !e.AllDay || e.StartTime != w[0] || e.EndTime != w[1] {
			t.Errorf("%s: %s → %s all_day=%v, want %s → %s", e.ID, e.StartTime, e.EndTime, e.AllDay, w[0], w[1])
		}
		if _, err := time.Parse(time.RFC3339, e.StartTime); err != nil {
			t.Errorf("%s: start %q is not a full timestamp", e.ID, e.StartTime)
		}
	}
	if len(events) != len(want) {
		t.Fatalf("got %d events, want %d", len(events), len(want))
	}
}

func TestService_ListEvents_Window(t *testing.T) {
	svc := NewService(newFakeStore(AccessAllowed), newYork)
	cases := map[string]ListEventsInput{
		"missing start":   {End: "2026-12-05T00:00:00Z"},
		"bare date":       {Start: "2026-12-05", End: "2026-12-06"},
		"end before":      {Start: "2026-12-06T00:00:00Z", End: "2026-12-05T00:00:00Z"},
		"empty window":    {Start: "2026-12-05T00:00:00Z", End: "2026-12-05T00:00:00Z"},
		"over 400 days":   {Start: "2026-01-01T00:00:00Z", End: "2027-03-01T00:00:00Z"},
		"missing the end": {Start: "2026-12-05T00:00:00Z"},
	}
	for name, in := range cases {
		if _, err := svc.ListEvents(in); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestService_ListEvents_UnknownCalendarIsAnErrorNotAnEmptyDay(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{{ID: "home"}}
	in := window(at(2026, 12, 5, 0, 0), at(2026, 12, 6, 0, 0))
	in.CalendarID = "removed-account"
	if _, err := NewService(store, newYork).ListEvents(in); !errors.Is(err, ErrUnknownCalendar) {
		t.Fatalf("err=%v, want ErrUnknownCalendar", err)
	}
}

func TestService_ListEvents_OnlyTheNamedCalendar(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.calendars = []RawCalendar{{ID: "home"}, {ID: "work"}}
	store.events = []RawEvent{
		{Identifier: "h1", CalendarID: "home", Start: at(2026, 12, 5, 9, 0), End: at(2026, 12, 5, 10, 0)},
		{Identifier: "w1", CalendarID: "work", Start: at(2026, 12, 5, 8, 0), End: at(2026, 12, 5, 9, 0)},
	}
	svc := NewService(store, newYork)
	in := window(at(2026, 12, 5, 0, 0), at(2026, 12, 6, 0, 0))
	all, _ := svc.ListEvents(in)
	if len(all) != 2 || all[0].ID != "w1" {
		t.Fatalf("all calendars, by start: %+v", all)
	}
	in.CalendarID = "home"
	home, _ := svc.ListEvents(in)
	if len(home) != 1 || home[0].ID != "h1" || home[0].CalendarID != "home" {
		t.Fatalf("home only: %+v", home)
	}
}

func TestService_EventFields(t *testing.T) {
	store := newFakeStore(AccessAllowed)
	store.events = []RawEvent{{
		Identifier: "E", CalendarID: "work", Title: " Design review ", Notes: "agenda", Location: "Room 4",
		URL:   "javascript:alert(1)",
		Start: at(2026, 12, 5, 11, 0), End: at(2026, 12, 5, 12, 0), TimeZone: "America/New_York",
		Canceled: true, Organizer: "mailto:grace@example.test",
		Attendees: []RawAttendee{
			{Name: "Ada", URL: "mailto:ada@example.test", Status: "accepted", Self: true},
			{Name: "Grace", URL: "mailto:grace%40example.test?subject=x", Status: "pending"},
			{Name: "", URL: "https://not-an-address", Status: "declined"},
		},
	}, {
		Identifier: "L", Start: at(2026, 12, 5, 13, 0), End: at(2026, 12, 5, 12, 0), URL: "https://meet.example.test/x",
	}}
	events, err := NewService(store, newYork).ListEvents(window(at(2026, 12, 5, 0, 0), at(2026, 12, 6, 0, 0)))
	if err != nil {
		t.Fatal(err)
	}
	e := events[0]
	if e.Title != "Design review" || e.Description != "agenda" || e.Location != "Room 4" || e.TimeZone != "America/New_York" || !e.Canceled {
		t.Fatalf("fields: %+v", e)
	}
	if e.SourceLink != "" {
		t.Fatalf("a non-web link must be dropped, got %q", e.SourceLink)
	}
	if e.ResponseStatus != "accepted" {
		t.Fatalf("own response = %q, want accepted", e.ResponseStatus)
	}
	if len(e.Attendees) != 2 || e.Attendees[0].Email != "ada@example.test" || e.Attendees[1].Email != "grace@example.test" ||
		!e.Attendees[1].Organizer || e.Attendees[1].ResponseStatus != "needs_action" {
		t.Fatalf("attendees: %+v", e.Attendees)
	}
	l := events[1]
	if l.SourceLink != "https://meet.example.test/x" {
		t.Fatalf("web link kept: %q", l.SourceLink)
	}
	if l.EndTime != l.StartTime {
		t.Fatalf("an end before the start is clamped to the start: %s → %s", l.StartTime, l.EndTime)
	}
}

func TestService_RequestAccess(t *testing.T) {
	ctx := context.Background()
	store := newFakeStore(AccessNotAsked)
	svc := NewService(store, newYork)
	status, err := svc.RequestAccess(ctx)
	if err != nil || status.Access != AccessAllowed || store.requests != 1 {
		t.Fatalf("not asked → %+v err=%v requests=%d", status, err, store.requests)
	}

	store = newFakeStore(AccessNotAsked)
	store.answer = AccessDenied
	if status, _ = NewService(store, newYork).RequestAccess(ctx); status.Access != AccessDenied {
		t.Fatalf("refused in the dialog → %+v", status)
	}

	for _, access := range []Access{AccessAllowed, AccessRestricted, AccessUnsupported} {
		store = newFakeStore(access)
		if status, _ = NewService(store, newYork).RequestAccess(ctx); status.Access != access || store.requests != 0 {
			t.Fatalf("%s: asked %d times, status %+v; nothing to ask", access, store.requests, status)
		}
	}
}

func TestParseEventID(t *testing.T) {
	when := time.Date(2026, 12, 5, 14, 0, 0, 0, time.UTC)
	id := OccurrenceID("ABC:DEF", when.In(newYork))
	if id != "ABC:DEF#20261205T140000Z" {
		t.Fatalf("OccurrenceID = %q", id)
	}
	ident, got, ok := ParseEventID(id)
	if !ok || ident != "ABC:DEF" || !got.Equal(when) {
		t.Fatalf("ParseEventID = %q %v %v", ident, got, ok)
	}
	for _, plain := range []string{"ABC:DEF", "a#b", "#20261205T140000Z", "x#2026-12-05"} {
		if ident, _, ok := ParseEventID(plain); ok || ident != plain {
			t.Errorf("ParseEventID(%q) = %q, %v; want the id as it is", plain, ident, ok)
		}
	}
}
