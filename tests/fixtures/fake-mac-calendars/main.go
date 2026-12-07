// Command fake-mac-calendars is a stand-in for ori-calendar-helper, the
// program inside the Mac app that reads this Mac's calendars. It answers the
// same subcommands (status, request-access, mcp) with made-up calendars and a
// made-up permission, so the whole "Calendars on this Mac" flow can be driven
// in a demo or a browser test without the calendar framework and without a
// macOS dialog. It reads no real calendar on any machine.
//
// Name it for an Ori server with ORI_MAC_CALENDAR_HELPER (see
// scripts/demo-mac-calendars.sh, which builds it). Its state is chosen when the
// server starts, through the server's environment, which the stand-in
// inherits:
//
//	FAKE_MAC_CALENDARS_ACCESS  starting permission: not_asked (default),
//	                           allowed, denied, restricted, add_only, unsupported
//	FAKE_MAC_CALENDARS_ANSWER  what "the dialog" answers: allowed (default) or denied
//	FAKE_MAC_CALENDARS_SET     starting calendars: two_accounts (default), none,
//	                           special (only Birthdays and a subscribed Holidays),
//	                           one (an iCloud Home calendar beside those two) or
//	                           broken (every list of calendars fails)
//	FAKE_MAC_CALENDARS_FAULT   none (default), slow (list_events takes a minute)
//	                           or crash (list_events kills the process)
//	FAKE_MAC_CALENDARS_STATE   file that remembers the answer and the calendars;
//	                           default: one per parent process in the temp
//	                           folder, so a restarted server starts again from
//	                           FAKE_MAC_CALENDARS_ACCESS and FAKE_MAC_CALENDARS_SET
//
// Allow access waits FAKE_MAC_CALENDARS_DIALOG_SECONDS (default 2) before it
// answers, so the page's "waiting for your answer" state can be seen.
//
// The calendars can change while the server runs, as when a person adds an
// account in System Settings: with FAKE_MAC_CALENDARS_STATE set to the same
// file the server was started with,
//
//	FAKE_MAC_CALENDARS_STATE=<file> fake-mac-calendars set-calendars two_accounts
//
// makes every later list (status, the MCP server) answer with that set. The
// server keeps a list for fifteen seconds, so the page sees it within that.
// `set-access denied` (or allowed, restricted, add_only, not_asked) changes
// the permission the same way, as when Ori is switched off in System Settings.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/johnjallday/ori-agent/internal/maccalendar"
)

func main() {
	os.Exit(run())
}

func run() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if len(os.Args) > 1 && os.Args[1] == commandSetCalendars {
		return setCalendars(os.Args[2:], os.Stderr)
	}
	if len(os.Args) > 1 && os.Args[1] == commandSetAccess {
		return setAccess(os.Args[2:], os.Stderr)
	}
	return maccalendar.Run(ctx, os.Args[1:], newStore(), maccalendar.RunOptions{Version: "stand-in"}, os.Stdout, os.Stderr)
}

// commandSetCalendars is the stand-in's own subcommand (the real helper has
// none): it changes the calendars a running server sees.
const commandSetCalendars = "set-calendars"

// The calendar sets the stand-in knows. broken is not a set of calendars: every
// list fails, as when the calendar store does not answer, so a page can show
// that "could not look" is never "no calendars".
const (
	setTwoAccounts = "two_accounts"
	setNone        = "none"
	setSpecial     = "special"
	setOne         = "one"
	setBroken      = "broken"
)

func knownSet(name string) bool {
	switch name {
	case setTwoAccounts, setNone, setSpecial, setOne, setBroken:
		return true
	}
	return false
}

// commandSetAccess changes the permission a running server sees, as when the
// person switches Ori off (or on) in System Settings.
const commandSetAccess = "set-access"

func knownAccess(a maccalendar.Access) bool {
	switch a {
	case maccalendar.AccessNotAsked, maccalendar.AccessAllowed, maccalendar.AccessDenied,
		maccalendar.AccessRestricted, maccalendar.AccessAddOnly:
		return true
	}
	return false
}

// setCalendars writes the set into the state file named by
// FAKE_MAC_CALENDARS_STATE, keeping the permission already stored there. The
// file must be named: the default one is keyed by the server's process, which
// a shell does not share.
func setCalendars(args []string, stderr *os.File) int {
	if len(args) != 1 || !knownSet(args[0]) {
		_, _ = fmt.Fprintf(stderr, "usage: %s %s two_accounts|none|special|one|broken\n", filepath.Base(os.Args[0]), commandSetCalendars)
		return 2
	}
	return updateState(stderr, func(saved *savedState) { saved.Set = args[0] })
}

// setAccess writes the permission into the same state file, keeping its set.
func setAccess(args []string, stderr *os.File) int {
	if len(args) != 1 || !knownAccess(maccalendar.Access(args[0])) {
		_, _ = fmt.Fprintf(stderr, "usage: %s %s allowed|denied|restricted|add_only|not_asked\n", filepath.Base(os.Args[0]), commandSetAccess)
		return 2
	}
	return updateState(stderr, func(saved *savedState) { saved.Access = maccalendar.Access(args[0]) })
}

