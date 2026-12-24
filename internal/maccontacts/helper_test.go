package maccontacts_test

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-mac-contacts/standin"
)

const (
	danasNumber = "+15555550142"
	omarsNumber = "+15555550145"
)

// run is one start of the helper.
func run(t *testing.T, book *standin.AddressBook, input any, args ...string) maccontacts.Answer {
	t.Helper()
	stdin, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	var out, problems bytes.Buffer
	if code := maccontacts.Run(t.Context(), args, book, bytes.NewReader(stdin), &out, &problems); code != 0 {
		t.Fatalf("exit %d: %s", code, problems.String())
	}
	var answer maccontacts.Answer
	if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	return answer
}

func asked(t *testing.T, book *standin.AddressBook, name, number string) maccontacts.AddRequest {
	t.Helper()
	person := maccontacts.Person{Names: []string{name}, Number: number}
	change, ok := book.State().Book.Propose(person)
	if !ok {
		t.Fatalf("nothing to add for %s", name)
	}
	return maccontacts.AddRequest{Person: person, Change: change}
}

func TestOnlyRequestAccessAsks(t *testing.T) {
	for _, access := range []maccontacts.Access{maccontacts.AccessNotAsked, maccontacts.AccessDenied, maccontacts.AccessRestricted} {
		book := standin.New()
		add := asked(t, book, "Dana Kim", danasNumber)
		before := book.State().Book
		_ = book.Set(func(s *standin.State) { s.Access = access })
		for _, command := range []string{maccontacts.CommandStatus, maccontacts.CommandRead, maccontacts.CommandAdd, maccontacts.CommandUndo} {
			answer := run(t, book, add, command)
			if answer.Status.Access != access || answer.Book != nil || answer.Outcome != "" {
				t.Errorf("%s while %s: %s, a book: %v, %s", command, access, answer.Status.Access, answer.Book != nil, answer.Outcome)
			}
		}
		state := book.State()
		if state.Asked != 0 || len(state.Writes) != 0 || !reflect.DeepEqual(state.Book, before) {
			t.Errorf("while %s: asked %d times, wrote %d times", access, state.Asked, len(state.Writes))
		}
		answer := run(t, book, nil, maccontacts.CommandRequestAccess)
		want := access
		if access == maccontacts.AccessNotAsked {
			want = maccontacts.AccessAllowed
		}
		if answer.Status.Access != want || (book.State().Asked == 1) != (access == maccontacts.AccessNotAsked) {
			t.Errorf("asking while %s: %s, %d dialogs", access, answer.Status.Access, book.State().Asked)
		}
	}
}

func TestRequestAccessWithoutAnAnswer(t *testing.T) {
	book := standin.New()
	_ = book.Set(func(s *standin.State) { s.Access, s.AnswerAfter = maccontacts.AccessNotAsked, time.Minute })
	if got := run(t, book, nil, maccontacts.CommandRequestAccess, "-timeout", "5ms").Status.Access; got != maccontacts.AccessNotAsked {
		t.Fatalf("access is %s", got)
	}
}

func TestReadHasBirthdays(t *testing.T) {
	answer := run(t, standin.New(), nil, maccontacts.CommandRead)
	born := map[string]maccontacts.Birthday{}
	for _, card := range answer.Book.Cards {
		if card.Birthday != nil {
			born[card.Name()] = *card.Birthday
		}
	}
	want := map[string]maccontacts.Birthday{"Dana Kim": {Month: 3, Day: 14}, "Priya Nair": {Month: 11, Day: 2, Year: 1990}}
	if !reflect.DeepEqual(born, want) {
		t.Fatalf("birthdays: %v", born)
	}
}

