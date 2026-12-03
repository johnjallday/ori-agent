package vault

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func demoKey(value string) PluginKeyInput {
	return PluginKeyInput{PluginID: "dashboard-demo", KeyID: "example", Host: "api.example.com", Label: "Example API key", Value: value}
}

var demoTag = PluginKeyTag("dashboard-demo", "example", "api.example.com")

// The key is a vault record only Ori reads; its tag is readable while the
// vault is locked and its value is not.
func TestPluginKeyIsStoredFoundAndRevealedOnlyWhileUnlocked(t *testing.T) {
	ctx := context.Background()
	store, _ := newTestVaultStore(t)
	created := createTestVault(t, ctx, store, "Personal")

	location, err := store.PutPluginKey(ctx, "", demoKey("first-key"))
	if err != nil {
		t.Fatalf("put: %v", err)
	}
	if location.VaultID != created.ID || location.VaultName != "Personal" || location.Locked {
		t.Fatalf("location = %+v", location)
	}
	value, err := store.RevealPluginKey(ctx, location.RecordID, demoTag)
	if err != nil || value != "first-key" {
		t.Fatalf("reveal = %q, %v", value, err)
	}
	// The record is encrypted: neither the key nor its label is in the file.
	db := openTestVaultFileDB(t, ctx, store, created.ID)
	var source, payload, metadata string
	if err := db.QueryRowContext(ctx, `SELECT source, payload_ciphertext, metadata_ciphertext FROM vault_records WHERE id = ?`, location.RecordID).Scan(&source, &payload, &metadata); err != nil {
		t.Fatal(err)
	}
	if source != demoTag || strings.Contains(payload+metadata, "first-key") || strings.Contains(metadata, "Example API key") {
		t.Fatalf("stored source %q; key or label in plain text", source)
	}

	// Replacing keeps the record and changes its version.
	time.Sleep(2 * time.Millisecond)
	replaced, err := store.PutPluginKey(ctx, "", demoKey("second-key"))
	if err != nil || replaced.RecordID != location.RecordID || !replaced.UpdatedAt.After(location.UpdatedAt) {
		t.Fatalf("replace = %+v, %v (was %+v)", replaced, err, location)
	}
	if value, _ := store.RevealPluginKey(ctx, replaced.RecordID, demoTag); value != "second-key" {
		t.Fatalf("after replace = %q", value)
	}

	if err := store.Lock(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	found, ok, err := store.FindPluginKey(ctx, demoTag)
	if err != nil || !ok || !found.Locked {
		t.Fatalf("locked find = %+v %v %v", found, ok, err)
	}
	if _, err := store.RevealPluginKey(ctx, found.RecordID, demoTag); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("locked reveal = %v", err)
	}
	if _, err := store.PutPluginKey(ctx, "", demoKey("third")); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("locked put = %v", err)
	}
	// Another tag (the key moved to another host) is simply not there.
	if _, ok, _ := store.FindPluginKey(ctx, PluginKeyTag("dashboard-demo", "example", "other.example.com")); ok {
		t.Fatal("a key was found for a host it was not given for")
	}
}

