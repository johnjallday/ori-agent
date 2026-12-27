// Package standin is a made-up address book that answers like your Mac's
// Contacts app does to Ori's contacts helper. Tests run it in their own
// process; tests/fixtures/fake-mac-contacts is the program for a demo.
package standin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// BookMark is in a made-up contact that Ori has no reason to show, so no answer,
// log line or conversation may hold it.
const BookMark = "Nobody-May-See-Quill"

// Fault is a way in which the helper does not do its work.
type Fault string

// The faults.
const (
	FaultNone    Fault = ""
	FaultCrash   Fault = "crash"   // ends before it does anything
	FaultGarbage Fault = "garbage" // answers what nobody understands
	FaultSlow    Fault = "slow"    // never answers
	FaultRead    Fault = "read"    // the address book cannot be read
	FaultRefuse  Fault = "refuse"  // takes no change
	FaultLost    Fault = "lost"    // does the work, then ends without an answer
	FaultSilent  Fault = "silent"  // says a change was taken, and it was not
	FaultBlind   Fault = "blind"   // takes a change, and cannot be read from then on
)

// Faults lists them all.
func Faults() []Fault {
	return []Fault{FaultNone, FaultCrash, FaultGarbage, FaultSlow, FaultRead, FaultRefuse, FaultLost, FaultSilent, FaultBlind}
}

// State is everything the stand-in keeps, as its file holds it.
type State struct {
	Access maccontacts.Access `json:"access"`
	// Answer is what the person answers in macOS's dialog, AnswerAfter after
	// it came up. Both may change while it is up.
	Answer      maccontacts.Access `json:"answer"`
	AnswerAfter time.Duration      `json:"answer_after"`
	Fault       Fault              `json:"fault,omitempty"`
	// Asked counts how often macOS's dialog came up.
	Asked int              `json:"asked"`
	Book  maccontacts.Book `json:"book"`
	// Fields names other fields of a card that hold something. A note is not
	// one: the helper cannot see it.
	Fields map[string][]string `json:"fields,omitempty"`
	// ReadOnly lists the accounts that take no changes.
	ReadOnly []string `json:"read_only,omitempty"`
	// Writes is every change the helper made, in order.
	Writes []string `json:"writes"`
	// Changed is the history of changes: the card of each.
	Changed []string `json:"changed,omitempty"`
	// HistoryLost means that the history starts over.
	HistoryLost bool `json:"history_lost,omitempty"`
	Next        int  `json:"next"`
}

// AddressBook is the stand-in. With a file it keeps its state there, so that
// each start of the program finds what the last one left.
type AddressBook struct {
	mu    sync.Mutex
	path  string
	state State
	runs  []string
}

// New is an address book in memory: allowed, with the made-up contacts.
func New() *AddressBook {
	return &AddressBook{state: State{Access: maccontacts.AccessAllowed, Answer: maccontacts.AccessAllowed, Book: MadeUp()}}
}

// Open is an address book in a file. first is its state when there is no file.
func Open(path string, first State) (*AddressBook, error) {
	a := &AddressBook{path: path, state: first}
	if err := a.load(); errors.Is(err, fs.ErrNotExist) {
		return a, a.save()
	} else if err != nil {
		return nil, err
	}
	return a, nil
}

// Accounts of the made-up address book.
const (
	ICloud = "account-icloud"
	OnMac  = "account-on-my-mac"
)

// MadeUp is an address book beside the stand-in Beeper's people. Of its Keep
// close six, three have a number that no contact holds: Dana Kim (in the
// account that is not the default), Omar Reyes (no contact) and Priya Nair.
func MadeUp() maccontacts.Book {
	mobile := func(value string) maccontacts.Number {
		return maccontacts.Number{Label: maccontacts.LabelMobile, Value: value}
	}
	home := func(value string) maccontacts.Number {
		return maccontacts.Number{Label: "_$!<Home>!$_", Value: value}
	}
	return maccontacts.Book{
		Accounts: []maccontacts.Account{{ID: ICloud, Name: "iCloud"}, {ID: OnMac, Name: "On My Mac"}},
		Default:  ICloud,
		Cards: []maccontacts.Card{
			{ID: "card-dana", Person: "card-dana", Account: OnMac, Given: "Dana", Family: "Kim", Numbers: []maccontacts.Number{home("(555) 555-0190")}, Birthday: &maccontacts.Birthday{Month: 3, Day: 14}},
			// One contact with a card in each account.
			{ID: "card-priya", Person: "card-priya", Account: ICloud, Given: "Priya", Family: "Nair", Birthday: &maccontacts.Birthday{Month: 11, Day: 2, Year: 1990}},
			{ID: "card-priya-mac", Person: "card-priya", Account: OnMac, Given: "Priya", Family: "Nair"},
			// Held already, written in other ways.
			{ID: "card-jun", Person: "card-jun", Account: ICloud, Given: "Jun", Family: "Park", Numbers: []maccontacts.Number{mobile("(555) 019-9143")}},
			{ID: "card-mina", Person: "card-mina", Account: ICloud, Given: "Mina", Family: "Cho", Numbers: []maccontacts.Number{mobile("+1 555.019.9144")}},
			// Two contacts of one name.
			{ID: "card-sam", Person: "card-sam", Account: ICloud, Given: "Sam", Family: "Ortega"},
			{ID: "card-sam-2", Person: "card-sam-2", Account: OnMac, Given: "Sam", Family: "Ortega", Numbers: []maccontacts.Number{home("555-555-0191")}},
			{ID: "card-nobody", Person: "card-nobody", Account: ICloud, Given: "Avery", Family: BookMark, Numbers: []maccontacts.Number{mobile("+1 555 555 0188")}},
		},
	}
}

