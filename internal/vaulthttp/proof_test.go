package vaulthttp

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/vault"
)

// testBrowser is a handler as one browser sees it: it keeps the cookies it is
// given and sends them back. A bare Handler is a program with no cookies.
type testBrowser struct {
	handler http.Handler
	cookies map[string]*http.Cookie
}

func newTestBrowser(handler http.Handler) *testBrowser {
	return &testBrowser{handler: handler, cookies: map[string]*http.Cookie{}}
}

func (b *testBrowser) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	for _, cookie := range b.cookies {
		if strings.HasPrefix(r.URL.Path, cookie.Path) {
			r.AddCookie(cookie)
		}
	}
	rec := httptest.NewRecorder()
	b.handler.ServeHTTP(rec, r)
	for _, cookie := range rec.Result().Cookies() {
		b.cookies[cookie.Name] = cookie
	}
	for name, values := range rec.Header() {
		w.Header()[name] = values
	}
	w.WriteHeader(rec.Code)
	_, _ = w.Write(rec.Body.Bytes())
}

func (b *testBrowser) unlock(t *testing.T, vaultID, password string) *httptest.ResponseRecorder {
	t.Helper()
	return performJSONRequest(t, b, http.MethodPost, "/api/vault/unlock", map[string]any{"vault_id": vaultID, "vault_password": password})
}

func unlockedBrowser(t *testing.T, handler http.Handler, vaultID string) *testBrowser {
	t.Helper()
	browser := newTestBrowser(handler)
	if rec := browser.unlock(t, vaultID, testVaultPassword); rec.Code != http.StatusOK {
		t.Fatalf("unlock: got %d: %s", rec.Code, rec.Body.String())
	}
	return browser
}

const madeUpCode = "made-up-code-7731"

// newContentsFixture is one open vault holding a record with a made-up code and
// an attached file whose bytes are that code too.
func newContentsFixture(t *testing.T) (*Handler, *vault.Store, vault.Vault, string, string, string) {
	t.Helper()
	handler, store, db, dir := newTestHandlerWithVaultFilesDir(t, nil)
	t.Cleanup(func() { _ = db.Close() })
	item := createHandlerVault(t, store, "Personal")
	record := &vault.Record{
		VaultID: item.ID, Type: "secret", Label: "Door code", FolderPath: "Home", Tags: []string{"door"},
		Payload: json.RawMessage(`{"value":"` + madeUpCode + `","username":"` + madeUpCode + `"}`),
	}
	if err := store.CreateRecord(t.Context(), record, vault.AccessContext{}); err != nil {
		t.Fatal(err)
	}
	file, err := store.AddRecordAttachment(t.Context(), record.ID, vault.RecordAttachment{Name: "door.txt", MimeType: "text/plain"}, []byte(madeUpCode), vault.AccessContext{})
	if err != nil {
		t.Fatal(err)
	}
	recordURL := "/api/vault/records/" + record.ID
	return handler, store, item, absoluteVaultFilePath(dir, item), recordURL, recordURL + "/attachments/" + file.ID
}

func get(t *testing.T, handler http.Handler, url string) *httptest.ResponseRecorder {
	t.Helper()
	return performJSONRequest(t, handler, http.MethodGet, url, nil)
}

func refusalCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	if strings.Contains(rec.Body.String(), madeUpCode) {
		t.Fatalf("a refusal holds the contents: %s", rec.Body.String())
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("want a refusal, got %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Code string `json:"code"`
	}
	decodeJSONBody(t, rec, &body)
	return body.Code
}

func contentsAccessOf(t *testing.T, handler http.Handler, vaultID string) string {
	t.Helper()
	var status struct {
		ContentsAccess string `json:"contents_access"`
	}
	decodeJSONBody(t, get(t, handler, "/api/vault/status?vault_id="+vaultID), &status)
	var list struct {
		Vaults []struct {
			ID             string `json:"id"`
			ContentsAccess string `json:"contents_access"`
		} `json:"vaults"`
	}
	decodeJSONBody(t, get(t, handler, "/api/vault/vaults"), &list)
	for _, item := range list.Vaults {
		if item.ID == vaultID && item.ContentsAccess != status.ContentsAccess {
			t.Fatalf("status says %q and the vault list says %q", status.ContentsAccess, item.ContentsAccess)
		}
	}
	return status.ContentsAccess
}

