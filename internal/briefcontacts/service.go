// Package briefcontacts is the daily brief's Contacts section: who has a
// birthday in the coming week, and who in Keep close has gone quiet.
//
// Ori's code builds it and no model sees it. A saved brief holds the Contacts
// list's keys and nothing that names anybody (dailybrief.BriefContact). Who a
// key stands for is read from the list, in the vault, each time a brief is
// shown. Nothing here logs.
package briefcontacts

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/personname"
)

const (
	// mostRows is how many people one brief names.
	mostRows = 3
	// ahead is how many days from today a birthday may be.
	ahead = 7
	// listTime is the part of the brief's limit for Beeper's chat list. The rest
	// is left for the address book.
	listTime = 8 * time.Second
)

// People is the Contacts list.
type People interface {
	// People is the list as last read. It asks Beeper nothing.
	People(ctx context.Context, userID string) (beeper.ContactList, error)
	// ReadPeople reads Beeper's chat list, if there is a connection to use.
	ReadPeople(ctx context.Context, userID string) (beeper.ContactList, error)
}

// Birthdays is the address book, asked for the birthdays of some people.
type Birthdays interface {
	BirthdaysOf(ctx context.Context, names []string, soon func(maccontacts.Birthday) bool) (map[string]maccontacts.Birthday, error)
}

// Service builds the section and reads it again.
type Service struct {
	people    People
	birthdays Birthdays
}

var _ dailybrief.ContactsSource = (*Service)(nil)

// NewService returns the service.
func NewService(people People, birthdays Birthdays) *Service {
	return &Service{people: people, birthdays: birthdays}
}

// BriefContacts is the section of a brief for localDate: the birthdays, the
// soonest first, then the quiet ones, the quietest first, three at most.
//
// The address book is read last, and only when Beeper's chat list could be:
// someone who never connected Beeper has no use for it. Without the chat list
// there is no section. Without the address book there are no birthdays.
func (s *Service) BriefContacts(ctx context.Context, userID, localDate string) []dailybrief.BriefContact {
	today, err := time.Parse(time.DateOnly, localDate)
	if err != nil {
		return nil
	}
	reading, stop := context.WithTimeout(ctx, listTime)
	defer stop()
	list, err := s.people.ReadPeople(reading, userID)
	if err != nil {
		return nil
	}
	rows := s.comingBirthdays(ctx, slices.Concat(list.Close, list.Others), today)
	for _, person := range list.Close {
		listed := slices.ContainsFunc(rows, func(row dailybrief.BriefContact) bool { return row.Key == person.Key })
		if person.Quiet && !listed {
			rows = append(rows, dailybrief.BriefContact{Key: person.Key, Kind: dailybrief.ContactQuiet})
		}
	}
	return rows[:min(len(rows), mostRows)]
}

func (s *Service) comingBirthdays(ctx context.Context, people []beeper.Contact, today time.Time) []dailybrief.BriefContact {
	if len(people) == 0 {
		return nil
	}
	names := make([]string, 0, len(people))
	for _, person := range people {
		names = append(names, person.Name)
	}
	found, err := s.birthdays.BirthdaysOf(ctx, names, func(born maccontacts.Birthday) bool {
		_, soon := coming(born, today)
		return soon
	})
	if err != nil {
		return nil
	}
	var rows []dailybrief.BriefContact
	for _, person := range people {
		born, has := found[person.Name]
		if !has || !onlyOne(names, person.Name) {
			continue
		}
		if day, soon := coming(born, today); soon {
			rows = append(rows, dailybrief.BriefContact{Key: person.Key, Kind: dailybrief.ContactBirthday, Day: day.Format(time.DateOnly)})
		}
	}
	slices.SortStableFunc(rows, func(a, b dailybrief.BriefContact) int { return strings.Compare(a.Day, b.Day) })
	return rows
}

