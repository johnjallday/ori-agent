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
//	FAKE_MAC_CALENDARS_SET     two_accounts (default) or none
//	FAKE_MAC_CALENDARS_FAULT   none (default), slow (list_events takes a minute)
//	                           or crash (list_events kills the process)
//	FAKE_MAC_CALENDARS_STATE   file that remembers the answer; default: one per
//	                           parent process in the temp folder, so a restarted
//	                           server starts again from FAKE_MAC_CALENDARS_ACCESS
//
// Allow access waits FAKE_MAC_CALENDARS_DIALOG_SECONDS (default 2) before it
// answers, so the page's "waiting for your answer" state can be seen.
package main

import (
	"context"
	"encoding/json"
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
	return maccalendar.Run(ctx, os.Args[1:], newStore(), maccalendar.RunOptions{Version: "stand-in"}, os.Stdout, os.Stderr)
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
	Access maccalendar.Access `json:"access"`
}

func (s *store) Access() maccalendar.Status {
	access := s.initial
	if data, err := os.ReadFile(s.statePath); err == nil {
		var saved savedState
		if json.Unmarshal(data, &saved) == nil && saved.Access != "" {
			access = saved.Access
		}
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
	data, err := json.Marshal(savedState{Access: s.answer})
	if err != nil {
		return err
	}
	return os.WriteFile(s.statePath, data, 0o600)
}

func (s *store) Calendars() ([]maccalendar.RawCalendar, error) {
	if s.set == "none" {
		return nil, nil
	}
	return []maccalendar.RawCalendar{
		{ID: "fake-home", Title: "Home", AccountName: "iCloud", Color: "#3478F6"},
		{ID: "fake-family", Title: "Family", AccountName: "iCloud", Color: "#34C759"},
		{ID: "fake-birthdays", Title: "Birthdays", AccountName: "iCloud", Color: "#8E8E93", Birthdays: true},
		{ID: "fake-holidays", Title: "Holidays", AccountName: "iCloud", Color: "#FF2D55", Subscribed: true},
		{ID: "fake-meetings", Title: "Meetings", AccountName: "Work", Color: "#FF9500"},
		{ID: "fake-projects", Title: "Projects", AccountName: "Work", Color: "#AF52DE"},
		{ID: "fake-untitled", Title: "", AccountName: "Work", Color: "#A2845E"},
	}, nil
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
		if len(want) > 0 && !want[e.CalendarID] {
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
	for _, e := range s.allEvents() {
		if e.Identifier == identifier {
			return e, true, nil
		}
	}
	return maccalendar.RawEvent{}, false, nil
}

// allEvents is the made-up week around today, in this machine's local time,
// so whatever day a demo runs there is something to show. It covers what the
// reader has to get right: a repeating meeting (one event, many
// occurrences), an all-day event, two meetings that overlap, and attendees.
func (s *store) allEvents() []maccalendar.RawEvent {
	if s.set == "none" {
		return nil
	}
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