func deniedReads(t *testing.T, vaultFile string) []string {
	t.Helper()
	db, err := sql.Open("sqlite", vaultFile)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	rows, err := db.Query(`SELECT action, details, record_id FROM vault_audit_events WHERE outcome='denied' ORDER BY rowid`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var action, details, record string
		if err := rows.Scan(&action, &details, &record); err != nil {
			t.Fatal(err)
		}
		if record == "" && action != "export" {
			t.Fatalf("the refused %s names no record", action)
		}
		out = append(out, action+" "+details)
	}
	return out
}

func TestContentsAreRefusedToAProgramWithoutTheProof(t *testing.T) {
	handler, _, item, vaultFile, recordURL, fileURL := newContentsFixture(t)

	for _, url := range []string{
		recordURL, fileURL,
		recordURL + "?actor_type=user", recordURL + "?actor_type=user&actor_id=me&workspace_id=ws",
		fileURL + "?actor_type=user&vault_id=" + item.ID,
	} {
		rec := get(t, handler, url)
		if code := refusalCode(t, rec); code != codeProofRequired {
			t.Fatalf("%s: code %q", url, code)
		}
		if len(rec.Result().Cookies()) != 0 {
			t.Fatalf("%s: a refusal set a cookie", url)
		}
	}

	// The name, type, tags and folder, and nothing more.
	var refused struct {
		Details map[string]map[string]any `json:"details"`
	}
	decodeJSONBody(t, get(t, handler, recordURL), &refused)
	record := refused.Details["record"]
	if record["label"] != "Door code" || record["type"] != "secret" || record["folder_path"] != "Home" || len(record["tags"].([]any)) != 1 {
		t.Fatalf("refusal details = %v", record)
	}
	if len(record) != 6 {
		t.Fatalf("refusal says more than the names: %v", record)
	}
	if got := contentsAccessOf(t, handler, item.ID); got != contentsPassword {
		t.Fatalf("contents_access = %q", got)
	}

	denied := deniedReads(t, vaultFile)
	if len(denied) != 6 || denied[0] != `read {"reason":"no_password_proof"}` || denied[1] != `attachment.read {"reason":"no_password_proof"}` {
		t.Fatalf("audit log of refused reads = %v", denied)
	}
}

func TestAnswersToACreateOrAChangeHoldNoContents(t *testing.T) {
	handler, _, item, _, recordURL, _ := newContentsFixture(t)
	browser := unlockedBrowser(t, handler, item.ID)

	for name, caller := range map[string]http.Handler{"a program": handler, "the browser with the proof": browser} {
		answers := map[string]*httptest.ResponseRecorder{
			"rename": performJSONRequest(t, caller, http.MethodPatch, recordURL, map[string]any{"label": "Renamed", "actor_type": "user"}),
			"create": performJSONRequest(t, caller, http.MethodPost, "/api/vault/records", map[string]any{
				"vault_id": item.ID, "type": "secret", "label": "Second", "payload": map[string]any{"value": madeUpCode},
			}),
		}
		for action, rec := range answers {
			if rec.Code >= 300 {
				t.Fatalf("%s by %s: got %d: %s", action, name, rec.Code, rec.Body.String())
			}
			// No payload at all: an empty one would read as an empty record.
			if body := rec.Body.String(); strings.Contains(body, madeUpCode) || strings.Contains(body, "payload") {
				t.Fatalf("%s by %s answers contents: %s", action, name, body)
			}
		}
	}
	if rec := get(t, browser, recordURL); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), madeUpCode) || !strings.Contains(rec.Body.String(), "Renamed") {
		t.Fatalf("the rename lost the contents: %d %s", rec.Code, rec.Body.String())
	}
}

