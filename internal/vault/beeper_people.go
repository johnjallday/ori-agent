package vault

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// RecordTypeBeeperPeople is an Ori-owned record beside the Beeper connection:
// the people of the Contacts list as last read, and who the person keeps close.
// It is a record of its own, so a new token leaves it alone, and it goes with
// the connection when that is forgotten.
const RecordTypeBeeperPeople = "beeper_people"

const beeperPeopleTagPrefix = "beeper-people:"

// BeeperPeople is the decrypted list. It is for Ori's own code: Account and
// Chat are Beeper's IDs, and only Key may leave it. No message text and no
// preview has a field.
type BeeperPeople struct {
	// ReadAt is when Beeper's chat list was last read; zero before the first.
	ReadAt time.Time `json:"read_at,omitzero"`
	// Partial is true when Beeper had more chats than Ori looks at.
	Partial bool        `json:"partial,omitempty"`
	Picks   BeeperPicks `json:"picks,omitempty"`
	// Revision goes up with every change.
	Revision int64          `json:"revision"`
	People   []BeeperPerson `json:"people,omitempty"`
}

// BeeperPicks says whose the ticks of a list are; empty until there were any.
type BeeperPicks string

// Ori's suggestion as it was made, or anything the person changed.
const (
	BeeperPicksSuggested BeeperPicks = "suggested"
	BeeperPicksOwn       BeeperPicks = "own"
)

// BeeperPerson is one one-to-one chat.
type BeeperPerson struct {
	Key     string `json:"key"`
	Account string `json:"account"`
	Chat    string `json:"chat"`
	// Name is empty for a chat that is not on the list now. It is kept for its
	// pick or for Wrote only.
	Name       string    `json:"name,omitempty"`
	LastTalked time.Time `json:"last_talked,omitzero"`
	// Wrote is when a card of Ori's last ended Sent for this chat.
	Wrote time.Time `json:"wrote,omitzero"`
	Close bool      `json:"close,omitempty"`
}

func (s *Store) beeperPeopleRows(ctx context.Context, userID string) ([]beeperRow, error) {
	return s.beeperRows(ctx, RecordTypeBeeperPeople, beeperPeopleTagPrefix+strings.ToLower(strings.TrimSpace(userID)))
}

// ReadBeeperPeople returns userID's list. It is empty when nothing was kept.
func (s *Store) ReadBeeperPeople(ctx context.Context, userID string) (BeeperPeople, error) {
	people, _, err := s.readBeeperPeople(ctx, userID)
	return people, err
}

func (s *Store) readBeeperPeople(ctx context.Context, userID string) (people BeeperPeople, recordID string, err error) {
	rows, err := s.beeperPeopleRows(ctx, userID)
	if err != nil {
		return BeeperPeople{}, "", err
	}
	for _, row := range rows {
		if row.locked {
			return BeeperPeople{}, "", ErrVaultLocked
		}
		record, err := s.GetRecord(ctx, row.recordID, AccessContext{})
		if errors.Is(err, ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return BeeperPeople{}, "", err
		}
		if json.Unmarshal(record.Payload, &people) != nil {
			return BeeperPeople{}, "", ErrMalformedRecord
		}
		return people, row.recordID, nil
	}
	return BeeperPeople{}, "", nil
}

// UpdateBeeperPeople changes userID's list. A change that returns false leaves
// it alone. A list is kept only beside a connection and in the same vault:
// without a connection the answer is ErrRecordNotFound.
func (s *Store) UpdateBeeperPeople(ctx context.Context, userID string, change func(people *BeeperPeople) bool) error {
	logins, err := s.beeperLoginRows(ctx, userID)
	if err != nil {
		return err
	}
	vaultID := ""
	for _, login := range logins {
		if !login.locked {
			vaultID = login.vaultID
			break
		}
	}
	switch {
	case len(logins) == 0:
		return ErrRecordNotFound
	case vaultID == "":
		return ErrVaultLocked
	}
	people, recordID, err := s.readBeeperPeople(ctx, userID)
	if err != nil || !change(&people) {
		return err
	}
	people.Revision++
	if recordID == "" {
		return s.createBeeperPeople(ctx, vaultID, userID, people)
	}
	data, err := json.Marshal(people)
	if err != nil {
		return fmt.Errorf("marshal beeper people: %w", err)
	}
	payload := json.RawMessage(data)
	_, err = s.UpdateRecord(ctx, recordID, RecordUpdate{Payload: &payload}, AccessContext{})
	return err
}

// moveBeeperPeople takes userID's list to the vault its connection goes to. A
// list that cannot be opened any more is dropped with the vault it is in, as
// the connection there is: it would only stand in the way of a new one.
func (s *Store) moveBeeperPeople(ctx context.Context, vaultID, userID string) error {
	rows, err := s.beeperPeopleRows(ctx, userID)
	if err != nil || len(rows) == 0 {
		return err
	}
	people, recordID, err := s.readBeeperPeople(ctx, userID)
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
		if err := s.createBeeperPeople(ctx, vaultID, userID, people); err != nil {
			return err
		}
	}
	return s.deleteBeeperRows(ctx, rows)
}

func (s *Store) createBeeperPeople(ctx context.Context, vaultID, userID string, people BeeperPeople) error {
	data, err := json.Marshal(people)
	if err != nil {
		return fmt.Errorf("marshal beeper people: %w", err)
	}
	return s.CreateRecord(ctx, &Record{
		VaultID: vaultID, Type: RecordTypeBeeperPeople, Label: "Contacts list",
		Source: beeperPeopleTagPrefix + strings.ToLower(strings.TrimSpace(userID)), Payload: data,
	}, AccessContext{})
}

// deleteBeeperPeople forgets userID's list, locked or not.
func (s *Store) deleteBeeperPeople(ctx context.Context, userID string) error {
	rows, err := s.beeperPeopleRows(ctx, userID)
	if err != nil {
		return err
	}
	return s.deleteBeeperRows(ctx, rows)
}
