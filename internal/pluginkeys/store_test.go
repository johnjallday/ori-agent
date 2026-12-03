package pluginkeys

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/vault"
)

const plugin = "dashboard-demo"

var example = Declared{
	Key:   outsidefetch.Key{ID: "example", Host: "api.example.com", Header: "Authorization", Prefix: "Bearer "},
	Label: "Example API key",
}

func newVaults(t *testing.T) *vault.Store {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return vault.NewStore(db, vault.StoreOptions{VaultFilesBaseDir: t.TempDir()})
}

func createVault(t *testing.T, vaults *vault.Store, name string) vault.Vault {
	t.Helper()
	item := vault.Vault{Name: name}
	if err := vaults.CreateVault(context.Background(), &item, "test-vault-password"); err != nil {
		t.Fatal(err)
	}
	return item
}

type drops struct{ calls []string }

func (d *drops) drop(pluginID, keyID string) { d.calls = append(d.calls, pluginID+"/"+keyID) }

func TestLookupReadsTheKeyTheUserGaveAndFollowsReplaceLockAndRemove(t *testing.T) {
	ctx := context.Background()
	vaults := newVaults(t)
	personal := createVault(t, vaults, "Personal")
	store := New(vaults)
	dropped := &drops{}
	store.SetDropper(dropped.drop)

	if _, err := store.Lookup(ctx, plugin, example.Key); !errors.Is(err, outsidefetch.ErrKeyMissing) {
		t.Fatalf("before put: %v", err)
	}
	status, err := store.Put(ctx, plugin, example, "  first-key\n", "")
	if err != nil || status.State != StateSet || status.VaultName != "Personal" {
		t.Fatalf("put = %+v %v", status, err)
	}
	first, err := store.Lookup(ctx, plugin, example.Key)
	if err != nil || first.Value != "first-key" || first.Version == "" {
		t.Fatalf("lookup = %+v %v", first, err)
	}
	if again, _ := store.Lookup(ctx, plugin, example.Key); again != first {
		t.Fatalf("second lookup = %+v", again)
	}
	time.Sleep(2 * time.Millisecond)
	if _, err := store.Put(ctx, plugin, example, "second-key", ""); err != nil {
		t.Fatal(err)
	}
	second, err := store.Lookup(ctx, plugin, example.Key)
	if err != nil || second.Value != "second-key" || second.Version == first.Version {
		t.Fatalf("after replace = %+v %v", second, err)
	}
	if strings.Join(dropped.calls, ",") != plugin+"/example,"+plugin+"/example" {
		t.Fatalf("drops = %v", dropped.calls)
	}

	// Locking the vault drops the key Ori kept and reports the lock.
	if err := vaults.Lock(ctx, personal.ID); err != nil {
		t.Fatal(err)
	}
	if len(store.secrets) != 0 {
		t.Fatal("a key read from a locked vault was kept")
	}
	if _, err := store.Lookup(ctx, plugin, example.Key); !errors.Is(err, outsidefetch.ErrVaultLocked) {
		t.Fatalf("locked: %v", err)
	}
	statuses, err := store.Status(ctx, plugin, []Declared{example})
	if err != nil || len(statuses) != 1 || statuses[0].State != StateLocked || statuses[0].VaultID != personal.ID {
		t.Fatalf("locked status = %+v %v", statuses, err)
	}
	if _, err := store.Put(ctx, plugin, example, "third", ""); !errors.Is(err, vault.ErrVaultLocked) {
		t.Fatalf("locked put = %v", err)
	}
	// Removing needs no unlock.
	cleanup, err := store.Remove(ctx, plugin, example)
	if err != nil || cleanup.Deleted != 1 {
		t.Fatalf("remove = %+v %v", cleanup, err)
	}
	if _, err := store.Lookup(ctx, plugin, example.Key); !errors.Is(err, outsidefetch.ErrKeyMissing) {
		t.Fatalf("removed: %v", err)
	}
}

// A key is tied to its plugin, key and host: an update that moves it to
// another host finds no key.
func TestAKeyMovedToAnotherHostIsNotFound(t *testing.T) {
	ctx := context.Background()
	vaults := newVaults(t)
	createVault(t, vaults, "Personal")
	store := New(vaults)
	if _, err := store.Put(ctx, plugin, example, "key", ""); err != nil {
		t.Fatal(err)
	}
	moved := example.Key
	moved.Host = "other.example.com"
	if _, err := store.Lookup(ctx, plugin, moved); !errors.Is(err, outsidefetch.ErrKeyMissing) {
		t.Fatalf("moved: %v", err)
	}
	if _, err := store.Lookup(ctx, "another-plugin", example.Key); !errors.Is(err, outsidefetch.ErrKeyMissing) {
		t.Fatalf("another plugin: %v", err)
	}
}