func TestEachBrowserThatTypesThePasswordHasItsOwnProof(t *testing.T) {
	handler, _, item, _, recordURL, fileURL := newContentsFixture(t)
	first := unlockedBrowser(t, handler, item.ID)

	second := newTestBrowser(handler)
	refusalCode(t, get(t, second, recordURL))
	if rec := second.unlock(t, item.ID, "wrong"); rec.Code != http.StatusUnauthorized || len(second.cookies) != 0 {
		t.Fatalf("a wrong password: got %d and %d cookies", rec.Code, len(second.cookies))
	}
	refusalCode(t, get(t, second, recordURL))
	second.unlock(t, item.ID, testVaultPassword)

	for name, browser := range map[string]*testBrowser{"first": first, "second": second} {
		if rec := get(t, browser, recordURL); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), madeUpCode) {
			t.Fatalf("%s browser: got %d: %s", name, rec.Code, rec.Body.String())
		}
		if rec := get(t, browser, fileURL); rec.Code != http.StatusOK || rec.Body.String() != madeUpCode {
			t.Fatalf("%s browser, file: got %d", name, rec.Code)
		}
		if got := contentsAccessOf(t, browser, item.ID); got != contentsGranted {
			t.Fatalf("%s browser: contents_access = %q", name, got)
		}
	}

	// A wrong password takes nothing away, and a right one replaces the proof.
	first.unlock(t, item.ID, "wrong")
	if rec := get(t, first, recordURL); rec.Code != http.StatusOK {
		t.Fatalf("a wrong password ended the proof: %d", rec.Code)
	}
	old := newTestBrowser(handler)
	for name, cookie := range first.cookies {
		old.cookies[name] = cookie
	}
	first.unlock(t, item.ID, testVaultPassword)
	if rec := get(t, first, recordURL); rec.Code != http.StatusOK {
		t.Fatalf("the replaced proof is not good: %d", rec.Code)
	}
	refusalCode(t, get(t, old, recordURL))
}

func TestAProofServesOnlyItsOwnVault(t *testing.T) {
	handler, store, item, _, recordURL, _ := newContentsFixture(t)
	other := createHandlerVault(t, store, "Another")
	browser := unlockedBrowser(t, handler, other.ID)

	refusalCode(t, get(t, browser, recordURL))
	// Naming the vault the proof is for changes nothing: the record is not in it.
	refusalCode(t, get(t, browser, recordURL+"?vault_id="+other.ID))

	// Nor does sending that proof under the other vault's cookie name.
	forged := newTestBrowser(handler)
	name := proofCookieName(httptest.NewRequest(http.MethodGet, recordURL, nil), item.ID)
	for _, cookie := range browser.cookies {
		forged.cookies[name] = &http.Cookie{Name: name, Value: cookie.Value, Path: cookie.Path}
	}
	refusalCode(t, get(t, forged, recordURL))
}

func TestAProofEndsWithLockAndRestart(t *testing.T) {
	for name, lock := range map[string]func(*testing.T, *Handler, *vault.Store, string) *Handler{
		"lock this vault": func(t *testing.T, h *Handler, _ *vault.Store, id string) *Handler {
			performJSONRequest(t, h, http.MethodPost, "/api/vault/lock?vault_id="+id, map[string]any{})
			return h
		},
		"lock every vault": func(t *testing.T, h *Handler, store *vault.Store, _ string) *Handler {
			if err := store.Lock(context.Background(), ""); err != nil {
				t.Fatal(err)
			}
			return h
		},
		"restart": func(t *testing.T, _ *Handler, store *vault.Store, id string) *Handler {
			if err := store.Lock(context.Background(), id); err != nil {
				t.Fatal(err)
			}
			return NewHandler(store)
		},
	} {
		t.Run(name, func(t *testing.T) {
			handler, store, item, vaultFile, recordURL, fileURL := newContentsFixture(t)
			browser := unlockedBrowser(t, handler, item.ID)
			handler = lock(t, handler, store, item.ID)
			browser.handler = handler

			if rec := get(t, browser, recordURL); rec.Code != http.StatusLocked || strings.Contains(rec.Body.String(), "Door") {
				t.Fatalf("locked: got %d: %s", rec.Code, rec.Body.String())
			}
			if got := deniedReads(t, vaultFile); len(got) != 1 {
				t.Fatalf("the read of a locked vault is not in its audit log: %v", got)
			}

			// Somebody else opens the vault again. The old proof stays dead.
			unlockedBrowser(t, handler, item.ID)
			refusalCode(t, get(t, browser, recordURL))
			refusalCode(t, get(t, browser, fileURL))
			if got := contentsAccessOf(t, browser, item.ID); got != contentsPassword {
				t.Fatalf("contents_access = %q", got)
			}
			browser.unlock(t, item.ID, testVaultPassword)
			if rec := get(t, browser, recordURL); rec.Code != http.StatusOK {
				t.Fatalf("after typing the password again: got %d", rec.Code)
			}
		})
	}
}

