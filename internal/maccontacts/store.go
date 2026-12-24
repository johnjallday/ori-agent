package maccontacts

import (
	"context"
	"errors"
)

// Store is the seam between this package and the contacts framework. The
// helper's darwin build implements it; everything else uses a made-up address
// book. An implementation decides nothing: it reads what it is asked for,
// afresh each time, and writes exactly what it is told.
//
// Its errors carry nothing from the address book.
type Store interface {
	// Access reports the permission. It must never cause a dialog.
	Access() Status
	// RequestAccess asks macOS, which shows its dialog when it has not asked
	// before, and waits for the answer or for ctx to end. Only the
	// request-access subcommand calls it.
	RequestAccess(ctx context.Context) error
	// Read returns the whole address book, one Card for each contact of each
	// account.
	Read() (Book, error)
	// AddNumber puts one number onto one card.
	AddNumber(card string, number Number) error
	// AddContact makes one contact with a name and one number.
	AddContact(account, given, family string, number Number) error
	// RemoveNumber takes the number that is exactly this one off a card.
	RemoveNumber(card string, number Number) error
	// RemoveContact deletes one card.
	RemoveContact(card string) error
	// OtherFields names the fields of a card, other than those Read returns,
	// that hold anything. The note cannot be read and is not among them.
	OtherFields(card string) ([]string, error)
	// History is a mark for now in the framework's history of changes.
	History() ([]byte, error)
	// ChangedSince names the cards the history holds an entry for since mark.
	// whole is false when the history does not reach back to it.
	ChangedSince(mark []byte) (cards []string, whole bool, err error)
}

var errUnsupported = errors.New("no address book can be reached here")

// UnsupportedStore is the store wherever the helper must not or cannot reach an
// address book: another platform, a build without cgo, or a server that is not
// a person's own Ori. It refuses everything.
type UnsupportedStore struct{ Reason string }

// Access implements Store.
func (s UnsupportedStore) Access() Status { return Status{Access: AccessUnsupported, Reason: s.Reason} }

// RequestAccess implements Store. It never asks.
func (UnsupportedStore) RequestAccess(context.Context) error { return nil }

// Read implements Store.
func (UnsupportedStore) Read() (Book, error) { return Book{}, errUnsupported }

// AddNumber implements Store.
func (UnsupportedStore) AddNumber(string, Number) error { return errUnsupported }

// AddContact implements Store.
func (UnsupportedStore) AddContact(string, string, string, Number) error { return errUnsupported }

// RemoveNumber implements Store.
func (UnsupportedStore) RemoveNumber(string, Number) error { return errUnsupported }

// RemoveContact implements Store.
func (UnsupportedStore) RemoveContact(string) error { return errUnsupported }

// OtherFields implements Store.
func (UnsupportedStore) OtherFields(string) ([]string, error) { return nil, errUnsupported }

// History implements Store.
func (UnsupportedStore) History() ([]byte, error) { return nil, errUnsupported }

// ChangedSince implements Store.
func (UnsupportedStore) ChangedSince([]byte) ([]string, bool, error) {
	return nil, false, errUnsupported
}
