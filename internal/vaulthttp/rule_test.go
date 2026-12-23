package vaulthttp

import (
	"net/http"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestAShortNewPasswordIsRefusedInWords(t *testing.T) {
	handler, store, item, vaultFile, _, _ := newContentsFixture(t)
	browser := unlockedBrowser(t, handler, item.ID)
	bundle, err := store.Export(t.Context(), vault.ExportRequest{VaultID: item.ID, Password: "bundle-password", VaultPassword: testVaultPassword})
	if err != nil {
		t.Fatal(err)
	}
	restore := map[string]any{
		"import_password": "bundle-password", "bundle": bundle,
		"create_vault": map[string]any{"name": "Again", "vault_password": "too-short"},
	}
	for name, ask := range map[string]struct {
		url  string
		body map[string]any
	}{
		"a new vault":      {"/api/vault/vaults", map[string]any{"name": "New", "vault_password": "too-short"}},
		"an export":        {"/api/vault/export?vault_id=" + item.ID, map[string]any{"current_vault_password": testVaultPassword, "bundle_password": "too-short", "confirm": true}},
		"an import":        {"/api/vault/import", restore},
		"an import's look": {"/api/vault/import?preview=true", restore},
	} {
		rec := performJSONRequest(t, browser, http.MethodPost, ask.url, ask.body)
		var got struct {
			Error string `json:"error"`
		}
		decodeJSONBody(t, rec, &got)
		if rec.Code != http.StatusBadRequest || !strings.Contains(got.Error, "at least 12 characters") || strings.Contains(rec.Body.String(), "too-short") {
			t.Errorf("%s: got %d: %s", name, rec.Code, rec.Body.String())
		}
	}
	if vaults, err := store.ListVaults(t.Context()); err != nil || len(vaults) != 1 {
		t.Fatalf("left behind: %+v, %v", vaults, err)
	}
	if denied := strings.Join(deniedReads(t, vaultFile), "\n"); denied != `export {"reason":"password_too_short"}` {
		t.Fatalf("audit log:\n%s", denied)
	}
}
