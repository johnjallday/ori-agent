package vault

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// RecordTypeContactChanges is an Ori-owned record beside the Beeper connection:
// the changes to the address book that the person put away, and those Ori made.
// It is the only place where Ori keeps a phone number. It goes with the
// connection when that is forgotten.
const RecordTypeContactChanges = "contact_changes"

const contactChangesTagPrefix = "contact-changes:"

// ContactChanges is the decrypted record.
type ContactChanges struct {
	NotNow []ContactChangeRef `json:"not_now,omitempty"`
	Made   []ContactChange    `json:"made,omitempty"`
}

// ContactChangeRef says which change it is: this number, for this card or for a
// new contact.
type ContactChangeRef struct {
	Kind   string `json:"kind"`
	Card   string `json:"card,omitempty"`
	Number string `json:"number"`
}

// String keeps the number out of anything that prints a ContactChangeRef.
func (ContactChangeRef) String() string { return "a contact change" }

// GoString does the same for %#v.
func (ContactChangeRef) GoString() string { return "a contact change" }

// ContactChangeState is how far a change got.
type ContactChangeState string

// The states of a change the person pressed Add on.
const (
	// ContactChangeWriting is kept before anything is written. Found later, it
	// means that nobody knows whether it was.
	ContactChangeWriting ContactChangeState = "writing"
	// ContactChangeUnclear is one the person was told about as unclear.
	ContactChangeUnclear ContactChangeState = "unclear"
	ContactChangeAdded   ContactChangeState = "added"
	// ContactChangeKept is an added change that Undo left alone, because it was
	// changed since.
	ContactChangeKept    ContactChangeState = "kept"
	ContactChangeRemoved ContactChangeState = "removed"
)

// ContactChange is one change the person pressed Add on.
type ContactChange struct {
	Key   string             `json:"key"`
	State ContactChangeState `json:"state"`
	At    time.Time          `json:"at"`
	// Change is what the card showed, and Wrote what an undo needs, both in the
	// words of internal/maccontacts.
	Change json.RawMessage `json:"change"`
	Wrote  json.RawMessage `json:"wrote,omitempty"`
	App    string          `json:"app,omitempty"`
}

// String keeps names and numbers out of anything that prints a ContactChange.
func (ContactChange) String() string { return "a contact change" }

// GoString does the same for %#v.
func (ContactChange) GoString() string { return "a contact change" }

func contactChangesTag(userID string) string {
	return contactChangesTagPrefix + strings.ToLower(strings.TrimSpace(userID))
}

func (s *Store) contactChangesRows(ctx context.Context, userID string) ([]beeperRow, error) {
	return s.beeperRows(ctx, RecordTypeContactChanges, contactChangesTag(userID))
}

// ReadContactChanges returns userID's record. It is empty when nothing was kept.
func (s *Store) ReadContactChanges(ctx context.Context, userID string) (ContactChanges, error) {
	changes, _, err := s.readContactChanges(ctx, userID)
	return changes, err
}

func (s *Store) readContactChanges(ctx context.Context, userID string) (changes ContactChanges, recordID string, err error) {
	rows, err := s.contactChangesRows(ctx, userID)
	if err != nil {
		return ContactChanges{}, "", err
	}
	for _, row := range rows {
		if row.locked {
			return ContactChanges{}, "", ErrVaultLocked
		}
		record, err := s.GetRecord(ctx, row.recordID, AccessContext{})
		if errors.Is(err, ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return ContactChanges{}, "", err
		}
		if json.Unmarshal(record.Payload, &changes) != nil {
			return ContactChanges{}, "", ErrMalformedRecord
		}
		return changes, row.recordID, nil
	}
	return ContactChanges{}, "", nil
}

// UpdateContactChanges changes userID's record. A change that returns false
// leaves it alone. The record is kept only beside a connection and in the same
// vault: without a connection the answer is ErrRecordNotFound.
func (s *Store) UpdateContactChanges(ctx context.Context, userID string, change func(changes *ContactChanges) bool) error {
	vaultID, err := s.beeperLoginVault(ctx, userID)
	if err != nil {
		return err
	}
	changes, recordID, err := s.readContactChanges(ctx, userID)
	if err != nil || !change(&changes) {
		return err
	}
	if recordID == "" {
		return s.createContactChanges(ctx, vaultID, userID, changes)
	}
	data, err := json.Marshal(changes)
	if err != nil {
		return fmt.Errorf("marshal contact changes: %w", err)
	}
	payload := json.RawMessage(data)
	_, err = s.UpdateRecord(ctx, recordID, RecordUpdate{Payload: &payload}, AccessContext{})
	return err
}

// beeperLoginVault is the open vault that userID's connection is in.
func (s *Store) beeperLoginVault(ctx context.Context, userID string) (string, error) {
	logins, err := s.beeperLoginRows(ctx, userID)
	if err != nil {
		return "", err
	}
	for _, login := range logins {
		if !login.locked {
			return login.vaultID, nil
		}
	}
	if len(logins) > 0 {
		return "", ErrVaultLocked
	}
	return "", ErrRecordNotFound
}

// moveContactChanges takes the record to the vault its connection goes to, as
// moveBeeperPeople does with the list.
func (s *Store) moveContactChanges(ctx context.Context, vaultID, userID string) error {
	rows, err := s.contactChangesRows(ctx, userID)
	if err != nil || len(rows) == 0 {
		return err
	}
	changes, recordID, err := s.readContactChanges(ctx, userID)
	switch {
	case errors.Is(err, ErrVaultLocked), errors.Is(err, ErrMalformedRecord):
	case err != nil:
		return err
	default:
		for _, row := range rows {
			if row.recordID == recordID && row.vaultID == vaultID {
				return nil
			}
		}
		if err := s.createContactChanges(ctx, vaultID, userID, changes); err != nil {
			return err
		}
	}
	return s.deleteBeeperRows(ctx, rows)
}

func (s *Store) createContactChanges(ctx context.Context, vaultID, userID string, changes ContactChanges) error {
	data, err := json.Marshal(changes)
	if err != nil {
		return fmt.Errorf("marshal contact changes: %w", err)
	}
	return s.CreateRecord(ctx, &Record{
		VaultID: vaultID, Type: RecordTypeContactChanges, Label: "Contact changes", Source: contactChangesTag(userID), Payload: data,
	}, AccessContext{})
}

// deleteContactChanges forgets userID's record, locked or not.
func (s *Store) deleteContactChanges(ctx context.Context, userID string) error {
	rows, err := s.contactChangesRows(ctx, userID)
	if err != nil {
		return err
	}
	return s.deleteBeeperRows(ctx, rows)
}