// Each change is there after Add and the address book is as it was after Undo.
func TestAddAndUndo(t *testing.T) {
	for _, c := range []struct {
		name, number string
		writes       []string
	}{
		{"Dana Kim", danasNumber, []string{"add-number +15555550142 card-dana", "remove-number +15555550142 card-dana"}},
		{"Omar Reyes", omarsNumber, []string{"add-contact +15555550145 card-made-1", "remove-contact card-made-1"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			book := standin.New()
			before := book.State().Book
			request := asked(t, book, c.name, c.number)
			added := run(t, book, request, maccontacts.CommandAdd)
			if added.Outcome != maccontacts.OutcomeAdded || added.Wrote == nil {
				t.Fatalf("add: %s", added.Outcome)
			}
			if _, more := added.Book.Propose(request.Person); more {
				t.Error("it is still offered after it was added")
			}
			// The same request again adds nothing more.
			if again := run(t, book, request, maccontacts.CommandAdd); again.Outcome != maccontacts.OutcomeChanged || len(book.State().Writes) != 1 {
				t.Errorf("again: %s, %q", again.Outcome, book.State().Writes)
			}
			if undone := run(t, book, added.Wrote, maccontacts.CommandUndo); undone.Outcome != maccontacts.OutcomeRemoved {
				t.Fatalf("undo: %s", undone.Outcome)
			}
			if again := run(t, book, added.Wrote, maccontacts.CommandUndo); again.Outcome != maccontacts.OutcomeChanged {
				t.Errorf("undo again: %s", again.Outcome)
			}
			state := book.State()
			if !reflect.DeepEqual(state.Book, before) {
				t.Error("the address book is not as it was")
			}
			if !slices.Equal(state.Writes, c.writes) {
				t.Errorf("writes: %q", state.Writes)
			}
		})
	}
}

// What changed between the card and the press: nothing is written.
func TestAddLooksAgain(t *testing.T) {
	for name, meanwhile := range map[string]func(*standin.AddressBook){
		"the number came by hand": func(b *standin.AddressBook) {
			b.Edit("card-dana", func(c *maccontacts.Card) { c.Numbers = append(c.Numbers, maccontacts.Number{Value: "555-555-0142"}) })
		},
		"the contact was renamed": func(b *standin.AddressBook) { b.Edit("card-dana", func(c *maccontacts.Card) { c.Family = "Whitlock" }) },
		"the contact is gone": func(b *standin.AddressBook) {
			_ = b.Set(func(s *standin.State) { s.Book.Cards = s.Book.Cards[1:] })
		},
		"a second contact of the name": func(b *standin.AddressBook) {
			_ = b.Set(func(s *standin.State) {
				s.Book.Cards = append(s.Book.Cards, maccontacts.Card{ID: "x", Person: "x", Account: standin.ICloud, Given: "Dana", Family: "Kim"})
			})
		},
		"the account has another name": func(b *standin.AddressBook) {
			_ = b.Set(func(s *standin.State) { s.Book.Accounts[1].Name = "Work" })
		},
	} {
		t.Run(name, func(t *testing.T) {
			book := standin.New()
			request := asked(t, book, "Dana Kim", danasNumber)
			meanwhile(book)
			answer := run(t, book, request, maccontacts.CommandAdd)
			if answer.Outcome != maccontacts.OutcomeChanged || answer.Book == nil || len(book.State().Writes) != 0 {
				t.Fatalf("%s, writes %q", answer.Outcome, book.State().Writes)
			}
		})
	}
	// There is a contact of the name now, so no second one is made.
	book := standin.New()
	request := asked(t, book, "Omar Reyes", omarsNumber)
	_ = book.Set(func(s *standin.State) {
		s.Book.Cards = append(s.Book.Cards, maccontacts.Card{ID: "x", Person: "x", Account: standin.ICloud, Given: "Omar", Family: "Reyes"})
	})
	if answer := run(t, book, request, maccontacts.CommandAdd); answer.Outcome != maccontacts.OutcomeChanged || len(book.State().Writes) != 0 {
		t.Fatalf("%s, writes %q", answer.Outcome, book.State().Writes)
	}
}

