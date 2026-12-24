// Package contactchange offers changes to your Mac's Contacts app: a number of
// someone in Keep close that no contact holds. The person looks at one change at
// a time, and only their press on Add writes it.
//
// Which change it is, what it writes and whether it may be taken back are all
// decided in Ori's own code. The page names a change by a key and sends nothing
// else. Names and numbers are in the answers for a change, in memory, and in
// the vault record beside the Beeper connection: in no log, no error, no
// conversation and no model's prompt.
package contactchange

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// People is the Contacts list, and the record of changes beside it.
type People interface {
	HasConnection(ctx context.Context, userID string) bool
	People(ctx context.Context, userID string) (beeper.ContactList, error)
	CloseNumbers(ctx context.Context, userID string) ([]beeper.Reachable, error)
	ContactChanges(ctx context.Context, userID string) (vault.ContactChanges, error)
	UpdateContactChanges(ctx context.Context, userID string, change func(changes *vault.ContactChanges) bool) error
}

// AddressBook is your Mac's Contacts app through Ori's helper.
type AddressBook interface {
	Status(ctx context.Context) (maccontacts.Status, error)
	Asking() bool
	RequestAccess(ctx context.Context) (maccontacts.Status, error)
	Read(ctx context.Context) (maccontacts.Answer, error)
	Add(ctx context.Context, asked maccontacts.AddRequest) (maccontacts.Answer, error)
	Undo(ctx context.Context, wrote maccontacts.Wrote) (maccontacts.Answer, error)
}

// State is where Ori stands with the address book. Each has its own line under
// the list.
type State string

// The states. Only StateReady comes with a count.
const (
	StateNone       State = "none"       // nothing to say: not a Mac, or no connection
	StateNoHelper   State = "no_helper"  // this Ori has no helper to look with
	StateAsk        State = "ask"        // macOS was not asked yet
	StateAsking     State = "asking"     // macOS's question waits for the answer
	StateDenied     State = "denied"     // refused, or switched off
	StateRestricted State = "restricted" // not allowed by the Mac's administrator
	StateFailed     State = "failed"     // the helper gave no usable answer
	StateNumbers    State = "numbers"    // Beeper gave no numbers
	StateUnreadable State = "unreadable" // Ori's own record could not be read
	StateReady      State = "ready"
)

// Line is what the line under the list says. It names nobody.
type Line struct {
	State State `json:"state"`
	Count int   `json:"count"`
	// Undoable is how many changes Ori made that can be taken back.
	Undoable int `json:"undoable,omitempty"`
}

// Card is one change as the page shows it.
type Card struct {
	Key    string           `json:"key"`
	Kind   maccontacts.Kind `json:"kind"`
	Name   string           `json:"name"`
	Number string           `json:"number"`
	App    string           `json:"app"`
	// Account is where it is saved, or empty when macOS names nothing that a
	// person would know.
	Account string `json:"account,omitempty"`
}

// Review is the line, the changes still to decide on, and those Ori made that
// can be taken back, the newest first.
type Review struct {
	Line
	Changes []Card `json:"changes"`
	Added   []Card `json:"added"`
}

// Outcome is how a press ended.
type Outcome string

// The outcomes.
const (
	OutcomePutAway  Outcome = "put_away"
	OutcomeAdded    Outcome = "added"
	OutcomeFound    Outcome = "found" // it is there, but Ori cannot tell who wrote it
	OutcomeRemoved  Outcome = "removed"
	OutcomeChanged  Outcome = "changed"   // the address book is another by now; nothing was written
	OutcomeRefused  Outcome = "refused"   // the address book did not take it; nothing was written
	OutcomeUnclear  Outcome = "unclear"   // it may have been written
	OutcomeNoAccess Outcome = "no_access" // Ori could not look; the line says why
)

// Done is how a press ended, and what is there now.
type Done struct {
	Outcome Outcome `json:"outcome"`
	Review
}

// ErrGone is a key that stands for no change now.
var ErrGone = errors.New("contact changes: no such change now")

// mostMade is how many made changes Ori remembers.
const mostMade = 100

// Service offers and makes the changes.
type Service struct {
	people People
	book   AddressBook
	now    func() time.Time

	mu      sync.Mutex
	persons map[string]*person
}

// person is what is known of one person's address book. Only the changes to
// offer are kept of it.
type person struct {
	// working is held from a read of the address book until what it says is
	// taken in, and during a write: they never overlap.
	working sync.Mutex

	// The rest is under Service.mu.
	looks  int // looks started, and the newest taken in
	taken  int
	state  State
	found  []reachable
	offers []offer
	// counted means that found is what a look found. Until then an address
	// book alone says nothing about how many have no contact.
	counted bool
}

