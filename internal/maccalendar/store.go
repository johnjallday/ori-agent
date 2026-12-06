package maccalendar

import (
	"context"
	"errors"
	"time"
)

// Store is the seam between this package and the calendar framework. The
// helper's darwin build implements it with EventKit; everything else (tests,
// the demo stand-in, other platforms) uses a stand-in, so the logic in this
// package is exercised without the framework.
//
// Implementations must read fresh on every call. The helper's MCP process runs
// for as long as Ori does, and a calendar changed in the Calendar app, or
// access granted or removed meanwhile, has to show on the next read.
type Store interface {
	// Access reports the permission state. It must never cause a dialog.
	Access() Status
	// RequestFullAccess asks macOS for full calendar access. When the state is
	// "not asked" macOS shows its dialog, and this waits for the answer or for
	// ctx to end. It is called only by the request-access subcommand.
	RequestFullAccess(ctx context.Context) error
	// Calendars lists the event calendars.
	Calendars() ([]RawCalendar, error)
	// Events lists the events overlapping [start, end) on the named calendars,
	// or on every event calendar when calendarIDs is empty. A repeating event
	// arrives once per occurrence inside the window. An id that names no
	// calendar is ErrUnknownCalendar, never an empty result.
	Events(start, end time.Time, calendarIDs []string) ([]RawEvent, error)
	// Event returns the event with this identifier, as the framework returns it
	// for a single lookup. found is false when there is none.
	Event(identifier string) (event RawEvent, found bool, err error)
}

// ErrUnknownCalendar reports a calendar id that names no calendar on this Mac,
// for example one whose account was removed.
var ErrUnknownCalendar = errors.New("no calendar on this Mac has that id")

// RawCalendar is a calendar as the framework describes it.
type RawCalendar struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	AccountName string `json:"account_name"`
	Color       string `json:"color"`
	Subscribed  bool   `json:"subscribed"`
	Birthdays   bool   `json:"birthdays"`
}

// RawAttendee is a participant as the framework describes one.
type RawAttendee struct {
	Name   string `json:"name"`
	URL    string `json:"url"` // usually mailto:
	Status string `json:"status"`
	Self   bool   `json:"self"`
}

// RawEvent is one event, or one occurrence of a repeating event, as the
// framework describes it. Identifier is shared by every occurrence of a
// repeating event; OccurrenceDate tells them apart (it is the date the
// occurrence was scheduled for, and does not move when the occurrence is
// moved).
type RawEvent struct {
	Identifier     string        `json:"identifier"`
	CalendarID     string        `json:"calendar_id"`
	Title          string        `json:"title"`
	Notes          string        `json:"notes"`
	Location       string        `json:"location"`
	URL            string        `json:"url"`
	Start          time.Time     `json:"start"`
	End            time.Time     `json:"end"`
	OccurrenceDate time.Time     `json:"occurrence_date"`
	TimeZone       string        `json:"time_zone"`
	AllDay         bool          `json:"all_day"`
	Recurring      bool          `json:"recurring"`
	Canceled       bool          `json:"canceled"`
	Organizer      string        `json:"organizer"` // the organizer's URL, usually mailto:
	Attendees      []RawAttendee `json:"attendees"`
}

// UnsupportedStore is the store wherever the helper cannot read calendars: a
// build for another platform, a Mac older than macOS 14, or the sandbox switch
// being on. It reports AccessUnsupported with its reason and refuses every
// read.
type UnsupportedStore struct {
	Reason string
}

// Access implements Store.
func (s UnsupportedStore) Access() Status {
	return Status{Access: AccessUnsupported, Reason: s.Reason}
}

// RequestFullAccess implements Store. It never asks.
func (s UnsupportedStore) RequestFullAccess(context.Context) error { return nil }

// Calendars implements Store.
func (s UnsupportedStore) Calendars() ([]RawCalendar, error) {
	return nil, &AccessError{Status: s.Access()}
}

// Events implements Store.
func (s UnsupportedStore) Events(time.Time, time.Time, []string) ([]RawEvent, error) {
	return nil, &AccessError{Status: s.Access()}
}

// Event implements Store.
func (s UnsupportedStore) Event(string) (RawEvent, bool, error) {
	return RawEvent{}, false, &AccessError{Status: s.Access()}
}