func TestUndoLeavesWhatChanged(t *testing.T) {
	const made = "card-made-1"
	type change = func(*maccontacts.Card)
	edit := func(card string, by change) func(*standin.AddressBook) {
		return func(b *standin.AddressBook) { b.Edit(card, by) }
	}
	cases := map[string]struct {
		person, number string
		meanwhile      func(*standin.AddressBook)
		want           maccontacts.Outcome
	}{
		"the number was changed":  {"Dana Kim", danasNumber, edit("card-dana", func(c *maccontacts.Card) { c.Numbers[1].Value = "+15555550149" }), maccontacts.OutcomeChanged},
		"its label was changed":   {"Dana Kim", danasNumber, edit("card-dana", func(c *maccontacts.Card) { c.Numbers[1].Label = "work" }), maccontacts.OutcomeChanged},
		"another number came":     {"Dana Kim", danasNumber, edit("card-dana", func(c *maccontacts.Card) { c.Numbers = append(c.Numbers, maccontacts.Number{Value: "1"}) }), maccontacts.OutcomeRemoved},
		"the contact was renamed": {"Dana Kim", danasNumber, edit("card-dana", func(c *maccontacts.Card) { c.Given = "D" }), maccontacts.OutcomeRemoved},
		"made: another number":    {"Omar Reyes", omarsNumber, edit(made, func(c *maccontacts.Card) { c.Numbers = append(c.Numbers, maccontacts.Number{Value: "1"}) }), maccontacts.OutcomeChanged},
		"made: renamed":           {"Omar Reyes", omarsNumber, edit(made, func(c *maccontacts.Card) { c.Family = "R" }), maccontacts.OutcomeChanged},
		"made: a birthday":        {"Omar Reyes", omarsNumber, edit(made, func(c *maccontacts.Card) { c.Birthday = &maccontacts.Birthday{Month: 1, Day: 1} }), maccontacts.OutcomeChanged},
		"made: a note":            {"Omar Reyes", omarsNumber, edit(made, func(*maccontacts.Card) {}), maccontacts.OutcomeChanged},
		"made: somebody else's":   {"Omar Reyes", omarsNumber, edit("card-dana", func(c *maccontacts.Card) { c.Given = "D" }), maccontacts.OutcomeRemoved},
		"made: an address": {"Omar Reyes", omarsNumber, func(b *standin.AddressBook) {
			_ = b.Set(func(s *standin.State) { s.Fields = map[string][]string{made: {"postalAddresses"}} })
		}, maccontacts.OutcomeChanged},
		"made: the history starts over": {"Omar Reyes", omarsNumber, func(b *standin.AddressBook) {
			_ = b.Set(func(s *standin.State) { s.HistoryLost = true })
		}, maccontacts.OutcomeChanged},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			book := standin.New()
			wrote := run(t, book, asked(t, book, c.person, c.number), maccontacts.CommandAdd).Wrote
			c.meanwhile(book)
			before := book.State()
			answer := run(t, book, wrote, maccontacts.CommandUndo)
			if answer.Outcome != c.want {
				t.Fatalf("undo: %s", answer.Outcome)
			}
			if c.want == maccontacts.OutcomeChanged && !reflect.DeepEqual(book.State(), before) {
				t.Fatal("something was changed")
			}
		})
	}
}

func TestAWriteThatDoesNotTake(t *testing.T) {
	for fault, want := range map[standin.Fault]maccontacts.Outcome{standin.FaultRefuse: maccontacts.OutcomeRefused, standin.FaultSilent: maccontacts.OutcomeUnclear} {
		book := standin.New()
		request := asked(t, book, "Dana Kim", danasNumber)
		_ = book.Set(func(s *standin.State) { s.Fault = fault })
		if got := run(t, book, request, maccontacts.CommandAdd).Outcome; got != want {
			t.Errorf("add with %s: %s", fault, got)
		}
		_ = book.Set(func(s *standin.State) { s.Fault = standin.FaultNone })
		wrote := run(t, book, request, maccontacts.CommandAdd).Wrote
		_ = book.Set(func(s *standin.State) { s.Fault = fault })
		if got := run(t, book, wrote, maccontacts.CommandUndo).Outcome; got != want {
			t.Errorf("undo with %s: %s", fault, got)
		}
	}
}

// Nothing of a request or of the address book is in what the helper says when
// it fails.
func TestRunSaysNothingPrivateWhenItFails(t *testing.T) {
	book := standin.New()
	for _, c := range [][]string{{maccontacts.CommandAdd}, {maccontacts.CommandUndo}, {}, {"list"}, {maccontacts.CommandRequestAccess, "Dana"}} {
		var out, problems bytes.Buffer
		code := maccontacts.Run(context.Background(), c, book, strings.NewReader(`{"person":"Dana Kim +15555550142"}`), &out, &problems)
		if (len(c) == 0 || c[0] != maccontacts.CommandRequestAccess) && code == 0 {
			t.Errorf("%q: no failure", c)
		}
		if text := out.String() + problems.String(); strings.Contains(text, "Dana") || strings.Contains(text, "0142") {
			t.Errorf("%q says %q", c, text)
		}
	}
	if len(book.State().Writes) != 0 {
		t.Error("a request that cannot be read wrote something")
	}
}
