package vault

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// RecordTypeBeeperLogin is an Ori-owned record holding one person's connection
// to Beeper Desktop: the token, what it may do, and the accounts they ticked.
// Like a mail login it is kept in the vault Ori opens by itself, whose contents
// no route shows to anyone.
//
// The source column, stored as plain text, carries whose connection it is, so
// Ori can tell a locked connection from none and forget one without a password.
const RecordTypeBeeperLogin = "beeper_login"

const beeperLoginTagPrefix = "beeper-login:"

// BeeperAccount is an account the person ticked. The phone number or address
// Beeper holds for it stays in Beeper.
type BeeperAccount struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// BeeperLogin is the decrypted connection. It is for Ori's own code and must
// never reach an HTTP response, a log or a prompt.
type BeeperLogin struct {
	// Address is the address that issued the token, the only one it is sent to.
	Address  string `json:"address"`
	ClientID string `json:"client_id"`
	Token    string `json:"token"`
	// Scope and EndsAt are what Beeper reported about the token. A zero EndsAt
	// means it named no end.
	Scope  string    `json:"scope"`
	EndsAt time.Time `json:"ends_at"`
	// Refused is set once Beeper refuses the token, so it is not tried again.
	Refused bool `json:"refused,omitempty"`
	// Recheck is set by a reconnect: the choice was made before it, so accounts
	// Beeper no longer lists are to be dropped.
	Recheck  bool            `json:"recheck,omitempty"`
	Accounts []BeeperAccount `json:"accounts,omitempty"`
}

type beeperRow struct {
	recordID string
	vaultID  string
	locked   bool
}

func beeperLoginTag(userID string) string {
	return beeperLoginTagPrefix + strings.ToLower(strings.TrimSpace(userID))
}

// beeperLoginRows finds userID's connection from plain-text columns only.
func (s *Store) beeperLoginRows(ctx context.Context, userID string) ([]beeperRow, error) {
	return s.beeperRows(ctx, RecordTypeBeeperLogin, beeperLoginTag(userID))
}

func (s *Store) beeperRows(ctx context.Context, recordType, tag string) ([]beeperRow, error) {
	if s.db == nil {
		return nil, ErrSecretStoreUnavailable
	}
	vaults, err := s.listVaultCatalog(ctx)
	if err != nil {
		return nil, err
	}
	var rows []beeperRow
	for _, item := range vaults {
		ids, err := s.beeperRecordIDsIn(ctx, item, recordType, tag)
		if errors.Is(err, ErrVaultFileMissing) || errors.Is(err, ErrVaultFileCorrupt) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			rows = append(rows, beeperRow{recordID: id, vaultID: item.ID, locked: !s.hasCachedDEK(item.ID)})
		}
	}
	return rows, nil
}

