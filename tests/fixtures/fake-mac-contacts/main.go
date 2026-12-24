// Command fake-mac-contacts stands in for ori-contacts-helper with a made-up
// address book, so the Contacts station's changes can be driven in a demo
// without your Mac's Contacts app. scripts/demo-mac-contacts.sh builds it and
// says how to name it to a demo server. It asks macOS for nothing.
//
// Its state is in a file, FAKE_MAC_CONTACTS_STATE, or beside the program. When
// there is none, the first start takes these from the environment:
//
//	FAKE_MAC_CONTACTS_ACCESS        not_asked (default), allowed, denied, restricted
//	FAKE_MAC_CONTACTS_ANSWER        the answer in the dialog: allowed (default) or denied
//	FAKE_MAC_CONTACTS_ANSWER_AFTER  how long the answer takes, such as 4s
//	FAKE_MAC_CONTACTS_FAULT         crash, garbage, slow, read, refuse, lost or silent
//
// Beside the helper's own subcommands it takes these, also while a server runs:
//
//	show                            everything it holds, with every write
//	set-access <access>
//	set-answer <access> [after]
//	set-fault <fault | none>
//	set-read-only <account | none>
//	number <card> <number>          put a number on a card, by hand
//	birthday <card> <days | none>   a birthday that many days from today
//	note <card>                     write a note on a card, by hand
//	delete <card>                   delete a card, by hand
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"syscall"
	"time"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/tests/fixtures/fake-mac-contacts/standin"
)

func main() {
	os.Exit(run())
}

func run() int {
	path := os.Getenv("FAKE_MAC_CONTACTS_STATE")
	if path == "" {
		self, err := os.Executable()
		if err != nil {
			return fail(err)
		}
		path = self + ".state.json"
	}
	first := standin.State{
		Access: maccontacts.Access(or(os.Getenv("FAKE_MAC_CONTACTS_ACCESS"), string(maccontacts.AccessNotAsked))),
		Answer: maccontacts.Access(or(os.Getenv("FAKE_MAC_CONTACTS_ANSWER"), string(maccontacts.AccessAllowed))),
		Fault:  standin.Fault(os.Getenv("FAKE_MAC_CONTACTS_FAULT")),
		Book:   standin.MadeUp(),
		Writes: []string{},
	}
	if after := os.Getenv("FAKE_MAC_CONTACTS_ANSWER_AFTER"); after != "" {
		var err error
		if first.AnswerAfter, err = time.ParseDuration(after); err != nil {
			return fail(err)
		}
	}
	book, err := standin.Open(path, first)
	if err != nil {
		return fail(err)
	}
	args := os.Args[1:]
	if len(args) > 0 {
		if handled, err := control(book, args); err != nil {
			return fail(err)
		} else if handled {
			return 0
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return book.Main(ctx, args, os.Stdin, os.Stdout, os.Stderr)
}

func control(book *standin.AddressBook, args []string) (bool, error) {
	arg := func(i int) string {
		if i < len(args) {
			return args[i]
		}
		return ""
	}
	none := func(value string) string {
		if value == "none" {
			return ""
		}
		return value
	}
	edit := func(change func(*maccontacts.Card)) (bool, error) {
		if !book.Edit(arg(1), change) {
			return true, fmt.Errorf("there is no card %q", arg(1))
		}
		return true, nil
	}
	switch args[0] {
	case "show":
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		return true, encoder.Encode(book.State())
	case "set-access":
		return true, book.Set(func(s *standin.State) { s.Access = maccontacts.Access(arg(1)) })
	case "set-answer":
		after, err := time.ParseDuration(or(arg(2), "0s"))
		if err != nil {
			return true, err
		}
		return true, book.Set(func(s *standin.State) { s.Answer, s.AnswerAfter = maccontacts.Access(arg(1)), after })
	case "set-fault":
		fault := standin.Fault(none(arg(1)))
		if !slices.Contains(standin.Faults(), fault) {
			return true, fmt.Errorf("the faults are %q", standin.Faults())
		}
		return true, book.Set(func(s *standin.State) { s.Fault = fault })
	case "set-read-only":
		return true, book.Set(func(s *standin.State) {
			s.ReadOnly = nil
			if account := none(arg(1)); account != "" {
				s.ReadOnly = []string{account}
			}
		})
	case "number":
		return edit(func(c *maccontacts.Card) {
			c.Numbers = append(c.Numbers, maccontacts.Number{Label: maccontacts.LabelMobile, Value: arg(2)})
		})
	case "birthday":
		var born *maccontacts.Birthday
		if arg(2) != "none" {
			days, err := strconv.Atoi(arg(2))
			if err != nil {
				return true, err
			}
			day := time.Now().AddDate(0, 0, days)
			born = &maccontacts.Birthday{Month: int(day.Month()), Day: day.Day(), Year: 1990}
		}
		return edit(func(c *maccontacts.Card) { c.Birthday = born })
	case "note":
		// The helper cannot see a note. Only the history shows that one came.
		return edit(func(*maccontacts.Card) {})
	case "delete":
		found := false
		err := book.Set(func(s *standin.State) {
			before := len(s.Book.Cards)
			s.Book.Cards = slices.DeleteFunc(s.Book.Cards, func(c maccontacts.Card) bool { return c.ID == arg(1) })
			found = len(s.Book.Cards) < before
			s.Changed = append(s.Changed, arg(1))
		})
		if err == nil && !found {
			err = fmt.Errorf("there is no card %q", arg(1))
		}
		return true, err
	}
	return false, nil
}

func or(value, otherwise string) string {
	if value == "" {
		return otherwise
	}
	return value
}

func fail(err error) int {
	_, _ = fmt.Fprintln(os.Stderr, "fake-mac-contacts:", err)
	return 1
}
