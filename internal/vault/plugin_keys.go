package vault

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// RecordTypePluginKey is an Ori-owned record holding a key the user gave Ori
// for a plugin dashboard's outside requests (plugin dashboards PRD, Slice C).
// Like an MCP sign-in, only Ori reads it, so it needs no grant: a plugin never
// reads its own key.
//
// The record's label and key are encrypted like every record. Its source
// column, which is stored as plain text, carries the tag
// "plugin-key:<plugin>:<key>:<host>", so Ori can tell whether a key is set,
// and delete a plugin's keys on uninstall, without the vault's password.
const RecordTypePluginKey = "plugin_key"

const pluginKeyTagPrefix = "plugin-key:"

// PluginKeyTag identifies one stored key: a plugin's declared key for one
// host. A key moved to another host by an update has another tag, so the
// update finds no key.
func PluginKeyTag(pluginID, keyID, host string) string {
	return PluginKeyTagPrefix(pluginID) + keyID + ":" + host
}

// PluginKeyTagPrefix is the tag prefix every key of one plugin shares.
func PluginKeyTagPrefix(pluginID string) string {
	return pluginKeyTagPrefix + pluginID + ":"
}

type pluginKeyPayload struct {
	Plugin string `json:"plugin"`
	Key    string `json:"key"`
	Host   string `json:"host"`
	Value  string `json:"value"`
}

// PluginKeyInput is a key to store.
type PluginKeyInput struct {
	PluginID string
	KeyID    string
	Host     string
	// Label is what the Vault page shows for the record.
	Label string
	Value string
}

// PluginKeyLocation is where a stored key is. Everything in it is readable
// while the vault is locked.
type PluginKeyLocation struct {
	RecordID  string
	VaultID   string
	VaultName string
	UpdatedAt time.Time
	Locked    bool
}

type pluginKeyRow struct {
	location PluginKeyLocation
	tag      string
}

// pluginKeyRows lists every stored plugin key whose tag matches, across all
// vaults, from plain-text columns only, newest first. A vault whose storage
// cannot be opened is counted, not fatal.
func (s *Store) pluginKeyRows(ctx context.Context, match func(tag string) bool) ([]pluginKeyRow, int, error) {
	if s.db == nil {
		return nil, 0, ErrSecretStoreUnavailable
	}
	vaults, err := s.listVaultCatalog(ctx)
	if err != nil {
		return nil, 0, err
	}
	var rows []pluginKeyRow
	unreachable := 0
	for _, item := range vaults {
		found, err := s.pluginKeyRowsIn(ctx, item, match)
		if err != nil {
			if errors.Is(err, ErrVaultFileMissing) || errors.Is(err, ErrVaultFileCorrupt) {
				unreachable++
				continue
			}
			return nil, 0, err
		}
		rows = append(rows, found...)
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].location.UpdatedAt.After(rows[j].location.UpdatedAt) })
	return rows, unreachable, nil
}

func (s *Store) pluginKeyRowsIn(ctx context.Context, item Vault, match func(tag string) bool) ([]pluginKeyRow, error) {
	vaultDB, err := openExistingVaultFile(ctx, s.resolveVaultFileAbsolutePath(item.FilePath))
	if err != nil {
		return nil, err
	}
	defer func() { _ = vaultDB.Close() }()
	result, err := vaultDB.QueryContext(ctx, `
		SELECT id, vault_id, source, updated_at
		FROM vault_records
		WHERE type = ? AND source LIKE ?
	`, RecordTypePluginKey, pluginKeyTagPrefix+"%")
	if err != nil {
		return nil, fmt.Errorf("query plugin keys: %w", err)
	}
	defer func() { _ = result.Close() }()
	locked := !s.hasCachedDEK(item.ID)
	var rows []pluginKeyRow
	for result.Next() {
		var row pluginKeyRow
		if err := result.Scan(&row.location.RecordID, &row.location.VaultID, &row.tag, &row.location.UpdatedAt); err != nil {
			return nil, fmt.Errorf("scan plugin key: %w", err)
		}
		if !match(row.tag) {
			continue
		}
		row.location.VaultName, row.location.Locked = item.Name, locked
		rows = append(rows, row)
	}
	if err := result.Err(); err != nil {
		return nil, fmt.Errorf("iterate plugin keys: %w", err)
	}
	return rows, nil
}

