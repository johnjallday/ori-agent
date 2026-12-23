package vault

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestPasswordLengthCountsWhatAPersonSees(t *testing.T) {
	for name, tc := range map[string]struct {
		password string
		want     int
	}{
		"nothing":                      {"", 0},
		"letters":                      {"abcdefghijkl", 12},
		"space inside counts":          {"ab cd ef gh ", 11},
		"space around does not":        {" \t\u00a0\u3000\u0085abcdefghijk\u2028\n ", 11},
		"accents typed as one":         {strings.Repeat("\u00e9", 6), 6},
		"accents typed apart":          {strings.Repeat("e\u0301", 6), 6},
		"a mark no letter joins":       {strings.Repeat("x\u0301", 3), 3},
		"Hangul":                       {"\ube44\ubc00\ubc88\ud638", 4},
		"Hangul taken apart":           {"\u1107\u1175\u1106\u1175\u11af\u1107\u1165\u11ab\u1112\u1169", 4},
		"emoji":                        {strings.Repeat("\U0001f600", 6), 6},
		"a heart with its style mark":  {"\u2764\ufe0f", 1},
		"thumbs with a skin tone":      {strings.Repeat("\U0001f44d\U0001f3fd", 6), 6},
		"flags":                        {strings.Repeat("\U0001f1f0\U0001f1f7", 6), 6},
		"families joined of three":     {strings.Repeat("\U0001f468\u200d\U0001f469\u200d\U0001f467", 4), 4},
		"unseen characters":            {"ab\u200b\u200d\u2060\ufeffcd", 4},
		"nothing but unseen ones":      {strings.Repeat("\u200b", 20), 0},
		"unseen ones around the space": {"\u200b abcd \u200b", 4},
	} {
		t.Run(name, func(t *testing.T) {
			if got := passwordLength(tc.password); got != tc.want {
				t.Fatalf("got %d, want %d", got, tc.want)
			}
		})
	}
}

func vaultFiles(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir + "/vaults")
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	return len(entries)
}

func TestAShortNewPasswordIsRefusedAndLeavesNothing(t *testing.T) {
	db, dir := newKeyringFixture(t)
	store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir})
	const short, long = "elevenchars", "twelve chars"
	none := func(step string, vaults int) {
		t.Helper()
		list, err := store.ListVaults(t.Context())
		if err != nil || len(list) != vaults || vaultFiles(t, dir) != vaults {
			t.Fatalf("%s left %d vaults and %d files: %v", step, len(list), vaultFiles(t, dir), err)
		}
	}

	item := Vault{Name: "Personal"}
	if err := store.CreateVault(t.Context(), &item, short); !errors.Is(err, ErrVaultPasswordTooShort) || !strings.Contains(err.Error(), "at least 12 characters") {
		t.Fatalf("a new vault: %v", err)
	}
	none("the refused vault", 0)
	if err := store.CreateVault(t.Context(), &item, long); err != nil {
		t.Fatal(err)
	}
	if err := store.CreateRecord(t.Context(), &Record{VaultID: item.ID, Type: "secret", Label: "Code", Payload: json.RawMessage(`{"value":"x"}`)}, AccessContext{}); err != nil {
		t.Fatal(err)
	}

	export := ExportRequest{VaultID: item.ID, Password: short, VaultPassword: "wrong"}
	for range 10 {
		// Refused before the vault's own password is tried, so it is no try.
		if _, err := store.Export(t.Context(), export); !errors.Is(err, ErrExportPasswordTooShort) || !strings.Contains(err.Error(), "at least 12 characters") {
			t.Fatalf("an export: %v", err)
		}
	}
	export.Password, export.VaultPassword = "  "+long+"  ", long
	bundle, err := store.Export(t.Context(), export)
	if err != nil {
		t.Fatal(err)
	}

	restore := ImportRequest{Bundle: *bundle, Password: long, NewVaultName: "Again", NewVaultPassword: short, Preview: true}
	if _, err := store.Import(t.Context(), restore); !errors.Is(err, ErrVaultPasswordTooShort) {
		t.Fatalf("a preview: %v", err)
	}
	restore.Preview = false
	if _, err := store.Import(t.Context(), restore); !errors.Is(err, ErrVaultPasswordTooShort) {
		t.Fatalf("an import: %v", err)
	}
	none("the refused import", 1)
	// Into a vault that is there already, no password is chosen.
	restore.TargetVaultID = item.ID
	if _, err := store.Import(t.Context(), restore); err != nil {
		t.Fatal(err)
	}
	restore.TargetVaultID, restore.NewVaultPassword = "", long
	if _, err := store.Import(t.Context(), restore); err != nil {
		t.Fatal(err)
	}
	none("the import", 2)
}

func TestAVaultAndAFileWithAShortPasswordFromBeforeTheRuleStillWork(t *testing.T) {
	store, db := newTestVaultStore(t)
	defer func() { _ = db.Close() }()
	item := createTestVault(t, t.Context(), store, "Old")
	const old = "short"

	// Give the vault the password an earlier build would have taken.
	store.mu.RLock()
	dek := append([]byte(nil), store.cachedDEKs[item.ID]...)
	store.mu.RUnlock()
	salt, nonce, ciphertext, err := wrapVaultDataEncryptionKey(old, dek)
	if err != nil {
		t.Fatal(err)
	}
	file, err := store.openVaultContentDB(t.Context(), item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.ExecContext(t.Context(), `UPDATE vault_metadata SET key_salt = ?, key_nonce = ?, key_ciphertext = ?`, salt, nonce, ciphertext); err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	if err := store.Lock(t.Context(), item.ID); err != nil {
		t.Fatal(err)
	}
	if err := store.Unlock(t.Context(), item.ID, testVaultPassword); !errors.Is(err, ErrVaultPasswordInvalid) {
		t.Fatalf("the password was not changed: %v", err)
	}
	if err := store.Unlock(t.Context(), item.ID, old); err != nil {
		t.Fatalf("unlock: %v", err)
	}
	if _, err := store.Export(t.Context(), ExportRequest{VaultID: item.ID, Password: "bundle-password", VaultPassword: old}); err != nil {
		t.Fatalf("export: %v", err)
	}

	fileSalt := []byte("fixture-salt-123")
	fileNonce, sealed, err := encryptJSON(derivePassphraseKey(old, fileSalt), exportEnvelope{VaultName: "Older"})
	if err != nil {
		t.Fatal(err)
	}
	bundle := ExportBundle{Version: 1, Salt: base64.StdEncoding.EncodeToString(fileSalt), Nonce: fileNonce, Ciphertext: sealed}
	if _, err := store.Import(t.Context(), ImportRequest{Bundle: bundle, Password: old, NewVaultPassword: "a longer password"}); err != nil {
		t.Fatalf("import: %v", err)
	}
}
