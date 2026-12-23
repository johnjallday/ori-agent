package vault

import (
	"context"
	"errors"
	"testing"
)

// What Ori keeps of contact changes lives and goes with the connection.
func TestContactChanges_LiveBesideTheConnection(t *testing.T) {
	ctx := context.Background()
	db, dir := newKeyringFixture(t)
	store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
	putAway := func() error {
		return store.UpdateContactChanges(ctx, "robin", func(kept *ContactChanges) bool {
			kept.NotNow = append(kept.NotNow, ContactChangeRef{Kind: "contact", Number: "+15550199145"})
			return true
		})
	}
	count := func() int {
		kept, err := store.ReadContactChanges(ctx, "robin")
		if err != nil {
			t.Fatal(err)
		}
		return len(kept.NotNow)
	}
	if err := putAway(); !errors.Is(err, ErrRecordNotFound) || count() != 0 {
		t.Fatalf("kept without a connection: %v", err)
	}
	first, err := NewKeyring(store, NewMemorySecretStore()).EnsureVault(ctx, "Ori sign-ins")
	if err != nil {
		t.Fatal(err)
	}
	login := BeeperLogin{Address: "http://127.0.0.1:18373", Token: "made-up", Scope: "read"}
	if err := store.SaveBeeperLogin(ctx, first, "robin", login); err != nil {
		t.Fatal(err)
	}
	for want := 1; want <= 2; want++ {
		if err := putAway(); err != nil || count() != want {
			t.Fatalf("%v, %d kept", err, count())
		}
	}
	// A new token, then a new vault.
	if err := store.SaveBeeperLogin(ctx, first, "robin", login); err != nil || count() != 2 {
		t.Fatalf("%v, %d kept", err, count())
	}
	second, err := NewKeyring(store, NewMemorySecretStore()).EnsureVault(ctx, "Ori sign-ins")
	if err != nil || second == first {
		t.Fatal(err)
	}
	if err := store.SaveBeeperLogin(ctx, second, "robin", login); err != nil || count() != 2 {
		t.Fatalf("%v, %d kept", err, count())
	}
	if rows, err := store.contactChangesRows(ctx, "robin"); err != nil || len(rows) != 1 || rows[0].vaultID != second {
		t.Fatalf("%v %+v", err, rows)
	}
	// Disconnect, also while the vault is locked.
	locked := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
	if err := locked.DeleteBeeperLogin(ctx, "robin"); err != nil || count() != 0 {
		t.Fatalf("%v, %d kept after a disconnect", err, count())
	}
}
