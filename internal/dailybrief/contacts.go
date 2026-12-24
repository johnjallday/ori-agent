package dailybrief

import (
	"context"
	"time"
)

// ContactKind is why someone is in the brief's Contacts section.
type ContactKind string

// The two reasons.
const (
	ContactBirthday ContactKind = "birthday"
	ContactQuiet    ContactKind = "quiet"
)

// BriefContact is one row of the Contacts section, as a brief keeps it. It
// names nobody: Key is the Contacts list's own key for the person, and the
// list, which is only in the vault, says who that is when the brief is shown.
// So Disconnect takes the names out of every brief there is.
type BriefContact struct {
	Key  string      `json:"key"`
	Kind ContactKind `json:"kind"`
	// Day is the coming birthday, YYYY-MM-DD. It is never the date of birth.
	Day string `json:"day,omitempty"`
}

// ContactsSource finds the rows for a brief of localDate. Whatever it cannot
// read, it leaves out: a missing section is never a data gap.
type ContactsSource interface {
	BriefContacts(ctx context.Context, userID, localDate string) []BriefContact
}

const (
	// contactsLimit is how long the source may take. It works beside the rest
	// of the brief, so only a brief that is ready sooner waits for it.
	contactsLimit = 15 * time.Second
	// contactsGrace is for a source that is slow to notice its limit.
	contactsGrace = 3 * time.Second
)

// startContacts starts the source and returns what waits for its rows. The
// rows are no part of the snapshot, from which the model's prompt is made.
func (s *Synthesizer) startContacts(ctx context.Context, req GenerationRequest) (rows func() []BriefContact, stop func()) {
	if s.Contacts == nil {
		return func() []BriefContact { return nil }, func() {}
	}
	reading, stopReading := context.WithTimeout(ctx, contactsLimit)
	giveUp := time.NewTimer(contactsLimit + contactsGrace)
	found := make(chan []BriefContact, 1)
	go func() { found <- s.Contacts.BriefContacts(reading, req.UserID, req.LocalDate) }()
	rows = func() []BriefContact {
		// Rows that are there count, also when a slow model used up the time.
		select {
		case got := <-found:
			return got
		default:
		}
		select {
		case got := <-found:
			return got
		case <-giveUp.C:
		case <-ctx.Done():
		}
		return nil
	}
	return rows, func() {
		stopReading()
		giveUp.Stop()
	}
}