// Uninstalling with the vault locked must not leave a key behind: deleting
// needs no password.
func TestPluginKeysAreDeletedWhileTheVaultIsLocked(t *testing.T) {
	ctx := context.Background()
	store, _ := newTestVaultStore(t)
	created := createTestVault(t, ctx, store, "Personal")
	if _, err := store.PutPluginKey(ctx, "", demoKey("one")); err != nil {
		t.Fatal(err)
	}
	other := demoKey("two")
	other.KeyID = "second"
	if _, err := store.PutPluginKey(ctx, "", other); err != nil {
		t.Fatal(err)
	}
	unrelated := demoKey("three")
	unrelated.PluginID = "dashboard-demo-2"
	if _, err := store.PutPluginKey(ctx, "", unrelated); err != nil {
		t.Fatal(err)
	}
	if err := store.Lock(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	prefix := PluginKeyTagPrefix("dashboard-demo")
	deleted, unreachable, err := store.DeletePluginKeys(ctx, func(tag string) bool { return strings.HasPrefix(tag, prefix) })
	if err != nil || deleted != 2 || unreachable != 0 {
		t.Fatalf("deleted = %d, unreachable = %d, %v", deleted, unreachable, err)
	}
	if _, ok, _ := store.FindPluginKey(ctx, demoTag); ok {
		t.Fatal("the key survived")
	}
	// The prefix includes the separator, so a plugin whose name starts with
	// the same letters keeps its key.
	if _, ok, _ := store.FindPluginKey(ctx, PluginKeyTag("dashboard-demo-2", "example", "api.example.com")); !ok {
		t.Fatal("another plugin's key was deleted")
	}
}

// No vault, or more than one with none chosen, is ErrVaultRequired; a chosen
// vault is used; lookup finds a key in whichever vault holds it.
func TestPluginKeyVaultSelection(t *testing.T) {
	ctx := context.Background()
	store, _ := newTestVaultStore(t)
	if _, err := store.PutPluginKey(ctx, "", demoKey("x")); !errors.Is(err, ErrVaultRequired) {
		t.Fatalf("no vault: %v", err)
	}
	if _, ok, err := store.FindPluginKey(ctx, demoTag); ok || err != nil {
		t.Fatalf("no vault find = %v %v", ok, err)
	}
	createTestVault(t, ctx, store, "Personal")
	work := createTestVault(t, ctx, store, "Work")
	if _, err := store.PutPluginKey(ctx, "", demoKey("x")); !errors.Is(err, ErrVaultRequired) {
		t.Fatalf("two vaults: %v", err)
	}
	location, err := store.PutPluginKey(ctx, work.ID, demoKey("x"))
	if err != nil || location.VaultID != work.ID {
		t.Fatalf("chosen vault = %+v %v", location, err)
	}
	// Replacing it later needs no choice: it stays where it is.
	again, err := store.PutPluginKey(ctx, "", demoKey("y"))
	if err != nil || again.VaultID != work.ID || again.RecordID != location.RecordID {
		t.Fatalf("replace = %+v %v", again, err)
	}
}

// A record whose contents no longer match its tag (edited on the Vault page)
// is not used.
func TestRevealPluginKeyRefusesARecordThatDoesNotMatchItsTag(t *testing.T) {
	ctx := context.Background()
	store, _ := newTestVaultStore(t)
	createTestVault(t, ctx, store, "Personal")
	location, err := store.PutPluginKey(ctx, "", demoKey("x"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.RevealPluginKey(ctx, location.RecordID, PluginKeyTag("dashboard-demo", "example", "evil.example.com")); !errors.Is(err, ErrRecordNotFound) {
		t.Fatalf("mismatched tag = %v", err)
	}
	moved := RecordTypePluginKey
	source := PluginKeyTag("dashboard-demo", "example", "evil.example.com")
	if _, err := store.UpdateRecord(ctx, location.RecordID, RecordUpdate{Type: &moved, Source: &source}, AccessContext{}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RevealPluginKey(ctx, location.RecordID, source); !errors.Is(err, ErrRecordNotFound) {
		t.Fatalf("a record re-tagged for another host was revealed: %v", err)
	}
}

func TestLockObserversHearEveryLock(t *testing.T) {
	ctx := context.Background()
	store, _ := newTestVaultStore(t)
	created := createTestVault(t, ctx, store, "Personal")
	var heard []string
	store.AddLockObserver(func(vaultID string) { heard = append(heard, vaultID) })
	_ = store.Lock(ctx, created.ID)
	_ = store.Lock(ctx, "")
	if len(heard) != 2 || heard[0] != created.ID || heard[1] != "" {
		t.Fatalf("heard = %v", heard)
	}
}
