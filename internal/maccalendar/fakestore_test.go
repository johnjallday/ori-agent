package maccalendar

import (
	"context"
	"sync"
	"time"
)

// fakeStore stands in for the calendar framework. Its state can change
// between calls, as the real one does while the helper runs.
type fakeStore struct {
	mu        sync.Mutex
	status    Status
	answer    Access // what "the dialog" answers when asked
	requests  int
	calendars []RawCalendar
	events    []RawEvent
	reads     int
	readErr   error
}

func newFakeStore(access Access) *fakeStore {
	return &fakeStore{status: Status{Access: access}, answer: AccessAllowed}
}

func (f *fakeStore) setAccess(access Access) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status = Status{Access: access}
}

func (f *fakeStore) Access() Status {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status
}

func (f *fakeStore) RequestFullAccess(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests++
	if f.status.Access == AccessNotAsked || f.status.Access == AccessAddOnly {
		f.status = Status{Access: f.answer}
	}
	return nil
}

func (f *fakeStore) Calendars() ([]RawCalendar, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.readErr != nil {
		return nil, f.readErr
	}
	return append([]RawCalendar(nil), f.calendars...), nil
}

func (f *fakeStore) Events(start, end time.Time, calendarIDs []string) ([]RawEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.readErr != nil {
		return nil, f.readErr
	}
	known := map[string]bool{}
	for _, c := range f.calendars {
		known[c.ID] = true
	}
	want := map[string]bool{}
	for _, id := range calendarIDs {
		if !known[id] {
			return nil, ErrUnknownCalendar
		}
		want[id] = true
	}
	var out []RawEvent
	for _, e := range f.events {
		if len(want) > 0 && !want[e.CalendarID] {
			continue
		}
		// Overlapping the window, counting a zero-length event at its start.
		if e.End.Before(start) || (e.End.Equal(start) && !e.Start.Equal(start)) || !e.Start.Before(end) {
			continue
		}
		out = append(out, e)
	}
	return out, nil
}

func (f *fakeStore) Event(identifier string) (RawEvent, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.readErr != nil {
		return RawEvent{}, false, f.readErr
	}
	for _, e := range f.events {
		if e.Identifier == identifier {
			return e, true, nil
		}
	}
	return RawEvent{}, false, nil
}
