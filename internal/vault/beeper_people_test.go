package vault

import (
	"context"
	"testing"
)

// A reconnect can land in a new vault, when the old one's password is gone. The
// list goes with the connection, and one that is locked away never blocks it.
func TestBeeperPeople_FollowTheConnectionToAnotherVault(t *testing.T) {
	for name, locked := range map[string]bool{"open": false, "locked": true} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			db, dir := newKeyringFixture(t)
			store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
			first, err := NewKeyring(store, NewMemorySecretStore()).EnsureVault(ctx, "Ori sign-ins")
			if err != nil {
				t.Fatal(err)
			}
			login := BeeperLogin{Address: "http://127.0.0.1:18373", Token: "made-up", Scope: "read"}
			if err := store.SaveBeeperLogin(ctx, first, "robin", login); err != nil {
				t.Fatal(err)
			}
			pick := func(store *Store, key string) error {
				return store.UpdateBeeperPeople(ctx, "robin", func(kept *BeeperPeople) bool {
					kept.People = append(kept.People, BeeperPerson{Key: key, Name: "Jun Park", Close: true})
					return true
				})
			}
			if err := pick(store, "one"); err != nil {
				t.Fatal(err)
			}
			if locked {
				store = NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
			}
			// The Keychain entry is gone, so this keyring makes a new vault.
			second, err := NewKeyring(store, NewMemorySecretStore()).EnsureVault(ctx, "Ori sign-ins")
			if err != nil || second == first {
				t.Fatalf("%v, the same vault: %v", err, second == first)
			}
			if err := store.SaveBeeperLogin(ctx, second, "robin", login); err != nil {
				t.Fatal(err)
			}
			kept, err := store.ReadBeeperPeople(ctx, "robin")
			if err != nil || (len(kept.People) == 1) == locked {
				t.Fatalf("%v, %d people", err, len(kept.People))
			}
			if err := pick(store, "two"); err != nil {
				t.Fatal(err)
			}
			rows, err := store.beeperPeopleRows(ctx, "robin")
			if err != nil || len(rows) != 1 || rows[0].vaultID != second {
				t.Fatalf("%v %+v", err, rows)
			}
		})
	}
}
