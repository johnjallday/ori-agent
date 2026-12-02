// Package pluginkeys keeps the keys a user gives Ori for plugin dashboards'
// outside requests (plugin dashboards PRD, Slice C). A key lives only in the
// vault, as an Ori-owned record; this package reads it for Ori's one outbound
// point (internal/outsidefetch) and nothing else. A key never reaches a
// plugin's files, its page, a log, a list answer or an error message.
package pluginkeys

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// Declared is one key a plugin declared: how it is sent, from the installed
// release's manifest, and the label the user is shown.
type Declared struct {
	outsidefetch.Key
	Label string
}

// State is whether a declared key can be used now.
type State string

const (
	// StateSet: a key is stored and its vault is unlocked.
	StateSet State = "set"
	// StateMissing: no key is stored for this plugin, key and host.
	StateMissing State = "missing"
	// StateLocked: a key is stored in a vault that is locked.
	StateLocked State = "locked"
)

// Status is one declared key's state. It never carries the key.
type Status struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	Host      string    `json:"host"`
	Header    string    `json:"header"`
	State     State     `json:"state"`
	VaultID   string    `json:"vault_id,omitempty"`
	VaultName string    `json:"vault_name,omitempty"`
	UpdatedAt time.Time `json:"updated_at,omitempty"`
}

// VaultOption is one vault a new key may be stored in.
type VaultOption struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Locked bool   `json:"locked"`
}

// Cleanup reports what deleting a plugin's keys did. Unreachable counts the
// vaults Ori could not open, which may still hold one of them.
type Cleanup struct {
	Deleted     int `json:"deleted"`
	Unreachable int `json:"unreachable"`
}

var (
	// ErrKeyInvalid: the pasted text is empty, too long, or has a line break,
	// a control character or non-ASCII text.
	ErrKeyInvalid = errors.New("pluginkeys: the key must be 1-4096 printable ASCII characters with no line break")
	// ErrNoVault: there is no vault yet; the user creates one first.
	ErrNoVault = errors.New("pluginkeys: there is no vault to keep the key in")
	// ErrChooseVault: there are several vaults and the request named none.
	ErrChooseVault = errors.New("pluginkeys: choose which vault keeps the key")
	// ErrVaultUnavailable: the named vault does not exist or its storage is
	// missing.
	ErrVaultUnavailable = errors.New("pluginkeys: that vault is not available")
)

// LockedError: the vault that holds, or would hold, the key is locked.
type LockedError struct {
	VaultID   string
	VaultName string
}

func (e *LockedError) Error() string { return "pluginkeys: the vault " + e.VaultName + " is locked" }

// Is lets callers match the vault's own sentinel.
func (e *LockedError) Is(target error) bool { return target == vault.ErrVaultLocked }

type cachedSecret struct {
	version string
	vaultID string
	value   string
}

// Store reads and writes the keys. One Store serves the whole process.
type Store struct {
	vaults *vault.Store

	dropMu sync.RWMutex
	drop   func(pluginID, keyID string)

	mu      sync.Mutex
	secrets map[string]cachedSecret
}

// New returns a Store over the vault. Locking a vault drops every key read
// from it.
func New(vaults *vault.Store) *Store {
	store := &Store{vaults: vaults, secrets: map[string]cachedSecret{}}
	vaults.AddLockObserver(store.forgetVault)
	return store
}

// SetDropper installs the hook that forgets reused answers fetched with a
// key (outsidefetch.Fetcher.DropKey). It is called when a key is replaced or
// removed, with keyID "" when all of a plugin's keys are.
func (s *Store) SetDropper(drop func(pluginID, keyID string)) {
	s.dropMu.Lock()
	s.drop = drop
	s.dropMu.Unlock()
}

func (s *Store) dropAnswers(pluginID, keyID string) {
	s.dropMu.RLock()
	drop := s.drop
	s.dropMu.RUnlock()
	if drop != nil {
		drop(pluginID, keyID)
	}
}

