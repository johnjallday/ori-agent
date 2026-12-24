package maccontacts

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/personname"
)

// DefaultRequestTimeout is how long request-access waits for the person to
// answer the macOS dialog before it reports the state as it is.
const DefaultRequestTimeout = 5 * time.Minute

// maxRequestBytes bounds what add and undo read from standard input.
const maxRequestBytes = 1 << 20

var errBadRequest = errors.New("the request could not be read")

// Run is the helper's whole command line, shared by the real helper and the
// demo stand-in:
//
//	status                         the permission; never asks
//	request-access [-timeout 5m]   ask macOS; the permission after
//	read                           the address book, when it is allowed
//	add                            write the AddRequest on standard input, once
//	undo                           take back the Wrote on standard input
//
// It returns the process exit code. Only the Answer goes to stdout; stderr gets
// lines that hold nothing from the address book or the request.
func Run(ctx context.Context, args []string, store Store, stdin io.Reader, stdout, stderr io.Writer) int {
	answer, err := answerTo(ctx, args, store, stdin)
	if errors.Is(err, flag.ErrHelp) {
		_, _ = fmt.Fprintf(stderr, "usage: %s <%s | %s [-timeout 5m] | %s | %s | %s>\n", HelperBinaryName, CommandStatus, CommandRequestAccess, CommandRead, CommandAdd, CommandUndo)
		return 2
	}
	if err == nil {
		err = json.NewEncoder(stdout).Encode(answer)
	}
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "%s: %v\n", HelperBinaryName, err)
		return 1
	}
	return 0
}

func answerTo(ctx context.Context, args []string, store Store, stdin io.Reader) (Answer, error) {
	if len(args) == 0 {
		return Answer{}, flag.ErrHelp
	}
	switch args[0] {
	case CommandStatus:
		return Answer{Status: store.Access()}, nil
	case CommandRequestAccess:
		flags := flag.NewFlagSet(CommandRequestAccess, flag.ContinueOnError)
		flags.SetOutput(io.Discard)
		timeout := flags.Duration("timeout", DefaultRequestTimeout, "")
		if flags.Parse(args[1:]) != nil {
			return Answer{}, flag.ErrHelp
		}
		if store.Access().Access != AccessNotAsked {
			return Answer{Status: store.Access()}, nil
		}
		ctx, cancel := context.WithTimeout(ctx, *timeout)
		defer cancel()
		// No answer in time is no failure: the state is still "not asked".
		if err := store.RequestAccess(ctx); err != nil && ctx.Err() == nil {
			return Answer{}, err
		}
		return Answer{Status: store.Access()}, nil
	case CommandRead, CommandAdd, CommandUndo:
	default:
		return Answer{}, flag.ErrHelp
	}

	answer := Answer{Status: store.Access()}
	if answer.Status.Access != AccessAllowed {
		return answer, nil
	}
	var err error
	switch args[0] {
	case CommandRead:
		var book Book
		if book, err = store.Read(); err == nil {
			answer.Book = &book
		}
	case CommandAdd:
		var asked AddRequest
		if decode(stdin, &asked) != nil {
			return Answer{}, errBadRequest
		}
		err = add(store, asked, &answer)
	case CommandUndo:
		var wrote Wrote
		if decode(stdin, &wrote) != nil {
			return Answer{}, errBadRequest
		}
		err = undo(store, wrote, &answer)
	}
	return answer, err
}

func decode(from io.Reader, into any) error {
	decoder := json.NewDecoder(io.LimitReader(from, maxRequestBytes))
	decoder.DisallowUnknownFields()
	return decoder.Decode(into)
}

// add writes one change, after it has read again that the change is still what
// the address book calls for. An error means that nothing was written.
func add(store Store, asked AddRequest, answer *Answer) error {
	before, err := store.Read()
	if err != nil {
		return err
	}
	answer.Book = &before
	now, ok := before.Propose(asked.Person)
	if !ok || now != asked.Change {
		answer.Outcome = OutcomeChanged
		return nil
	}
	number := Number{Label: now.Label, Value: now.Number}
	if now.Kind == KindNumber {
		err = store.AddNumber(now.Card, number)
	} else {
		given, family := personname.Split(now.Name)
		err = store.AddContact(now.Account, given, family, number)
	}
	var history []byte
	if now.Kind == KindContact {
		// Before the read below, so that nothing falls between the two.
		history, _ = store.History()
	}
	after, readErr := store.Read()
	if readErr != nil {
		answer.Book, answer.Outcome = nil, OutcomeUnclear
		return nil
	}
	answer.Book = &after
	wrote, there := after.Added(&before, now)
	switch {
	case there:
		wrote.History = history
		answer.Outcome, answer.Wrote = OutcomeAdded, &wrote
	case err != nil && !after.holds(now.Number):
		answer.Outcome = OutcomeRefused
	default:
		answer.Outcome = OutcomeUnclear
	}
	return nil
}

// undo takes back what add wrote, when it is still as it was written. An error
// means that nothing was removed.
func undo(store Store, wrote Wrote, answer *Answer) error {
	before, err := store.Read()
	if err != nil {
		return err
	}
	answer.Book = &before
	untouched := before.Holds(wrote)
	if untouched && wrote.Kind == KindContact {
		if untouched, err = onlyOurs(store, wrote); err != nil {
			return err
		}
	}
	if !untouched {
		answer.Outcome = OutcomeChanged
		return nil
	}
	switch wrote.Kind {
	case KindNumber:
		err = store.RemoveNumber(wrote.Card, wrote.Number)
	case KindContact:
		err = store.RemoveContact(wrote.Card)
	default:
		return errBadRequest
	}
	after, readErr := store.Read()
	if readErr != nil {
		answer.Book, answer.Outcome = nil, OutcomeUnclear
		return nil
	}
	answer.Book = &after
	switch {
	case after.Gone(wrote):
		answer.Outcome = OutcomeRemoved
	case err != nil:
		answer.Outcome = OutcomeRefused
	default:
		answer.Outcome = OutcomeUnclear
	}
	return nil
}

// Gone reports whether what was written is not there any more.
func (b Book) Gone(w Wrote) bool {
	card, ok := b.card(w.Card)
	return !ok || (w.Kind == KindNumber && !slices.Contains(card.Numbers, w.Number))
}

// onlyOurs holds when nothing was added to a contact Ori made. The fields that
// can be read are looked at. The note cannot be, so the history of changes must
// show that nothing happened to the contact. What it cannot show counts as
// changed.
func onlyOurs(store Store, wrote Wrote) (bool, error) {
	fields, err := store.OtherFields(wrote.Card)
	if err != nil || len(fields) > 0 || len(wrote.History) == 0 {
		return false, err
	}
	changed, whole, err := store.ChangedSince(wrote.History)
	if err != nil {
		return false, nil
	}
	return whole && !slices.Contains(changed, wrote.Card), nil
}