func TestPutChoosesTheVaultOrSaysWhichStepIsNeeded(t *testing.T) {
	ctx := context.Background()
	vaults := newVaults(t)
	store := New(vaults)
	if _, err := store.Put(ctx, plugin, example, "key", ""); !errors.Is(err, ErrNoVault) {
		t.Fatalf("no vault: %v", err)
	}
	for _, bad := range []string{"", "  ", "a\nb", "a\r\nb", "clé", strings.Repeat("k", outsidefetch.MaxKeyTextBytes+1)} {
		if _, err := store.Put(ctx, plugin, example, bad, ""); !errors.Is(err, ErrKeyInvalid) {
			t.Fatalf("%q: %v", bad, err)
		}
	}
	createVault(t, vaults, "Personal")
	work := createVault(t, vaults, "Work")
	if _, err := store.Put(ctx, plugin, example, "key", ""); !errors.Is(err, ErrChooseVault) {
		t.Fatalf("two vaults: %v", err)
	}
	if _, err := store.Put(ctx, plugin, example, "key", "no-such-vault"); !errors.Is(err, ErrVaultUnavailable) {
		t.Fatalf("unknown vault: %v", err)
	}
	if err := vaults.Lock(ctx, work.ID); err != nil {
		t.Fatal(err)
	}
	var locked *LockedError
	if _, err := store.Put(ctx, plugin, example, "key", work.ID); !errors.As(err, &locked) || locked.VaultID != work.ID || locked.VaultName != "Work" {
		t.Fatalf("locked vault: %v", err)
	}
	options, err := store.Vaults(ctx)
	if err != nil || len(options) != 2 {
		t.Fatalf("options = %+v %v", options, err)
	}
	for _, option := range options {
		if option.Locked != (option.ID == work.ID) {
			t.Fatalf("option = %+v", option)
		}
	}
}

func TestForgetKeepsOnlyWhatTheReleaseStillDeclares(t *testing.T) {
	ctx := context.Background()
	vaults := newVaults(t)
	personal := createVault(t, vaults, "Personal")
	store := New(vaults)
	dropped := &drops{}
	store.SetDropper(dropped.drop)
	second := Declared{Key: outsidefetch.Key{ID: "second", Host: "api.example.com", Header: "X-Api-Key"}, Label: "Second"}
	for _, key := range []Declared{example, second} {
		if _, err := store.Put(ctx, plugin, key, "value-"+key.ID, ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.Put(ctx, "other-plugin", example, "theirs", ""); err != nil {
		t.Fatal(err)
	}
	// The update keeps "example" and drops "second".
	cleanup, err := store.Forget(ctx, plugin, []Declared{example})
	if err != nil || cleanup.Deleted != 1 {
		t.Fatalf("update cleanup = %+v %v", cleanup, err)
	}
	if _, err := store.Lookup(ctx, plugin, second.Key); !errors.Is(err, outsidefetch.ErrKeyMissing) {
		t.Fatal("a key the release no longer declares was kept")
	}
	// Uninstall, with the vault locked, deletes the rest.
	if err := vaults.Lock(ctx, personal.ID); err != nil {
		t.Fatal(err)
	}
	cleanup, err = store.Forget(ctx, plugin, nil)
	if err != nil || cleanup.Deleted != 1 || cleanup.Unreachable != 0 {
		t.Fatalf("uninstall cleanup = %+v %v", cleanup, err)
	}
	statuses, _ := store.Status(ctx, plugin, []Declared{example, second})
	for _, status := range statuses {
		if status.State != StateMissing {
			t.Fatalf("status after uninstall = %+v", status)
		}
	}
	if _, found, _ := vaults.FindPluginKey(ctx, vault.PluginKeyTag("other-plugin", "example", "api.example.com")); !found {
		t.Fatal("another plugin's key was deleted")
	}
	if dropped.calls[len(dropped.calls)-1] != plugin+"/" {
		t.Fatalf("drops = %v", dropped.calls)
	}
}

// The state answer carries no key.
func TestStatusNeverCarriesTheKey(t *testing.T) {
	ctx := context.Background()
	vaults := newVaults(t)
	createVault(t, vaults, "Personal")
	store := New(vaults)
	if _, err := store.Put(ctx, plugin, example, "secret-value-xyz", ""); err != nil {
		t.Fatal(err)
	}
	statuses, err := store.Status(ctx, plugin, []Declared{example})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(statuses)
	if strings.Contains(string(encoded), "secret-value-xyz") || !strings.Contains(string(encoded), `"state":"set"`) {
		t.Fatalf("status = %s", encoded)
	}
}