// onlyOne is false when a second person on the list has the name or may have
// it. One person on two apps is two on the list, so they get no row either: Ori
// cannot tell that from two people.
func onlyOne(names []string, name string) bool {
	times := 0
	for _, other := range names {
		if personname.Same(name, other) || personname.Alike(name, other) {
			times++
		}
	}
	return times == 1
}

// coming is the next time a birthday comes round, today included, and whether
// that is within the week. In a year without 29 February it is the 28th.
func coming(born maccontacts.Birthday, today time.Time) (time.Time, bool) {
	for year := today.Year(); year <= today.Year()+1; year++ {
		month, day := time.Month(born.Month), born.Day
		if month == time.February && day == 29 && time.Date(year, month, day, 0, 0, 0, 0, time.UTC).Month() != month {
			day = 28
		}
		next := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
		if next.Month() != month || next.Day() != day {
			return time.Time{}, false // no such day
		}
		if !next.Before(today) {
			return next, !next.After(today.AddDate(0, 0, ahead))
		}
	}
	return time.Time{}, false
}

// Today is what today's brief keeps, and the time where the brief is for.
type Today struct {
	Kept []dailybrief.BriefContact
	Now  time.Time
}

// ErrSettled is a row whose reason is gone: the two have talked since.
var ErrSettled = errors.New("brief contacts: not quiet any more")

// ErrNotClose is a quiet row of someone who was taken out of Keep close.
var ErrNotClose = errors.New("brief contacts: not in Keep close any more")

// Row is a row as today's brief shows it, with what the list says now.
type Row struct {
	Key        string                 `json:"key"`
	Kind       dailybrief.ContactKind `json:"kind"`
	Name       string                 `json:"name"`
	App        string                 `json:"app"`
	Day        string                 `json:"day,omitempty"`
	LastTalked *time.Time             `json:"last_talked,omitempty"`
	// WroteToday stands on Ori's own record of a sent card, not on the date of
	// the last message, which may be the other person's.
	WroteToday bool `json:"wrote_today,omitempty"`
}

// Shown is what is left of a brief's rows. now is in the brief's time zone.
func (s *Service) Shown(ctx context.Context, userID string, kept []dailybrief.BriefContact, now time.Time) ([]Row, error) {
	rows := []Row{}
	if len(kept) == 0 {
		return rows, nil
	}
	list, err := s.people.People(ctx, userID)
	if err != nil {
		return rows, err
	}
	for _, one := range kept {
		if row, err := shown(list, one, now); err == nil {
			rows = append(rows, row)
		}
	}
	return rows, nil
}

// Find is one row as Shown has it, or why it is not shown.
func (s *Service) Find(ctx context.Context, userID string, kept dailybrief.BriefContact, now time.Time) (Row, error) {
	list, err := s.people.People(ctx, userID)
	if err != nil {
		return Row{}, err
	}
	return shown(list, kept, now)
}

func shown(list beeper.ContactList, kept dailybrief.BriefContact, now time.Time) (Row, error) {
	people := slices.Concat(list.Close, list.Others)
	at := slices.IndexFunc(people, func(person beeper.Contact) bool { return kept.Key != "" && person.Key == kept.Key })
	if at < 0 {
		return Row{}, beeper.ErrNotListed
	}
	person := people[at]
	row := Row{Key: person.Key, Kind: kept.Kind, Name: person.Name, App: person.App, LastTalked: person.LastTalked}
	row.WroteToday = !person.Wrote.IsZero() && person.Wrote.In(now.Location()).Format(time.DateOnly) == now.Format(time.DateOnly)
	switch kept.Kind {
	case dailybrief.ContactBirthday:
		if _, err := time.Parse(time.DateOnly, kept.Day); err != nil {
			return Row{}, ErrSettled
		}
		row.Day = kept.Day
	case dailybrief.ContactQuiet:
		switch {
		case person.Quiet || row.WroteToday:
		case at >= len(list.Close):
			return Row{}, ErrNotClose
		default:
			return Row{}, ErrSettled
		}
	default:
		return Row{}, ErrSettled
	}
	return row, nil
}