// Lookup is the outside-request service's key source. On every request it
// checks, without decrypting anything, that the key is still stored and its
// vault unlocked; the key is decrypted again only when the record changed.
// Keeping it while the vault is unlocked avoids a vault audit row per request
// and exposes nothing the vault's own in-memory data key does not.
func (s *Store) Lookup(ctx context.Context, pluginID string, key outsidefetch.Key) (outsidefetch.Secret, error) {
	tag := vault.PluginKeyTag(pluginID, key.ID, key.Host)
	location, found, err := s.vaults.FindPluginKey(ctx, tag)
	if err != nil {
		return outsidefetch.Secret{}, err
	}
	if !found {
		s.forget(tag)
		return outsidefetch.Secret{}, outsidefetch.ErrKeyMissing
	}
	if location.Locked {
		s.forget(tag)
		return outsidefetch.Secret{}, outsidefetch.ErrVaultLocked
	}
	version := location.RecordID + "@" + location.UpdatedAt.UTC().Format(time.RFC3339Nano)
	s.mu.Lock()
	cached, ok := s.secrets[tag]
	s.mu.Unlock()
	if ok && cached.version == version {
		return outsidefetch.Secret{Value: cached.value, Version: version}, nil
	}
	value, err := s.vaults.RevealPluginKey(ctx, location.RecordID, tag)
	switch {
	case errors.Is(err, vault.ErrVaultLocked):
		s.forget(tag)
		return outsidefetch.Secret{}, outsidefetch.ErrVaultLocked
	case err != nil:
		s.forget(tag)
		return outsidefetch.Secret{}, outsidefetch.ErrKeyMissing
	}
	s.mu.Lock()
	s.secrets[tag] = cachedSecret{version: version, vaultID: location.VaultID, value: value}
	s.mu.Unlock()
	return outsidefetch.Secret{Value: value, Version: version}, nil
}

// Status reports each declared key's state, in declaration order.
func (s *Store) Status(ctx context.Context, pluginID string, keys []Declared) ([]Status, error) {
	statuses := make([]Status, 0, len(keys))
	for _, key := range keys {
		status := Status{ID: key.ID, Label: key.Label, Host: key.Host, Header: key.Header, State: StateMissing}
		location, found, err := s.vaults.FindPluginKey(ctx, vault.PluginKeyTag(pluginID, key.ID, key.Host))
		if err != nil {
			return nil, err
		}
		if found {
			status.State = StateSet
			if location.Locked {
				status.State = StateLocked
			}
			status.VaultID, status.VaultName, status.UpdatedAt = location.VaultID, location.VaultName, location.UpdatedAt
		}
		statuses = append(statuses, status)
	}
	return statuses, nil
}

// Vaults lists the vaults a new key may be stored in, with whether each is
// locked. A vault whose storage is missing is left out.
func (s *Store) Vaults(ctx context.Context) ([]VaultOption, error) {
	vaults, err := s.vaults.ListVaults(ctx)
	if err != nil {
		return nil, err
	}
	options := make([]VaultOption, 0, len(vaults))
	for _, item := range vaults {
		if item.FileMissing {
			continue
		}
		status, err := s.vaults.Status(ctx, item.ID)
		if err != nil || !status.Available {
			continue
		}
		options = append(options, VaultOption{ID: item.ID, Name: item.Name, Locked: status.Locked})
	}
	return options, nil
}