func (a *AddressBook) load() error {
	if a.path == "" {
		return nil
	}
	data, err := os.ReadFile(a.path)
	if err != nil {
		return err
	}
	var kept State
	if err := json.Unmarshal(data, &kept); err != nil {
		return err
	}
	a.state = kept
	return nil
}

func (a *AddressBook) save() error {
	if a.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(a.state, "", "  ")
	if err != nil {
		return err
	}
	next, err := os.CreateTemp(filepath.Dir(a.path), "contacts-*")
	if err != nil {
		return err
	}
	_, err = next.Write(data)
	if err = errors.Join(err, next.Close()); err != nil {
		return err
	}
	return os.Rename(next.Name(), a.path)
}

// State is a copy of what the stand-in holds.
func (a *AddressBook) State() State {
	a.mu.Lock()
	defer a.mu.Unlock()
	_ = a.load()
	data, _ := json.Marshal(a.state)
	var out State
	_ = json.Unmarshal(data, &out)
	return out
}

// Set changes the stand-in as somebody else would, not as the helper.
func (a *AddressBook) Set(change func(*State)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.load(); err != nil {
		return err
	}
	change(&a.state)
	return a.save()
}

// Edit changes one card by hand, as in the Contacts app, and leaves its mark in
// the history. It is false when there is no such card.
func (a *AddressBook) Edit(card string, change func(*maccontacts.Card)) bool {
	found := false
	_ = a.Set(func(s *State) {
		for i := range s.Book.Cards {
			if s.Book.Cards[i].ID == card {
				change(&s.Book.Cards[i])
				s.Changed = append(s.Changed, card)
				found = true
			}
		}
	})
	return found
}

// Runs lists the subcommands the stand-in was started with.
func (a *AddressBook) Runs() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.runs)
}

var errEnded = errors.New("the stand-in ended without an answer")

// Run is one start of the program, as maccontacts.Host makes it.
func (a *AddressBook) Run(ctx context.Context, _ string, stdin []byte, args ...string) ([]byte, error) {
	a.mu.Lock()
	a.runs = append(a.runs, args[0])
	a.mu.Unlock()
	var out bytes.Buffer
	if code := a.Main(ctx, args, bytes.NewReader(stdin), &out, io.Discard); code != 0 {
		return nil, errEnded
	}
	return out.Bytes(), nil
}

// Main is the program's command line, with the fault played.
func (a *AddressBook) Main(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	switch a.State().Fault {
	case FaultCrash:
		return 3
	case FaultGarbage:
		_, _ = fmt.Fprintln(stdout, "<h1>"+BookMark+"</h1>")
		return 0
	case FaultSlow:
		<-ctx.Done()
		return 3
	case FaultLost:
		code := maccontacts.Run(ctx, args, a, stdin, io.Discard, stderr)
		// Losing one answer is enough: Ori looks again right after.
		if len(args) > 0 && (args[0] == maccontacts.CommandAdd || args[0] == maccontacts.CommandUndo) {
			_ = a.Set(func(s *State) { s.Fault = FaultNone })
		}
		return max(code, 3)
	}
	return maccontacts.Run(ctx, args, a, stdin, stdout, stderr)
}

// Access implements maccontacts.Store.
func (a *AddressBook) Access() maccontacts.Status {
	return maccontacts.Status{Access: a.State().Access}
}