// reachable is someone with a number: one person even on two apps.
type reachable struct {
	maccontacts.Person
	app  string
	keys []string // of their rows
}

type offer struct {
	reachable
	key    string
	change maccontacts.Change
}

// NewService returns the service.
func NewService(people People, book AddressBook) *Service {
	return &Service{people: people, book: book, now: time.Now, persons: map[string]*person{}}
}

func (s *Service) person(userID string) *person {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.persons[userID]
	if p == nil {
		p = &person{state: StateNone}
		s.persons[userID] = p
	}
	return p
}

// Allow makes macOS ask for access. Only the person's press on Allow access
// calls it, and nothing else in Ori asks.
func (s *Service) Allow(ctx context.Context, userID string) (Line, error) {
	if !s.people.HasConnection(ctx, userID) {
		return Line{State: StateNone}, nil
	}
	status, err := s.book.RequestAccess(ctx)
	if ctx.Err() != nil {
		return Line{}, ctx.Err()
	}
	state := stateOf(status, err)
	p := s.person(userID)
	s.mu.Lock()
	p.state, p.offers = state, nil
	s.mu.Unlock()
	return Line{State: state}, nil
}

// stateOf puts a permission into the line's words. Allowed is StateReady.
func stateOf(status maccontacts.Status, err error) State {
	if err != nil {
		return StateFailed
	}
	switch status.Access {
	case maccontacts.AccessAllowed:
		return StateReady
	case maccontacts.AccessNotAsked:
		return StateAsk
	case maccontacts.AccessDenied:
		return StateDenied
	case maccontacts.AccessRestricted:
		return StateRestricted
	}
	if status.Reason == maccontacts.ReasonNotMac {
		return StateNone
	}
	return StateNoHelper
}

// Look reads the numbers and the address book, when the station opens and on
// Refresh. It never asks macOS for access.
func (s *Service) Look(ctx context.Context, userID string) (Line, error) {
	if !s.people.HasConnection(ctx, userID) {
		return Line{State: StateNone}, nil
	}
	p := s.person(userID)
	s.mu.Lock()
	p.looks++
	look := p.looks
	s.mu.Unlock()

	state := stateOf(s.book.Status(ctx))
	if state == StateAsk && s.book.Asking() {
		state = StateAsking
	}
	var found []reachable
	if state == StateReady {
		numbers, err := s.people.CloseNumbers(ctx, userID)
		if err != nil {
			state = StateNumbers
		}
		found = together(numbers)
	}
	p.working.Lock()
	defer p.working.Unlock()
	var book *maccontacts.Book
	if len(found) > 0 { // nobody with a number: nothing to look up
		answer, err := s.book.Read(ctx)
		if state = stateOf(answer.Status, err); state == StateReady {
			book = answer.Book
			if err := s.settle(ctx, userID, *book); err != nil {
				state = StateUnreadable
			}
		}
	}
	if ctx.Err() != nil {
		return Line{}, ctx.Err() // the page is gone; what failed for that says nothing
	}
	s.mu.Lock()
	if look > p.taken {
		p.taken, p.state, p.found, p.counted = look, state, found, state == StateReady
		p.offer(book)
	}
	s.mu.Unlock()
	return s.Line(ctx, userID), nil
}

// together makes one person of the rows that have the same number.
func together(numbers []beeper.Reachable) []reachable {
	var out []reachable
	for _, one := range numbers {
		at := slices.IndexFunc(out, func(r reachable) bool { return r.Number == one.Number })
		if at < 0 {
			at = len(out)
			out = append(out, reachable{Person: maccontacts.Person{Number: one.Number}, app: one.App})
		}
		out[at].keys = append(out[at].keys, one.Key)
		for _, name := range one.Names {
			if !slices.Contains(out[at].Names, name) {
				out[at].Names = append(out[at].Names, name)
			}
		}
	}
	return out
}

func refOf(change maccontacts.Change) vault.ContactChangeRef {
	return vault.ContactChangeRef{Kind: string(change.Kind), Card: change.Card, Number: change.Number}
}

// offer works out what to offer from the address book as it is now; nil is one
// that was not read. A change that was offered before keeps its key.
// Service.mu is held.
func (p *person) offer(book *maccontacts.Book) {
	before := p.offers
	p.offers = nil
	if book == nil {
		return
	}
	for _, one := range p.found {
		change, ok := book.Propose(one.Person)
		if !ok {
			continue
		}
		key := uuid.NewString()
		for _, old := range before {
			if refOf(old.change) == refOf(change) {
				key = old.key
			}
		}
		p.offers = append(p.offers, offer{reachable: one, key: key, change: change})
	}
}