// Put stores the key the user pasted. A key already stored is replaced where
// it is. A new one goes to vaultID, or to the only vault when vaultID is
// empty: no vault is ErrNoVault, several is ErrChooseVault, and a locked vault
// is a *LockedError naming it.
func (s *Store) Put(ctx context.Context, pluginID string, key Declared, value, vaultID string) (Status, error) {
	text, ok := outsidefetch.NormalizeKeyText(value)
	if !ok {
		return Status{}, ErrKeyInvalid
	}
	tag := vault.PluginKeyTag(pluginID, key.ID, key.Host)
	existing, found, err := s.vaults.FindPluginKey(ctx, tag)
	if err != nil {
		return Status{}, err
	}
	target := ""
	switch {
	case found:
		if existing.Locked {
			return Status{}, &LockedError{VaultID: existing.VaultID, VaultName: existing.VaultName}
		}
	default:
		target, err = s.chooseVault(ctx, strings.TrimSpace(vaultID))
		if err != nil {
			return Status{}, err
		}
	}
	location, err := s.vaults.PutPluginKey(ctx, target, vault.PluginKeyInput{
		PluginID: pluginID, KeyID: key.ID, Host: key.Host, Value: text,
		Label: key.Label + " (" + pluginID + " plugin, sent to " + key.Host + ")",
	})
	if err != nil {
		var locked *LockedError
		if errors.Is(err, vault.ErrVaultLocked) && !errors.As(err, &locked) {
			return Status{}, &LockedError{VaultID: target, VaultName: s.vaultName(ctx, target)}
		}
		return Status{}, err
	}
	s.forget(tag)
	s.dropAnswers(pluginID, key.ID)
	return Status{
		ID: key.ID, Label: key.Label, Host: key.Host, Header: key.Header, State: StateSet,
		VaultID: location.VaultID, VaultName: location.VaultName, UpdatedAt: location.UpdatedAt,
	}, nil
}

func (s *Store) chooseVault(ctx context.Context, vaultID string) (string, error) {
	options, err := s.Vaults(ctx)
	if err != nil {
		return "", err
	}
	if vaultID == "" {
		switch len(options) {
		case 0:
			return "", ErrNoVault
		case 1:
			vaultID = options[0].ID
		default:
			return "", ErrChooseVault
		}
	}
	for _, option := range options {
		if option.ID == vaultID {
			if option.Locked {
				return "", &LockedError{VaultID: option.ID, VaultName: option.Name}
			}
			return option.ID, nil
		}
	}
	return "", ErrVaultUnavailable
}

func (s *Store) vaultName(ctx context.Context, vaultID string) string {
	options, _ := s.Vaults(ctx)
	for _, option := range options {
		if option.ID == vaultID {
			return option.Name
		}
	}
	return ""
}

// Remove deletes the user's key for one declared key, from every vault,
// locked or not.
func (s *Store) Remove(ctx context.Context, pluginID string, key Declared) (Cleanup, error) {
	tag := vault.PluginKeyTag(pluginID, key.ID, key.Host)
	deleted, unreachable, err := s.vaults.DeletePluginKeys(ctx, func(candidate string) bool { return candidate == tag })
	s.forget(tag)
	s.dropAnswers(pluginID, key.ID)
	return Cleanup{Deleted: deleted, Unreachable: unreachable}, err
}

// Forget deletes every stored key of a plugin except those in keep: all of
// them on uninstall, and on update the ones the new release no longer
// declares for the same host. It works while the vault is locked.
func (s *Store) Forget(ctx context.Context, pluginID string, keep []Declared) (Cleanup, error) {
	prefix := vault.PluginKeyTagPrefix(pluginID)
	kept := make(map[string]struct{}, len(keep))
	for _, key := range keep {
		kept[vault.PluginKeyTag(pluginID, key.ID, key.Host)] = struct{}{}
	}
	deleted, unreachable, err := s.vaults.DeletePluginKeys(ctx, func(tag string) bool {
		if !strings.HasPrefix(tag, prefix) {
			return false
		}
		_, keeping := kept[tag]
		return !keeping
	})
	s.mu.Lock()
	for tag := range s.secrets {
		if _, keeping := kept[tag]; strings.HasPrefix(tag, prefix) && !keeping {
			delete(s.secrets, tag)
		}
	}
	s.mu.Unlock()
	if deleted > 0 || len(keep) == 0 {
		s.dropAnswers(pluginID, "")
	}
	return Cleanup{Deleted: deleted, Unreachable: unreachable}, err
}

func (s *Store) forget(tag string) {
	s.mu.Lock()
	delete(s.secrets, tag)
	s.mu.Unlock()
}

func (s *Store) forgetVault(vaultID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for tag, secret := range s.secrets {
		if vaultID == "" || secret.vaultID == vaultID {
			delete(s.secrets, tag)
		}
	}
}