// FindPluginKey reports where the key with this tag is stored. It reads no
// encrypted data, so it answers while the vault is locked.
func (s *Store) FindPluginKey(ctx context.Context, tag string) (PluginKeyLocation, bool, error) {
	rows, _, err := s.pluginKeyRows(ctx, func(candidate string) bool { return candidate == tag })
	if err != nil || len(rows) == 0 {
		return PluginKeyLocation{}, false, err
	}
	return rows[0].location, true, nil
}

// RevealPluginKey decrypts one stored key for Ori's outside request. It is the
// only way the key leaves the vault, and it never leaves Ori's server: the
// value is attached to a request header and nowhere else. The record must
// still carry the tag; a record whose contents no longer match it is
// reported as not found.
func (s *Store) RevealPluginKey(ctx context.Context, recordID, tag string) (string, error) {
	record, err := s.GetRecord(ctx, recordID, AccessContext{})
	if err != nil {
		return "", err
	}
	if normalizeRecordType(record.Type) != RecordTypePluginKey || record.Source != tag {
		return "", ErrRecordNotFound
	}
	var payload pluginKeyPayload
	if err := json.Unmarshal(record.Payload, &payload); err != nil || payload.Value == "" {
		return "", ErrMalformedRecord
	}
	if PluginKeyTag(payload.Plugin, payload.Key, payload.Host) != tag {
		return "", ErrRecordNotFound
	}
	return payload.Value, nil
}

// PutPluginKey stores a key. A key already stored under the same tag is
// replaced in the vault that holds it. Otherwise it is created in vaultID, or
// in the only vault when vaultID is empty (ErrVaultRequired when there is no
// vault or more than one). A locked vault answers ErrVaultLocked.
func (s *Store) PutPluginKey(ctx context.Context, vaultID string, input PluginKeyInput) (PluginKeyLocation, error) {
	tag := PluginKeyTag(input.PluginID, input.KeyID, input.Host)
	// #nosec G117 -- this JSON becomes Record.Payload, which the vault store
	// encrypts before it is written; it is never logged or sent anywhere.
	data, err := json.Marshal(pluginKeyPayload{Plugin: input.PluginID, Key: input.KeyID, Host: input.Host, Value: input.Value})
	if err != nil {
		return PluginKeyLocation{}, fmt.Errorf("marshal plugin key: %w", err)
	}
	payload := json.RawMessage(data)
	label := strings.TrimSpace(input.Label)
	existing, found, err := s.FindPluginKey(ctx, tag)
	if err != nil {
		return PluginKeyLocation{}, err
	}
	if found {
		if _, err := s.UpdateRecord(ctx, existing.RecordID, RecordUpdate{Payload: &payload, Label: &label}, AccessContext{}); err != nil {
			return PluginKeyLocation{}, err
		}
	} else {
		record := &Record{VaultID: vaultID, Type: RecordTypePluginKey, Label: label, Source: tag, Payload: payload}
		if err := s.CreateRecord(ctx, record, AccessContext{}); err != nil {
			return PluginKeyLocation{}, err
		}
	}
	location, found, err := s.FindPluginKey(ctx, tag)
	if err != nil {
		return PluginKeyLocation{}, err
	}
	if !found {
		return PluginKeyLocation{}, ErrRecordNotFound
	}
	return location, nil
}

// DeletePluginKeys deletes every stored key whose tag matches, in every vault,
// locked or not: deleting needs no password. It reports how many it deleted
// and how many vaults it could not open, so a caller never leaves a key
// behind silently.
func (s *Store) DeletePluginKeys(ctx context.Context, match func(tag string) bool) (deleted int, unreachable int, err error) {
	rows, unreachable, err := s.pluginKeyRows(ctx, match)
	if err != nil {
		return 0, unreachable, err
	}
	for _, row := range rows {
		if err := s.DeleteRecord(ctx, row.location.RecordID, AccessContext{}); err != nil && !errors.Is(err, ErrRecordNotFound) {
			return deleted, unreachable, err
		}
		deleted++
	}
	return deleted, unreachable, nil
}

// AddLockObserver is told the id of every vault that is locked, or "" when
// every vault is, so a holder of anything read from a vault can drop it.
func (s *Store) AddLockObserver(observer func(vaultID string)) {
	if s == nil || observer == nil {
		return
	}
	s.mu.Lock()
	s.lockObservers = append(s.lockObservers, observer)
	s.mu.Unlock()
}

func (s *Store) notifyLocked(vaultID string) {
	s.mu.RLock()
	observers := append([]func(string){}, s.lockObservers...)
	s.mu.RUnlock()
	for _, observer := range observers {
		observer(vaultID)
	}
}
