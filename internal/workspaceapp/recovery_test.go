package workspaceapp

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestRecoveryPrivateOnlyAndDraft(t *testing.T) {
	h, c := fixture(t)
	ctx := t.Context()
	r := httptest.NewRequest("POST", "http://localhost:8931/api/vault/export", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	if h.RecoveryCatalog(r) != nil {
		t.Fatal("accepted missing origin")
	}
	r.Header.Set("Origin", "http://localhost:8931")
	catalog := h.RecoveryCatalog(r)
	if catalog == nil || len(catalog.Workspaces) != 2 {
		t.Fatal("incorrect owner catalog")
	}
	state := []byte(`{"records":[{"id":"fictional","values":{"name":"Private statement"}}],"routine":{"mode":"daily"},"pending":{"notice":true},"wanted":{"notice":true},"decision_links":{"old":"notice"},"reviews":{"kept":"reviewed"},"sources":{"test":{"mode":"ask"}}}`)
	for n := range int64(2) {
		if _, _, err := h.Vault.WorkspaceApp(ctx, c.Vault, "local", c.Workspace, n, state); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := h.Vault.WorkspaceDesignDraft(ctx, c.Vault, "local", c.Workspace, 0, []byte(`{"base":2,"id":"private-draft"}`)); err != nil {
		t.Fatal(err)
	}
	for id := range catalog.Workspaces {
		if id != c.Workspace {
			// Cancelling a draft writes a JSON null to keep its CAS revision.
			if _, _, err := h.Vault.WorkspaceDesignDraft(ctx, c.Vault, "local", id, 0, []byte(`null`)); err != nil {
				t.Fatal(err)
			}
		}
	}
	incarnation := catalog.Workspaces[c.Workspace].Created.UTC().Format(time.RFC3339Nano)
	view, _ := h.Vault.WorkspaceView(ctx, c.Vault)
	if _, _, err := h.Vault.WorkspaceSource(view, c.Vault, "local", c.Workspace, incarnation, 0, []byte(`{"marker":"nonportable-source"}`)); err != nil {
		t.Fatal(err)
	}
	list, err := h.Vault.ListVaults(ctx)
	if err != nil || list[0].PrivateItems != 4 || list[0].RecordCount != 0 {
		t.Fatal(list, err)
	}
	req := vault.ExportRequest{VaultID: c.Vault, Password: "fictional export", VaultPassword: "fixture-only-password"}
	if _, err = h.Vault.Export(ctx, req); !errors.Is(err, vault.ErrRecoveryConflict) {
		t.Fatal(err)
	}
	req.Recovery = catalog
	b, err := h.Vault.Export(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := vault.DecryptExportBundle(*b, req.Password)
	if err != nil || bytes.Contains(plain, []byte("nonportable-source")) {
		t.Fatal("source included in export", err)
	}
	wire, _ := json.Marshal(b)
	if bytes.Contains(wire, []byte("Private statement")) || bytes.Contains(wire, []byte("private-draft")) {
		t.Fatal("clear data in export")
	}
	restore := vault.ImportRequest{Bundle: *b, Password: "incorrect", NewVaultPassword: "fictional password", NewVaultName: "Recovered", Recovery: catalog, Preview: true}
	if _, err = h.Vault.Import(ctx, restore); !errors.Is(err, vault.ErrImportPasswordInvalid) {
		t.Fatal(err)
	}
	restore.Password = req.Password
	review, err := h.Vault.Import(ctx, restore)
	if err != nil || review.Collections != 1 || review.Drafts != 1 {
		t.Fatal(review, err)
	}
	restore.TargetVaultID = c.Vault
	review, err = h.Vault.Import(ctx, restore)
	if err != nil || review.Conflict == "" {
		t.Fatal(review, err)
	}
	restore.Preview = false
	restore.ConfirmPrivate = true
	if _, err = h.Vault.Import(ctx, restore); !errors.Is(err, vault.ErrRecoveryConflict) {
		t.Fatal(err)
	}
	restore.TargetVaultID = ""
	catalog.Owner = "other"
	if _, err = h.Vault.Import(ctx, restore); !errors.Is(err, vault.ErrRecoveryConflict) {
		t.Fatal(err)
	}
	catalog.Owner = "local"
	original := catalog.Workspaces[c.Workspace]
	catalog.Workspaces[c.Workspace] = vault.RecoveryWorkspace{Created: time.Now()}
	if _, err = h.Vault.Import(ctx, restore); !errors.Is(err, vault.ErrRecoveryConflict) {
		t.Fatal(err)
	}
	catalog.Workspaces[c.Workspace] = original
	if list, _ = h.Vault.ListVaults(ctx); len(list) != 1 {
		t.Fatal("preview or conflict created a Vault")
	}
	result, err := h.Vault.Import(ctx, restore)
	if err != nil {
		t.Fatal(err)
	}
	id := result.Vault.ID
	view, _ = h.Vault.WorkspaceView(ctx, id)
	if _, n, err := h.Vault.WorkspaceSource(view, id, "local", c.Workspace, incarnation, 0, nil); err != nil || n != 0 {
		t.Fatal("restored a source connection", err)
	}
	locations, err := h.Vault.PrivateIndex(ctx, id, catalog)
	if err != nil || len(locations) != 2 || locations[0].Draft == locations[1].Draft || locations[0].ID != c.Workspace || locations[1].ID != c.Workspace {
		t.Fatal(locations, err)
	}
	data, n, err := h.Vault.WorkspaceApp(ctx, id, "local", c.Workspace, 0, nil)
	var s State
	if err != nil || n != 2 || json.Unmarshal(data, &s) != nil || s.Routine != nil || len(s.Pending)+len(s.Wanted)+len(s.Sources)+len(s.DecisionLinks) > 0 || s.Reviews["kept"] != "reviewed" || len(s.Records) != 1 || s.Records[0].Values["name"] != "Private statement" {
		t.Fatal("bad state", err)
	}
	data, n, err = h.Vault.WorkspaceDesignDraft(ctx, id, "local", c.Workspace, 0, nil)
	var draft designDraft
	if err != nil || n != 1 || json.Unmarshal(data, &draft) != nil || draft.ID != "private-draft" || draft.Base != 2 {
		t.Fatal("bad draft", err)
	}
	if err = h.Vault.Lock(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err = h.Vault.PrivateIndex(ctx, id, catalog); !errors.Is(err, vault.ErrVaultLocked) {
		t.Fatal(err)
	}
}

func TestRememberedEmailNotOfferedForNewCollection(t *testing.T) {
	h, c := fixture(t)
	ctx := t.Context()
	ring := vault.NewKeyring(h.Vault, vault.NewMemorySecretStore())
	id, err := ring.EnsureVault(ctx, "Renamed")
	if err != nil {
		t.Fatal(err)
	}
	items, err := h.Vault.ListVaults(ctx)
	if err != nil || len(items) != 2 {
		t.Fatal(err)
	}
	for _, v := range items {
		if v.AutoUnlock != (v.ID == id) {
			t.Fatal("wrong policy")
		}
	}
	if h.Vault.HasPrivateScope(ctx, id, "local", c.Workspace) {
		t.Fatal("empty mail Vault offered")
	}
	if _, _, err = h.Vault.WorkspaceApp(ctx, id, "local", c.Workspace, 0, []byte(`{}`)); err != nil || !h.Vault.HasPrivateScope(ctx, id, "local", c.Workspace) {
		t.Fatal("existing collection unreachable", err)
	}
}