func (s *Store) beeperRecordIDsIn(ctx context.Context, item Vault, recordType, tag string) ([]string, error) {
	vaultDB, err := openExistingVaultFile(ctx, s.resolveVaultFileAbsolutePath(item.FilePath))
	if err != nil {
		return nil, err
	}
	defer func() { _ = vaultDB.Close() }()
	rows, err := vaultDB.QueryContext(ctx, `SELECT id FROM vault_records WHERE type = ? AND source = ? ORDER BY updated_at DESC`, recordType, tag)
	if err != nil {
		return nil, fmt.Errorf("query beeper records: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan beeper record: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ReadBeeperLogin returns userID's connection. found is false when there is
// none; a connection in a locked vault is found, with ErrVaultLocked.
func (s *Store) ReadBeeperLogin(ctx context.Context, userID string) (login BeeperLogin, found bool, err error) {
	rows, err := s.beeperLoginRows(ctx, userID)
	if err != nil || len(rows) == 0 {
		return BeeperLogin{}, false, err
	}
	for _, row := range rows {
		if row.locked {
			continue
		}
		record, err := s.GetRecord(ctx, row.recordID, AccessContext{})
		if errors.Is(err, ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return BeeperLogin{}, true, err
		}
		if json.Unmarshal(record.Payload, &login) != nil || login.Token == "" {
			return BeeperLogin{}, true, ErrMalformedRecord
		}
		return login, true, nil
	}
	return BeeperLogin{}, true, ErrVaultLocked
}

// SaveBeeperLogin keeps userID's connection in vaultID and drops any other. A
// connection already there is replaced in one write. After an error the
// connection from before is still the one stored.
func (s *Store) SaveBeeperLogin(ctx context.Context, vaultID, userID string, login BeeperLogin) error {
	existing, err := s.beeperLoginRows(ctx, userID)
	if err != nil {
		return err
	}
	// #nosec G117 -- this JSON becomes Record.Payload, which the vault store
	// encrypts before it is written; it is never logged or sent anywhere.
	payload, err := json.Marshal(login)
	if err != nil {
		return fmt.Errorf("marshal beeper login: %w", err)
	}
	for i, row := range existing {
		if row.vaultID != vaultID {
			continue
		}
		data := json.RawMessage(payload)
		if _, err := s.UpdateRecord(ctx, row.recordID, RecordUpdate{Payload: &data}, AccessContext{}); err != nil {
			return err
		}
		// The rest are leftovers; the next save or Disconnect tries again.
		_ = s.deleteBeeperRows(ctx, append(existing[:i:i], existing[i+1:]...))
		return nil
	}
	if len(existing) == 0 {
		// A list left without its connection belongs to no new one.
		if err := s.deleteBesideBeeperLogin(ctx, userID); err != nil {
			return err
		}
	} else if err := s.moveBeeperPeople(ctx, vaultID, userID); err != nil {
		return err
	} else if err := s.moveContactChanges(ctx, vaultID, userID); err != nil {
		return err
	}
	record := &Record{VaultID: vaultID, Type: RecordTypeBeeperLogin, Label: "Beeper connection", Source: beeperLoginTag(userID), Payload: payload}
	if err := s.CreateRecord(ctx, record, AccessContext{}); err != nil {
		return err
	}
	if err := s.deleteBeeperRows(ctx, existing); err != nil {
		_ = s.DeleteRecord(ctx, record.ID, AccessContext{})
		return err
	}
	return nil
}

// UpdateBeeperLogin changes userID's connection where it is. A change that
// returns false leaves it alone.
func (s *Store) UpdateBeeperLogin(ctx context.Context, userID string, change func(login *BeeperLogin) bool) error {
	rows, err := s.beeperLoginRows(ctx, userID)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.locked {
			continue
		}
		login, _, err := s.ReadBeeperLogin(ctx, userID)
		if err != nil || !change(&login) {
			return err
		}
		// #nosec G117 -- encrypted by the vault store, as in SaveBeeperLogin.
		data, err := json.Marshal(login)
		if err != nil {
			return fmt.Errorf("marshal beeper login: %w", err)
		}
		payload := json.RawMessage(data)
		_, err = s.UpdateRecord(ctx, row.recordID, RecordUpdate{Payload: &payload}, AccessContext{})
		return err
	}
	if len(rows) > 0 {
		return ErrVaultLocked
	}
	return ErrRecordNotFound
}

// deleteBesideBeeperLogin forgets what is kept beside userID's connection: the
// list and the contact changes.
func (s *Store) deleteBesideBeeperLogin(ctx context.Context, userID string) error {
	if err := s.deleteBeeperPeople(ctx, userID); err != nil {
		return err
	}
	return s.deleteContactChanges(ctx, userID)
}

// DeleteBeeperLogin forgets userID's connection and what is kept beside it,
// locked or not. Deleting one that does not exist is not an error.
func (s *Store) DeleteBeeperLogin(ctx context.Context, userID string) error {
	if err := s.deleteBesideBeeperLogin(ctx, userID); err != nil {
		return err
	}
	rows, err := s.beeperLoginRows(ctx, userID)
	if err != nil {
		return err
	}
	return s.deleteBeeperRows(ctx, rows)
}

func (s *Store) deleteBeeperRows(ctx context.Context, rows []beeperRow) error {
	for _, row := range rows {
		if err := s.DeleteRecord(ctx, row.recordID, AccessContext{}); err != nil && !errors.Is(err, ErrRecordNotFound) {
			return err
		}
	}
	return nil
}