func TestLockingOneVaultKeepsTheProofForAnother(t *testing.T) {
	handler, store, item, _, recordURL, _ := newContentsFixture(t)
	other := createHandlerVault(t, store, "Another")
	browser := unlockedBrowser(t, handler, item.ID)
	browser.unlock(t, other.ID, testVaultPassword)
	performJSONRequest(t, browser, http.MethodPost, "/api/vault/lock?vault_id="+other.ID, map[string]any{})
	if rec := get(t, browser, recordURL); rec.Code != http.StatusOK {
		t.Fatalf("got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestAPasswordCheckedBeforeALockGivesNoProofAfterIt(t *testing.T) {
	for _, locked := range []string{"v", ""} {
		proofs := newProofStore()
		mark := proofs.mark()
		proofs.end(locked)
		if token := proofs.issue("v", mark); token != "" {
			t.Fatalf("lock of %q: a proof was issued", locked)
		}
		token := proofs.issue("v", proofs.mark())
		if good, _ := proofs.look("v", token); token == "" || !good {
			t.Fatalf("lock of %q: no usable proof afterwards", locked)
		}
		if good, _ := proofs.look("w", token); good {
			t.Fatalf("lock of %q: the proof is good for another vault", locked)
		}
	}
}

func TestAnUnlockThatALockOvertakesGivesNoProof(t *testing.T) {
	handler, store, item, _, _, _ := newContentsFixture(t)
	for _, overtaken := range []bool{true, false} {
		rec := httptest.NewRecorder()
		access, err := handler.proveAfter(rec, httptest.NewRequest(http.MethodPost, "/api/vault/unlock", nil), item.ID, func() error {
			if err := store.Unlock(t.Context(), item.ID, testVaultPassword); err != nil || !overtaken {
				return err
			}
			return store.Lock(t.Context(), item.ID)
		})
		if err != nil {
			t.Fatal(err)
		}
		if gave := len(rec.Result().Cookies()) == 1; gave == overtaken || (access == contentsGranted) == overtaken {
			t.Fatalf("overtaken by a lock: %v, but access is %q and a cookie was set: %v", overtaken, access, gave)
		}
	}
}

func TestAProofEndsWhenTheVaultIsMovedOrRemoved(t *testing.T) {
	for name, change := range map[string]func(*testing.T, http.Handler, string, string){
		"removed, then added again": func(t *testing.T, h http.Handler, id, dir string) {
			if rec := performJSONRequest(t, h, http.MethodDelete, "/api/vault/vaults/"+id, nil); rec.Code != http.StatusOK {
				t.Fatalf("remove: got %d: %s", rec.Code, rec.Body.String())
			}
			if rec := performJSONRequest(t, h, http.MethodPost, "/api/vault/vaults/attach", map[string]any{"package_directory": dir}); rec.Code >= 300 {
				t.Fatalf("add again: got %d: %s", rec.Code, rec.Body.String())
			}
		},
		"relinked": func(t *testing.T, h http.Handler, id, dir string) {
			moved := filepath.Join(t.TempDir(), filepath.Base(dir))
			if err := os.Rename(dir, moved); err != nil {
				t.Fatal(err)
			}
			rec := performJSONRequest(t, h, http.MethodPost, "/api/vault/vaults/"+id+"/relink", map[string]any{
				"storage": map[string]any{"mode": "custom_dir", "directory": moved},
			})
			if rec.Code != http.StatusOK {
				t.Fatalf("relink: got %d: %s", rec.Code, rec.Body.String())
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			handler, _, item, vaultFile, recordURL, _ := newContentsFixture(t)
			browser := unlockedBrowser(t, handler, item.ID)
			if rec := get(t, browser, recordURL); rec.Code != http.StatusOK {
				t.Fatalf("before: got %d", rec.Code)
			}
			change(t, browser, item.ID, filepath.Dir(vaultFile))
			unlockedBrowser(t, handler, item.ID)
			refusalCode(t, get(t, browser, recordURL))
		})
	}
}

func export(t *testing.T, handler http.Handler, vaultID string, fields map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{"vault_id": vaultID, "confirm": true}
	for name, value := range fields {
		body[name] = value
	}
	return performJSONRequest(t, handler, http.MethodPost, "/api/vault/export", body)
}

func TestExportNeedsTheProofAndTheVaultsOwnPassword(t *testing.T) {
	handler, store, item, vaultFile, _, _ := newContentsFixture(t)
	both := map[string]any{"current_vault_password": testVaultPassword, "bundle_password": "bundle-password"}

	// A program that knows the password still has no proof.
	if code := refusalCode(t, export(t, handler, item.ID, both)); code != codeProofRequired {
		t.Fatalf("no proof: code %q", code)
	}
	browser := unlockedBrowser(t, handler, item.ID)
	refused := []struct {
		name   string
		fields map[string]any
		status int
	}{
		{"wrong vault password", map[string]any{"current_vault_password": "wrong", "bundle_password": "bundle-password"}, http.StatusUnauthorized},
		{"passwords swapped", map[string]any{"current_vault_password": "bundle-password", "bundle_password": testVaultPassword}, http.StatusUnauthorized},
		{"no vault password", map[string]any{"bundle_password": "bundle-password"}, http.StatusBadRequest},
		{"no bundle password", map[string]any{"current_vault_password": testVaultPassword}, http.StatusBadRequest},
		{"old shape", map[string]any{"vault_password": testVaultPassword}, http.StatusBadRequest},
		{"old and new", map[string]any{"vault_password": "bundle-password", "current_vault_password": testVaultPassword, "bundle_password": "bundle-password"}, http.StatusBadRequest},
	}
	for _, tc := range refused {
		rec := export(t, browser, item.ID, tc.fields)
		if rec.Code != tc.status || strings.Contains(rec.Body.String(), "ciphertext") {
			t.Fatalf("%s: got %d: %s", tc.name, rec.Code, rec.Body.String())
		}
	}
	if err := store.Lock(t.Context(), item.ID); err != nil {
		t.Fatal(err)
	}
	if rec := export(t, browser, item.ID, both); rec.Code != http.StatusLocked {
		t.Fatalf("locked: got %d: %s", rec.Code, rec.Body.String())
	}
	want := []string{
		`export {"reason":"no_password_proof"}`,
		`export {"reason":"wrong_vault_password"}`, `export {"reason":"wrong_vault_password"}`,
		`export {"reason":"password_missing"}`, `export {"reason":"password_missing"}`,
		`export {"reason":"old_request"}`, `export {"reason":"old_request"}`,
		`export {"reason":"no_password_proof"}`,
	}
	if got := deniedReads(t, vaultFile); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("audit:\n%s", strings.Join(got, "\n"))
	}
	if summary, err := store.Privacy(t.Context(), item.ID); err != nil || summary.LastExport != nil {
		t.Fatalf("a refused export counts as a backup: %v", err)
	}

	// The two passwords do what they are called: the bundle opens with its own.
	browser = unlockedBrowser(t, handler, item.ID)
	rec := export(t, browser, item.ID, both)
	if rec.Code != http.StatusOK {
		t.Fatalf("export: got %d: %s", rec.Code, rec.Body.String())
	}
	var bundle vault.ExportBundle
	decodeJSONBody(t, rec, &bundle)
	if _, err := vault.DecryptExportBundle(bundle, testVaultPassword); err == nil {
		t.Fatal("the vault's own password opens the bundle")
	}
	result, err := store.Import(t.Context(), vault.ImportRequest{Password: "bundle-password", Bundle: bundle, NewVaultName: "Again", NewVaultPassword: "another-password"})
	if err != nil || result.RecordCount != 1 {
		t.Fatalf("import: %+v, %v", result, err)
	}
	if summary, err := store.Privacy(t.Context(), item.ID); err != nil || summary.LastExport == nil {
		t.Fatalf("the allowed export is not the last backup: %v", err)
	}
}

func TestMakingAVaultGivesTheProof(t *testing.T) {
	handler, store, item, _, _, _ := newContentsFixture(t)
	bundle, err := store.Export(t.Context(), vault.ExportRequest{VaultID: item.ID, Password: "bundle-password", VaultPassword: testVaultPassword})
	if err != nil {
		t.Fatal(err)
	}
	browser := newTestBrowser(handler)

	made := performJSONRequest(t, browser, http.MethodPost, "/api/vault/vaults", map[string]any{"name": "Made", "vault_password": testVaultPassword})
	var created struct {
		Vault struct {
			ID             string `json:"id"`
			ContentsAccess string `json:"contents_access"`
		} `json:"vault"`
	}
	decodeJSONBody(t, made, &created)
	if created.Vault.ContentsAccess != contentsGranted || contentsAccessOf(t, browser, created.Vault.ID) != contentsGranted {
		t.Fatalf("made in the page: %s", made.Body.String())
	}

	imported := performJSONRequest(t, browser, http.MethodPost, "/api/vault/import", map[string]any{
		"import_password": "bundle-password", "bundle": bundle,
		"create_vault": map[string]any{"name": "Imported", "vault_password": testVaultPassword},
	})
	var result struct {
		Result vault.ImportResult `json:"result"`
	}
	decodeJSONBody(t, imported, &result)
	if contentsAccessOf(t, browser, result.Result.Vault.ID) != contentsGranted {
		t.Fatalf("made by an import: %s", imported.Body.String())
	}

	// Importing into a vault that exists types no vault password.
	performJSONRequest(t, browser, http.MethodPost, "/api/vault/import", map[string]any{
		"import_password": "bundle-password", "bundle": bundle, "target_vault_id": item.ID,
	})
	if got := contentsAccessOf(t, browser, item.ID); got != contentsPassword {
		t.Fatalf("an import into an open vault: contents_access = %q", got)
	}
}

func TestTheVaultOriOpensByItselfAnswersItsContentsToNobody(t *testing.T) {
	handler, store, db, dir := newTestHandlerWithVaultFilesDir(t, nil)
	defer func() { _ = db.Close() }()
	secrets := vault.NewMemorySecretStore()
	id, err := vault.NewKeyring(store, secrets).EnsureVault(t.Context(), "Ori")
	if err != nil {
		t.Fatal(err)
	}
	record := &vault.Record{VaultID: id, Type: "secret", Label: "Mail", Payload: json.RawMessage(`{"value":"` + madeUpCode + `"}`)}
	if err := store.CreateRecord(t.Context(), record, vault.AccessContext{}); err != nil {
		t.Fatal(err)
	}
	file, err := store.AddRecordAttachment(t.Context(), record.ID, vault.RecordAttachment{Name: "a.txt"}, []byte(madeUpCode), vault.AccessContext{})
	if err != nil {
		t.Fatal(err)
	}

	// Even somebody who has its password gets no proof, and a proof made for it
	// some other way is not honoured.
	raw, err := secrets.Get(vault.SecretKeyRememberedVault)
	if err != nil {
		t.Fatal(err)
	}
	var remembered struct {
		Password string `json:"password"`
	}
	if err := json.Unmarshal([]byte(raw), &remembered); err != nil {
		t.Fatal(err)
	}
	browser := newTestBrowser(handler)
	if rec := browser.unlock(t, id, remembered.Password); rec.Code != http.StatusOK || len(browser.cookies) != 0 {
		t.Fatalf("unlock: got %d and %d cookies", rec.Code, len(browser.cookies))
	}
	name := proofCookieName(httptest.NewRequest(http.MethodGet, "/api/vault/status", nil), id)
	browser.cookies[name] = &http.Cookie{Name: name, Path: proofCookiePath, Value: handler.proofs.issue(id, handler.proofs.mark())}

	recordURL := "/api/vault/records/" + record.ID
	for _, url := range []string{recordURL, recordURL + "/attachments/" + file.ID} {
		if code := refusalCode(t, get(t, browser, url)); code != codeContentsWithheld {
			t.Fatalf("%s: code %q", url, code)
		}
	}
	if got := contentsAccessOf(t, browser, id); got != contentsNever {
		t.Fatalf("contents_access = %q", got)
	}
	if code := refusalCode(t, export(t, browser, id, map[string]any{"current_vault_password": remembered.Password, "bundle_password": "bundle-password"})); code != codeContentsWithheld {
		t.Fatalf("export: code %q", code)
	}
	if rec := performJSONRequest(t, browser, http.MethodDelete, recordURL, nil); rec.Code != http.StatusOK {
		t.Fatalf("its entries can still be removed: got %d", rec.Code)
	}
	for _, line := range deniedReads(t, vaultFileOf(t, store, dir, id)) {
		if !strings.Contains(line, "opened_by_ori") {
			t.Fatalf("audit reason: %s", line)
		}
	}
}

func vaultFileOf(t *testing.T, store *vault.Store, dir, id string) string {
	t.Helper()
	vaults, err := store.ListVaults(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range vaults {
		if item.ID == id {
			return absoluteVaultFilePath(dir, item)
		}
	}
	t.Fatalf("vault %s is not listed", id)
	return ""
}

// The mail account routes show an address, a user name and servers without the
// proof. A record must not become readable by being called a mail account.
func TestARecordCannotBeTurnedIntoAMailAccountToReadIt(t *testing.T) {
	handler, _, item, _, recordURL, _ := newContentsFixture(t)
	refusalCode(t, performJSONRequest(t, handler, http.MethodPatch, recordURL, map[string]any{"type": " Email_Account "}))
	accountURL := strings.Replace(recordURL, "/records/", "/email-accounts/", 1)
	if rec := get(t, handler, accountURL); rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), madeUpCode) {
		t.Fatalf("got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := performJSONRequest(t, handler, http.MethodPatch, recordURL, map[string]any{"type": "personal_note"}); rec.Code != http.StatusOK {
		t.Fatalf("another change of type: got %d", rec.Code)
	}
	browser := unlockedBrowser(t, handler, item.ID)
	if rec := performJSONRequest(t, browser, http.MethodPatch, recordURL, map[string]any{"type": vault.RecordTypeEmailAccount}); rec.Code != http.StatusOK {
		t.Fatalf("with the proof: got %d", rec.Code)
	}
}

// A mail account, an MCP sign-in and a plugin key share field names, and Ori
// sends what they hold to the server they name.
func TestARecordOriUsesKeepsItsTypeWithoutTheProof(t *testing.T) {
	handler, store, item, _, _, _ := newContentsFixture(t)
	types := []string{vault.RecordTypeEmailAccount, vault.RecordTypeMCPOAuth, vault.RecordTypePluginKey, vault.RecordTypeBeeperLogin, vault.RecordTypeBeeperPeople, vault.RecordTypeContactChanges}
	for _, from := range types {
		record := &vault.Record{VaultID: item.ID, Type: from, Label: from, Payload: json.RawMessage(`{"access_token":"` + madeUpCode + `"}`)}
		if err := store.CreateRecord(t.Context(), record, vault.AccessContext{}); err != nil {
			t.Fatal(err)
		}
		url := "/api/vault/records/" + record.ID
		for _, to := range append([]string{"secret", " MCP_OAuth "}, types...) {
			rec := performJSONRequest(t, handler, http.MethodPatch, url, map[string]any{"type": to, "label": "x"})
			if strings.ToLower(strings.TrimSpace(to)) == from {
				if rec.Code != http.StatusOK {
					t.Errorf("%s kept as it is: got %d", from, rec.Code)
				}
				continue
			}
			refusalCode(t, rec)
		}
	}
}

func TestTheProofCookie(t *testing.T) {
	handler, _, item, _, recordURL, _ := newContentsFixture(t)
	unlockAt := func(host string) *http.Cookie {
		req := httptest.NewRequest(http.MethodPost, "/api/vault/unlock", strings.NewReader(`{"vault_password":"`+testVaultPassword+`"}`))
		req.Host = host
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		cookies := rec.Result().Cookies()
		if len(cookies) != 1 {
			t.Fatalf("%s: got %d with %d cookies", host, rec.Code, len(cookies))
		}
		if strings.Contains(rec.Body.String(), cookies[0].Value) {
			t.Fatal("the proof is in the answer, where a page's script could read it")
		}
		return cookies[0]
	}
	cookie := unlockAt("localhost:8765")
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.Path != "/api/vault" || cookie.Domain != "" || cookie.MaxAge != 0 || !cookie.Expires.IsZero() {
		t.Fatalf("cookie = %+v", cookie)
	}
	// Safari drops a Secure cookie from http://localhost.
	if cookie.Secure {
		t.Fatal("Secure over plain http")
	}
	if other := unlockAt("localhost:8931"); other.Name == cookie.Name {
		t.Fatalf("two servers on one host share the cookie %q", cookie.Name)
	}

	for site, want := range map[string]int{"same-origin": 200, "none": 200, "": 200, "same-site": 403, "cross-site": 403} {
		req := httptest.NewRequest(http.MethodGet, recordURL, nil)
		req.Host = "localhost:8765"
		req.AddCookie(cookie)
		if site != "" {
			req.Header.Set("Sec-Fetch-Site", site)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("Sec-Fetch-Site %q: got %d, want %d", site, rec.Code, want)
		}
	}
	if item.ID == "" || strings.Contains(cookie.Name, item.ID) {
		t.Fatalf("cookie name = %q", cookie.Name)
	}
}

func TestAnAttachedFileCannotRunAsAPage(t *testing.T) {
	handler, store, item, _, recordURL, _ := newContentsFixture(t)
	browser := unlockedBrowser(t, handler, item.ID)
	recordID := strings.TrimPrefix(recordURL, "/api/vault/records/")
	for stored, want := range map[string]struct{ contentType, disposition string }{
		"image/png":                         {"image/png", "inline"},
		"image/svg+xml":                     {"image/svg+xml", "attachment"},
		"application/pdf":                   {"application/pdf", "inline"},
		"text/plain; charset=utf-7":         {"text/plain; charset=utf-8", "inline"},
		"text/html":                         {"application/octet-stream", "attachment"},
		"TEXT/HTML; charset=utf-8":          {"application/octet-stream", "attachment"},
		"application/xhtml+xml":             {"application/octet-stream", "attachment"},
		"text/xml":                          {"application/octet-stream", "attachment"},
		"text/javascript":                   {"application/octet-stream", "attachment"},
		"multipart/x-mixed-replace":         {"application/octet-stream", "attachment"},
		"image/png, text/html":              {"application/octet-stream", "attachment"},
		"image/png\r\nContent-Type: x/html": {"application/octet-stream", "attachment"},
	} {
		file, err := store.AddRecordAttachment(t.Context(), recordID, vault.RecordAttachment{Name: "file", MimeType: stored}, []byte("<script>1</script>"), vault.AccessContext{})
		if err != nil {
			t.Fatal(err)
		}
		rec := get(t, browser, recordURL+"/attachments/"+file.ID)
		header := rec.Header()
		if rec.Code != http.StatusOK || header.Get("Content-Type") != want.contentType || !strings.HasPrefix(header.Get("Content-Disposition"), want.disposition) {
			t.Fatalf("%q: got %d, %q, %q", stored, rec.Code, header.Get("Content-Type"), header.Get("Content-Disposition"))
		}
		if header.Get("X-Content-Type-Options") != "nosniff" || header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%q: headers %v", stored, header)
		}
		if want.contentType != "application/pdf" && !strings.HasPrefix(header.Get("Content-Security-Policy"), "sandbox;") {
			t.Fatalf("%q: policy %q", stored, header.Get("Content-Security-Policy"))
		}
	}
}