// RequestAccess implements maccontacts.Store: the dialog, and its answer. How
// long the dialog stays up is read again while it is up, so a test can hold it
// up for as long as it looks, and then answer.
func (a *AddressBook) RequestAccess(ctx context.Context) error {
	if err := a.Set(func(s *State) { s.Asked++ }); err != nil {
		return err
	}
	for up := time.Now(); time.Since(up) < a.State().AnswerAfter; {
		select {
		case <-time.After(5 * time.Millisecond):
		case <-ctx.Done():
			return nil
		}
	}
	return a.Set(func(s *State) { s.Access = s.Answer })
}

var errStore = errors.New("the stand-in did not do it")

// allowed is what the framework itself does without the permission.
func (a *AddressBook) allowed() error {
	if s := a.State(); s.Access != maccontacts.AccessAllowed || s.Fault == FaultRead {
		return errStore
	}
	return nil
}

// Read implements maccontacts.Store.
func (a *AddressBook) Read() (maccontacts.Book, error) {
	if err := a.allowed(); err != nil {
		return maccontacts.Book{}, err
	}
	return a.State().Book, nil
}

// write makes one change as the helper, when the account takes it.
func (a *AddressBook) write(what, account string, change func(*State) (card string)) error {
	if err := a.allowed(); err != nil {
		return err
	}
	if s := a.State(); s.Fault == FaultRefuse || slices.Contains(s.ReadOnly, account) {
		return errStore
	} else if s.Fault == FaultSilent {
		return nil
	}
	done := false
	err := a.Set(func(s *State) {
		if card := change(s); card != "" {
			s.Writes = append(s.Writes, what+" "+card)
			s.Changed = append(s.Changed, card)
			if s.Fault == FaultBlind {
				s.Fault = FaultRead
			}
			done = true
		}
	})
	if err == nil && !done {
		return errStore
	}
	return err
}

func (a *AddressBook) accountOf(card string) string {
	for _, one := range a.State().Book.Cards {
		if one.ID == card {
			return one.Account
		}
	}
	return ""
}

func at(s *State, card string) int {
	return slices.IndexFunc(s.Book.Cards, func(c maccontacts.Card) bool { return c.ID == card })
}

// AddNumber implements maccontacts.Store.
func (a *AddressBook) AddNumber(card string, number maccontacts.Number) error {
	return a.write("add-number "+number.Value, a.accountOf(card), func(s *State) string {
		i := at(s, card)
		if i < 0 {
			return ""
		}
		s.Book.Cards[i].Numbers = append(s.Book.Cards[i].Numbers, number)
		return card
	})
}

// AddContact implements maccontacts.Store.
func (a *AddressBook) AddContact(account, given, family string, number maccontacts.Number) error {
	return a.write("add-contact "+number.Value, account, func(s *State) string {
		s.Next++
		id := "card-made-" + strconv.Itoa(s.Next)
		s.Book.Cards = append(s.Book.Cards, maccontacts.Card{ID: id, Person: id, Account: account, Given: given, Family: family, Numbers: []maccontacts.Number{number}})
		return id
	})
}

// RemoveNumber implements maccontacts.Store.
func (a *AddressBook) RemoveNumber(card string, number maccontacts.Number) error {
	return a.write("remove-number "+number.Value, a.accountOf(card), func(s *State) string {
		i := at(s, card)
		if i < 0 {
			return ""
		}
		n := slices.Index(s.Book.Cards[i].Numbers, number)
		if n < 0 {
			return ""
		}
		s.Book.Cards[i].Numbers = slices.Delete(s.Book.Cards[i].Numbers, n, n+1)
		return card
	})
}

// RemoveContact implements maccontacts.Store.
func (a *AddressBook) RemoveContact(card string) error {
	return a.write("remove-contact", a.accountOf(card), func(s *State) string {
		i := at(s, card)
		if i < 0 {
			return ""
		}
		s.Book.Cards = slices.Delete(s.Book.Cards, i, i+1)
		return card
	})
}

// OtherFields implements maccontacts.Store.
func (a *AddressBook) OtherFields(card string) ([]string, error) {
	if err := a.allowed(); err != nil {
		return nil, err
	}
	return a.State().Fields[card], nil
}

// History implements maccontacts.Store: how many changes there were.
func (a *AddressBook) History() ([]byte, error) {
	if err := a.allowed(); err != nil {
		return nil, err
	}
	return []byte(strconv.Itoa(len(a.State().Changed))), nil
}

// ChangedSince implements maccontacts.Store.
func (a *AddressBook) ChangedSince(mark []byte) ([]string, bool, error) {
	if err := a.allowed(); err != nil {
		return nil, false, err
	}
	s := a.State()
	from, err := strconv.Atoi(string(mark))
	if err != nil || s.HistoryLost || from > len(s.Changed) {
		return nil, false, nil
	}
	return s.Changed[from:], true, nil
}
