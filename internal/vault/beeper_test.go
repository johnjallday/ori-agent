package vault

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestBeeperLogin_OnePerPersonAndForgottenWhileLocked(t *testing.T) {
	ctx := context.Background()
	db, dir := newKeyringFixture(t)
	secrets := NewMemorySecretStore()
	store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
	vaultID, err := NewKeyring(store, secrets).EnsureVault(ctx, "Ori sign-ins")
	if err != nil {
		t.Fatal(err)
	}

	if _, found, err := store.ReadBeeperLogin(ctx, "robin"); found || err != nil {
		t.Fatalf("before: %v %v", found, err)
	}
	if err := store.UpdateBeeperLogin(ctx, "robin", func(*BeeperLogin) bool { return true }); !errors.Is(err, ErrRecordNotFound) {
		t.Fatalf("update of nothing: %v", err)
	}
	ends := time.Date(2027, 1, 20, 9, 0, 0, 0, time.UTC)
	firstID := ""
	for _, token := range []string{"made-up-1", "made-up-2"} {
		login := BeeperLogin{Address: "http://127.0.0.1:18373", Token: token, Scope: "read", EndsAt: ends}
		if err := store.SaveBeeperLogin(ctx, vaultID, "robin", login); err != nil {
			t.Fatal(err)
		}
		if firstID == "" {
			rows, err := store.beeperLoginRows(ctx, "robin")
			if err != nil || len(rows) != 1 {
				t.Fatalf("%v %v", rows, err)
			}
			firstID = rows[0].recordID
		}
	}
	rows, err := store.beeperLoginRows(ctx, "robin")
	if err != nil || len(rows) != 1 || rows[0].recordID != firstID {
		t.Fatalf("a second connection must replace the first: %v %v", rows, err)
	}
	if err := store.UpdateBeeperLogin(ctx, "robin", func(login *BeeperLogin) bool {
		login.Accounts = []BeeperAccount{{ID: "a", Name: "WhatsApp"}}
		return true
	}); err != nil {
		t.Fatal(err)
	}
	login, found, err := store.ReadBeeperLogin(ctx, "robin")
	if err != nil || !found || login.Token != "made-up-2" || !login.EndsAt.Equal(ends) || len(login.Accounts) != 1 {
		t.Fatalf("read back: found %v, %d accounts, %v", found, len(login.Accounts), err)
	}
	if _, found, _ := store.ReadBeeperLogin(ctx, "someone-else"); found {
		t.Fatal("another person has this connection")
	}

	// A restart: the vault is locked until the keyring opens it.
	after := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
	if _, found, err := after.ReadBeeperLogin(ctx, "robin"); !found || !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("locked: %v %v", found, err)
	}
	if err := after.UpdateBeeperLogin(ctx, "robin", func(*BeeperLogin) bool { return true }); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("update while locked: %v", err)
	}
	if err := after.DeleteBeeperLogin(ctx, "robin"); err != nil {
		t.Fatal(err)
	}
	if err := after.DeleteBeeperLogin(ctx, "robin"); err != nil {
		t.Fatalf("deleting twice: %v", err)
	}
	if _, found, err := store.ReadBeeperLogin(ctx, "robin"); found || err != nil {
		t.Fatalf("after: %v %v", found, err)
	}
}