// open returns the changes to decide on now: those of people who are still in
// Keep close, without what was put away.
func (s *Service) open(ctx context.Context, userID string) ([]offer, vault.ContactChanges, State) {
	p := s.person(userID)
	s.mu.Lock()
	state, offers := p.state, slices.Clone(p.offers)
	s.mu.Unlock()
	list, err := s.people.People(ctx, userID)
	if err != nil {
		return nil, vault.ContactChanges{}, StateUnreadable
	}
	kept, err := s.people.ContactChanges(ctx, userID)
	if err != nil {
		return nil, vault.ContactChanges{}, StateUnreadable
	}
	if list.ReadAt == nil { // disconnected meanwhile
		return nil, kept, StateNone
	}
	place := map[string]int{}
	for i, row := range list.Close {
		place[row.Key] = i
	}
	offers = slices.DeleteFunc(offers, func(o offer) bool {
		gone := func(key string) bool { _, there := place[key]; return !there }
		return slices.ContainsFunc(o.keys, gone) || slices.Contains(kept.NotNow, refOf(o.change))
	})
	// In the order of the list on the page.
	slices.SortStableFunc(offers, func(a, b offer) int { return place[a.keys[0]] - place[b.keys[0]] })
	return offers, kept, state
}

// Line is the line as of the last look. It starts no helper.
func (s *Service) Line(ctx context.Context, userID string) Line {
	return s.Review(ctx, userID).Line
}

// Review is the changes as of the last look or press. It starts no helper.
func (s *Service) Review(ctx context.Context, userID string) Review {
	offers, kept, state := s.open(ctx, userID)
	review := Review{Line: Line{State: state}, Changes: []Card{}, Added: []Card{}}
	if state == StateReady {
		for _, o := range offers {
			review.Changes = append(review.Changes, cardOf(o.key, o.change, o.app))
		}
	}
	for _, made := range slices.Backward(kept.Made) {
		if change, ok := changeOf(made); ok && made.State == vault.ContactChangeAdded {
			review.Added = append(review.Added, cardOf(made.Key, change, made.App))
		}
	}
	review.Count, review.Undoable = len(review.Changes), len(review.Added)
	return review
}

func cardOf(key string, change maccontacts.Change, app string) Card {
	return Card{Key: key, Kind: change.Kind, Name: change.Name, Number: change.Number, App: app, Account: accountName(change.AccountName)}
}

// accountName is an account's name when a person would know it by that. What
// macOS reports was not measured. "Card" and the like are the names servers
// give their address books, and nobody chose them.
func accountName(reported string) string {
	name := strings.TrimSpace(reported)
	switch strings.ToLower(name) {
	case "card", "contacts", "contact", "address book", "addressbook", "default":
		return ""
	}
	if strings.Contains(name, "://") || uuid.Validate(name) == nil {
		return ""
	}
	return name
}

// NotNow puts one change away. It is not offered again.
func (s *Service) NotNow(ctx context.Context, userID, key string) (Done, error) {
	offers, _, _ := s.open(ctx, userID)
	at := slices.IndexFunc(offers, func(o offer) bool { return o.key == key })
	if at < 0 {
		return Done{}, ErrGone
	}
	err := s.people.UpdateContactChanges(ctx, userID, func(kept *vault.ContactChanges) bool {
		ref := refOf(offers[at].change)
		if slices.Contains(kept.NotNow, ref) {
			return false
		}
		kept.NotNow = append(kept.NotNow, ref)
		return true
	})
	if err != nil {
		return Done{}, err
	}
	return Done{Outcome: OutcomePutAway, Review: s.Review(ctx, userID)}, nil
}

// Birthday is a contact's name and birthday. Year is zero when the contact has
// none.
type Birthday struct {
	Name string
	maccontacts.Birthday
}

// Birthdays reads the birthdays in the address book, for Ori's own code. No
// route gives them out. Without access the error is ErrNoAccess.
func (s *Service) Birthdays(ctx context.Context) ([]Birthday, error) {
	answer, err := s.book.Read(ctx)
	if err != nil {
		return nil, err
	}
	if stateOf(answer.Status, nil) != StateReady {
		return nil, ErrNoAccess
	}
	var out []Birthday
	seen := map[string]bool{}
	for _, card := range answer.Book.Cards {
		if card.Birthday == nil || card.Birthday.Month == 0 || card.Birthday.Day == 0 || seen[card.Person] {
			continue
		}
		seen[card.Person] = true
		out = append(out, Birthday{Name: card.Name(), Birthday: *card.Birthday})
	}
	return out, nil
}

// ErrNoAccess means that Ori may not look in the address book.
var ErrNoAccess = errors.New("contact changes: no access to the address book")
