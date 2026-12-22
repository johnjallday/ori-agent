package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/mailboxvault"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/pluginkeys"
	"github.com/johnjallday/ori-agent/internal/vault"
)

const (
	proofTestPassword = "made-up-vault-password"
	proofTestCode     = "made-up-code-4186"
)

// proofTestCall sends one request over a real socket, through the request
// guard, and returns the status and the body.
func proofTestCall(t *testing.T, client *http.Client, method, target string, body any, header map[string]string) (int, string) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(t.Context(), method, target, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	for name, value := range header {
		req.Header.Set(name, value)
	}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(data)
}

func newProofTestListener(t *testing.T, b *ServerBuilder) (string, *http.Client) {
	t.Helper()
	listener := httptest.NewServer(b.server.HTTPServer("127.0.0.1:8765").Handler)
	t.Cleanup(listener.Close)
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return listener.URL, &http.Client{Jar: jar}
}

// A browser's own cookie jar, the listener's guard and the vault's proof
// together: only the browser that typed the password reads, only from Ori's
// own pages, and the cookie never reaches the route plugin surfaces save to.
func TestVaultProof_ThroughTheGuardedListener(t *testing.T) {
	b := newBuiltTestBuilder(t, "")
	base, browser := newProofTestListener(t, b)
	program := &http.Client{}

	item := vault.Vault{Name: "Personal"}
	if err := b.vaultStore.CreateVault(t.Context(), &item, proofTestPassword); err != nil {
		t.Fatal(err)
	}
	record := vault.Record{VaultID: item.ID, Type: "secret", Label: "Door", Payload: json.RawMessage(`{"value":"` + proofTestCode + `"}`)}
	if err := b.vaultStore.CreateRecord(t.Context(), &record, vault.AccessContext{}); err != nil {
		t.Fatal(err)
	}
	read := base + "/api/vault/records/" + record.ID

	if status, body := proofTestCall(t, browser, http.MethodGet, read, nil, nil); status != http.StatusForbidden || strings.Contains(body, proofTestCode) {
		t.Fatalf("read before the password: %d %s", status, body)
	}
	unlock := map[string]string{"vault_id": item.ID, "vault_password": proofTestPassword}
	if status, body := proofTestCall(t, browser, http.MethodPost, base+"/api/vault/unlock", unlock, nil); status != http.StatusOK {
		t.Fatalf("unlock: %d %s", status, body)
	}
	if status, body := proofTestCall(t, browser, http.MethodGet, read, nil, map[string]string{"Sec-Fetch-Site": "same-origin"}); status != http.StatusOK || !strings.Contains(body, proofTestCode) {
		t.Fatalf("read after the password: %d %s", status, body)
	}
	if status, body := proofTestCall(t, program, http.MethodGet, read, nil, nil); status != http.StatusForbidden || strings.Contains(body, proofTestCode) {
		t.Fatalf("a program read an open vault: %d %s", status, body)
	}
	for name, header := range map[string]map[string]string{
		"another site":              {"Sec-Fetch-Site": "cross-site", "Origin": "https://example.com"},
		"another port on this host": {"Sec-Fetch-Site": "same-site"},
	} {
		if status, body := proofTestCall(t, browser, http.MethodGet, read, nil, header); status != http.StatusForbidden || strings.Contains(body, proofTestCode) {
			t.Errorf("%s read with the browser's cookie: %d %s", name, status, body)
		}
	}

	cookiesFor := func(path string) int {
		target, err := url.Parse(base + path)
		if err != nil {
			t.Fatal(err)
		}
		return len(browser.Jar.Cookies(target))
	}
	if cookiesFor("/api/vault/records") != 1 {
		t.Fatal("the browser does not send the proof to the vault's own routes")
	}
	// A surface's save is refused as soon as any cookie comes with it.
	for _, path := range []string{workspaceRecordPath, "/api/workspace-surfaces/state", "/"} {
		if n := cookiesFor(path); n != 0 {
			t.Errorf("%s gets %d cookies", path, n)
		}
	}
	surface := map[string]string{"Origin": "null", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain"}
	_, before := proofTestCall(t, program, http.MethodPost, base+workspaceRecordPath, map[string]string{"proof": "x"}, surface)
	status, after := proofTestCall(t, browser, http.MethodPost, base+workspaceRecordPath, map[string]string{"proof": "x"}, surface)
	if strings.Contains(after, "request_refused") || after != before {
		t.Fatalf("a surface save changed after an unlock: %d %s, before: %s", status, after, before)
	}
}

// Ori's own readers go to the store, not through the routes, so none of them
// needs a browser's proof.
func TestVaultProof_OrisOwnReadersNeedNone(t *testing.T) {
	b := newBuiltTestBuilder(t, "")
	base, _ := newProofTestListener(t, b)
	ctx := context.Background()
	item := vault.Vault{Name: "Personal"}
	if err := b.vaultStore.CreateVault(ctx, &item, proofTestPassword); err != nil {
		t.Fatal(err)
	}

	account, err := b.vaultStore.CreateEmailAccount(ctx, vault.EmailAccountInput{
		VaultID: item.ID, Provider: vault.EmailProviderIMAPSMTP, AuthType: vault.EmailAuthTypeAppPassword,
		EmailAddress: "me@example.test", IMAPHost: "imap.example.test", SMTPHost: "smtp.example.test",
		Credentials: vault.EmailAccountCredentials{Password: proofTestCode},
	})
	if err != nil {
		t.Fatal(err)
	}
	login, err := mailboxvault.NewLoginResolver(b.vaultStore).IMAPCredentials(ctx, account.ID)
	if err != nil || login.Password != proofTestCode {
		t.Fatalf("mail login: %v", err)
	}

	keys := pluginkeys.New(b.vaultStore)
	key := pluginkeys.Declared{Key: outsidefetch.Key{ID: "example", Host: "api.example.test", Header: "Authorization"}, Label: "Example"}
	if _, err := keys.Put(ctx, "example-plugin", key, proofTestCode, item.ID); err != nil {
		t.Fatal(err)
	}
	if found, err := keys.Lookup(ctx, "example-plugin", key.Key); err != nil || found.Value != proofTestCode {
		t.Fatalf("plugin key: %v", err)
	}

	signIns := newVaultMCPCredentialStore(b.vaultStore)
	if err := signIns.SaveCredential(ctx, mcp.RemoteCredential{AuthRef: "ref", ServerName: "example", AccessToken: proofTestCode}); err != nil {
		t.Fatal(err)
	}
	if found, ok, err := signIns.LoadCredential(ctx, "ref"); err != nil || !ok || found.AccessToken != proofTestCode {
		t.Fatalf("MCP sign-in: %v %v", ok, err)
	}

	workspaceID := uuid.NewString()
	kept := vault.Record{VaultID: item.ID, WorkspaceID: workspaceID, Type: "secret", Label: "Backup", Payload: json.RawMessage(`{"value":"` + proofTestCode + `"}`)}
	if err := b.vaultStore.CreateRecord(ctx, &kept, vault.AccessContext{}); err != nil {
		t.Fatal(err)
	}
	allow := func(context.Context) error { return nil }
	ref, err := b.vaultStore.DescribeBackupSecret(ctx, vault.BackupSecretReference{VaultID: item.ID, RecordID: kept.ID, WorkspaceID: workspaceID}, allow)
	if err != nil {
		t.Fatalf("describe the backup secret: %v", err)
	}
	used := ""
	if err := b.vaultStore.UseBackupSecret(ctx, ref, allow, func(value []byte) error { used = string(value); return nil }); err != nil || used != proofTestCode {
		t.Fatalf("backup secret: %v", err)
	}

	// The routes the setup pages use still list the account, never its login,
	// and a program that asks for the records by id gets none of the four.
	program := &http.Client{}
	status, body := proofTestCall(t, program, http.MethodGet, base+"/api/vault/email-accounts?vault_id="+item.ID, nil, nil)
	if status != http.StatusOK || !strings.Contains(body, "me@example.test") || strings.Contains(body, proofTestCode) {
		t.Fatalf("listed accounts: %d %s", status, body)
	}
	records, err := b.vaultStore.ListRecords(ctx, vault.RecordFilter{VaultID: item.ID}, vault.AccessContext{})
	if err != nil || len(records) != 4 {
		t.Fatalf("want 4 records, got %d: %v", len(records), err)
	}
	for _, record := range records {
		if status, body := proofTestCall(t, program, http.MethodGet, base+"/api/vault/records/"+record.ID, nil, nil); status != http.StatusForbidden || strings.Contains(body, proofTestCode) {
			t.Errorf("%s: %d %s", record.Type, status, body)
		}
	}
}