func updateState(stderr *os.File, change func(*savedState)) int {
	path := strings.TrimSpace(os.Getenv("FAKE_MAC_CALENDARS_STATE"))
	if path == "" {
		_, _ = fmt.Fprintln(stderr, "set FAKE_MAC_CALENDARS_STATE to the file the server was started with")
		return 2
	}
	s := newStore()
	saved := s.saved()
	change(&saved)
	if err := s.write(saved); err != nil {
		_, _ = fmt.Fprintf(stderr, "could not write %s: %v\n", path, err)
		return 1
	}
	return 0
}

type store struct {
	initial   maccalendar.Access
	answer    maccalendar.Access
	set       string
	fault     string
	statePath string
	delay     time.Duration
}

func newStore() *store {
	s := &store{
		initial: maccalendar.Access(envOr("FAKE_MAC_CALENDARS_ACCESS", string(maccalendar.AccessNotAsked))),
		answer:  maccalendar.Access(envOr("FAKE_MAC_CALENDARS_ANSWER", string(maccalendar.AccessAllowed))),
		set:     envOr("FAKE_MAC_CALENDARS_SET", "two_accounts"),
		fault:   envOr("FAKE_MAC_CALENDARS_FAULT", "none"),
		delay:   2 * time.Second,
	}
	if seconds, err := strconv.ParseFloat(os.Getenv("FAKE_MAC_CALENDARS_DIALOG_SECONDS"), 64); err == nil && seconds >= 0 {
		s.delay = time.Duration(seconds * float64(time.Second))
	}
	s.statePath = os.Getenv("FAKE_MAC_CALENDARS_STATE")
	if s.statePath == "" {
		s.statePath = filepath.Join(os.TempDir(), fmt.Sprintf("fake-mac-calendars-%d.json", os.Getppid()))
	}
	return s
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

type savedState struct {
	Access maccalendar.Access `json:"access,omitempty"`
	Set    string             `json:"set,omitempty"`
}

// saved is what the state file holds; empty fields fall back to the server's
// environment.
func (s *store) saved() savedState {
	var saved savedState
	if data, err := os.ReadFile(s.statePath); err == nil {
		_ = json.Unmarshal(data, &saved)
	}
	return saved
}

func (s *store) write(saved savedState) error {
	data, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	return os.WriteFile(s.statePath, data, 0o600)
}

// calendarSet is the set the stand-in answers with now: the state file's,
// else the one the server was started with.
func (s *store) calendarSet() string {
	if set := s.saved().Set; knownSet(set) {
		return set
	}
	return s.set
}

func (s *store) Access() maccalendar.Status {
	access := s.initial
	if saved := s.saved(); saved.Access != "" {
		access = saved.Access
	}
	if access == maccalendar.AccessUnsupported {
		return maccalendar.Status{Access: access, Reason: maccalendar.ReasonMacOSVersion}
	}
	return maccalendar.Status{Access: access}
}

// RequestFullAccess plays the macOS dialog: it answers only from "not asked"
// (or "add only"), after a pause, and never asks twice.
func (s *store) RequestFullAccess(ctx context.Context) error {
	switch s.Access().Access {
	case maccalendar.AccessNotAsked, maccalendar.AccessAddOnly:
	default:
		return nil
	}
	select {
	case <-time.After(s.delay):
	case <-ctx.Done():
		return nil
	}
	saved := s.saved()
	saved.Access = s.answer
	return s.write(saved)
}

var (
	calHome      = maccalendar.RawCalendar{ID: "fake-home", Title: "Home", AccountName: "iCloud", Color: "#3478F6"}
	calFamily    = maccalendar.RawCalendar{ID: "fake-family", Title: "Family", AccountName: "iCloud", Color: "#34C759"}
	calBirthdays = maccalendar.RawCalendar{ID: "fake-birthdays", Title: "Birthdays", AccountName: "iCloud", Color: "#8E8E93", Birthdays: true}
	calHolidays  = maccalendar.RawCalendar{ID: "fake-holidays", Title: "Holidays", AccountName: "iCloud", Color: "#FF2D55", Subscribed: true}
	calMeetings  = maccalendar.RawCalendar{ID: "fake-meetings", Title: "Meetings", AccountName: "Work", Color: "#FF9500"}
	calProjects  = maccalendar.RawCalendar{ID: "fake-projects", Title: "Projects", AccountName: "Work", Color: "#AF52DE"}
	calUntitled  = maccalendar.RawCalendar{ID: "fake-untitled", Title: "", AccountName: "Work", Color: "#A2845E"}
)

func (s *store) Calendars() ([]maccalendar.RawCalendar, error) {
	switch s.calendarSet() {
	case setBroken:
		return nil, errors.New("the calendar store did not answer")
	case setNone:
		return nil, nil
	case setSpecial:
		return []maccalendar.RawCalendar{calBirthdays, calHolidays}, nil
	case setOne:
		return []maccalendar.RawCalendar{calHome, calBirthdays, calHolidays}, nil
	}
	return []maccalendar.RawCalendar{calHome, calFamily, calBirthdays, calHolidays, calMeetings, calProjects, calUntitled}, nil
}

func (s *store) Events(start, end time.Time, calendarIDs []string) ([]maccalendar.RawEvent, error) {
	if s.fault == "slow" {
		time.Sleep(time.Minute)
	}
	if s.fault == "crash" {
		os.Exit(3)
	}
	cals, _ := s.Calendars()
	known := map[string]bool{}
	for _, c := range cals {
		known[c.ID] = true
	}
	want := map[string]bool{}
	for _, id := range calendarIDs {
		if !known[id] {
			return nil, maccalendar.ErrUnknownCalendar
		}
		want[id] = true
	}
	var out []maccalendar.RawEvent
	for _, e := range s.allEvents() {
		// Only the calendars this set has, and of those the ones asked for.
		if !known[e.CalendarID] || (len(want) > 0 && !want[e.CalendarID]) {
			continue
		}
		if !e.End.After(start) || !e.Start.Before(end) {
			continue
		}
		out = append(out, e)
	}
	return out, nil
}

// Event returns what a single lookup returns: for a repeating event, its
// first occurrence.
func (s *store) Event(identifier string) (maccalendar.RawEvent, bool, error) {
	cals, _ := s.Calendars()
	known := map[string]bool{}
	for _, c := range cals {
		known[c.ID] = true
	}
	for _, e := range s.allEvents() {
		if e.Identifier == identifier && known[e.CalendarID] {
			return e, true, nil
		}
	}
	return maccalendar.RawEvent{}, false, nil
}

// allEvents is the made-up week around today, in this machine's local time,
// so whatever day a demo runs there is something to show. It covers what the
// reader has to get right: a repeating meeting (one event, many
// occurrences), an all-day event, two meetings that overlap, and attendees.
// Events and Event keep only those of the calendars the current set has.
func (s *store) allEvents() []maccalendar.RawEvent {
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	at := func(dayOffset, hour, minute int) time.Time {
		return today.AddDate(0, 0, dayOffset).Add(time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute)
	}
	people := []maccalendar.RawAttendee{
		{Name: "Ada", URL: "mailto:ada@example.test", Status: "accepted", Self: true},
		{Name: "Grace", URL: "mailto:grace@example.test", Status: "pending"},
	}

	var events []maccalendar.RawEvent
	for day := -14; day <= 14; day++ {
		start := at(day, 9, 0)
		events = append(events, maccalendar.RawEvent{
			Identifier: "fake-standup", CalendarID: "fake-meetings", Title: "Standup",
			Location: "Room 2", Start: start, End: start.Add(15 * time.Minute),
			OccurrenceDate: start, Recurring: true, Attendees: people,
		})
	}
	return append(events,
		maccalendar.RawEvent{Identifier: "fake-design-review", CalendarID: "fake-meetings", Title: "Design review",
			Notes: "Walk the setup flow end to end.", Location: "Room 4", Start: at(0, 11, 0), End: at(0, 12, 0), Attendees: people},
		maccalendar.RawEvent{Identifier: "fake-budget-sync", CalendarID: "fake-meetings", Title: "Budget sync",
			Start: at(0, 11, 30), End: at(0, 12, 30), URL: "https://meet.example.test/budget"},
		maccalendar.RawEvent{Identifier: "fake-one-on-one", CalendarID: "fake-meetings", Title: "1:1 with Grace",
			Start: at(1, 14, 0), End: at(1, 14, 30)},
		maccalendar.RawEvent{Identifier: "fake-offsite", CalendarID: "fake-projects", Title: "Team offsite",
			AllDay: true, Start: at(2, 0, 0), End: at(3, 23, 59).Add(59 * time.Second)},
		maccalendar.RawEvent{Identifier: "fake-dentist", CalendarID: "fake-home", Title: "Dentist",
			Location: "Main Street", Start: at(0, 16, 0), End: at(0, 17, 0)},
		maccalendar.RawEvent{Identifier: "fake-dinner", CalendarID: "fake-family", Title: "Family dinner",
			Start: at(0, 19, 0), End: at(0, 20, 30)},
		maccalendar.RawEvent{Identifier: "fake-birthday", CalendarID: "fake-birthdays", Title: "Grace's birthday",
			AllDay: true, Start: at(0, 0, 0), End: at(0, 23, 59).Add(59 * time.Second)},
		maccalendar.RawEvent{Identifier: "fake-holiday", CalendarID: "fake-holidays", Title: "A made-up holiday",
			AllDay: true, Start: at(5, 0, 0), End: at(5, 23, 59).Add(59 * time.Second)},
	)
}
