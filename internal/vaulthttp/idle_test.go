package vaulthttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

// idleFixture is the contents fixture with a clock the test sets.
type idleFixture struct {
	handler   *Handler
	store     *vault.Store
	vaultID   string
	vaultFile string
	recordURL string
	fileURL   string
	now       time.Time
}

func newIdleFixture(t *testing.T) *idleFixture {
	t.Helper()
	handler, store, item, vaultFile, recordURL, fileURL := newContentsFixture(t)
	f := &idleFixture{
		handler: handler, store: store, vaultID: item.ID, vaultFile: vaultFile,
		recordURL: recordURL, fileURL: fileURL,
		now: time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC),
	}
	handler.proofs.now = func() time.Time { return f.now }
	return f
}

func (f *idleFixture) wait(d time.Duration) { f.now = f.now.Add(d) }

// ended reads the reason without using the proof.
func (f *idleFixture) ended(t *testing.T, browser http.Handler) string {
	t.Helper()
	var status contentsState
	decodeJSONBody(t, get(t, browser, "/api/vault/status?vault_id="+f.vaultID), &status)
	if (status.Access == contentsPassword) != (contentsAccessOf(t, browser, f.vaultID) == contentsPassword) {
		t.Fatal("status and the vault list disagree")
	}
	if status.Access == contentsGranted && status.Ended != "" {
		t.Fatalf("granted, but it says the proof ended: %+v", status)
	}
	return status.Access + " " + status.Ended
}

const (
	stillGood = "granted "
	ranOut    = "password idle"
	neverHad  = "password "
)

func TestAProofIsOverOnceItWasNotUsedForTheIdleTime(t *testing.T) {
	f := newIdleFixture(t)
	browser := unlockedBrowser(t, f.handler, f.vaultID)
	locks := 0
	f.store.AddLockObserver(func(string) { locks++ })

	f.wait(15*time.Minute - time.Second)
	if rec := get(t, browser, f.recordURL); rec.Code != http.StatusOK {
		t.Fatalf("just before: got %d", rec.Code)
	}
	f.wait(15 * time.Minute)
	for range 2 {
		for _, url := range []string{f.recordURL, f.fileURL} {
			rec := get(t, browser, url)
			if code := refusalCode(t, rec); code != codeProofRequired {
				t.Fatalf("%s: code %q", url, code)
			}
			var refused struct {
				Message string `json:"message"`
				Details struct {
					Ended string `json:"contents_ended"`
				} `json:"details"`
			}
			decodeJSONBody(t, rec, &refused)
			if refused.Details.Ended != "idle" || !strings.Contains(refused.Message, "again") {
				t.Fatalf("the refusal does not say why: %s", rec.Body.String())
			}
		}
	}
	if code := refusalCode(t, export(t, browser, f.vaultID, map[string]any{"current_vault_password": testVaultPassword, "bundle_password": "bundle-password"})); code != codeProofRequired {
		t.Fatalf("export: code %q", code)
	}
	if got := f.ended(t, browser); got != ranOut {
		t.Fatalf("state = %q", got)
	}
	// A program that never typed the password is refused as it always was.
	refusalCode(t, get(t, f.handler, f.recordURL))
	if got := f.ended(t, f.handler); got != neverHad {
		t.Fatalf("a program without a proof: %q", got)
	}

	// Ori's own work notices nothing.
	if status, err := f.store.Status(t.Context(), f.vaultID); err != nil || status.Locked || locks != 0 {
		t.Fatalf("the vault: locked=%v, locks told=%d, %v", status.Locked, locks, err)
	}
	record, err := f.store.GetRecord(t.Context(), strings.TrimPrefix(f.recordURL, "/api/vault/records/"), vault.AccessContext{})
	if err != nil || !strings.Contains(string(record.Payload), madeUpCode) {
		t.Fatalf("Ori cannot read its vault: %v", err)
	}

	browser.unlock(t, f.vaultID, testVaultPassword)
	if rec := get(t, browser, f.recordURL); rec.Code != http.StatusOK || f.ended(t, browser) != stillGood {
		t.Fatalf("after the password: got %d", rec.Code)
	}

	denied := strings.Join(deniedReads(t, f.vaultFile), "\n")
	want := strings.Repeat("read {\"reason\":\"password_proof_idle\"}\nattachment.read {\"reason\":\"password_proof_idle\"}\n", 2) +
		"export {\"reason\":\"password_proof_idle\"}\nread {\"reason\":\"no_password_proof\"}"
	if denied != want {
		t.Fatalf("audit log:\n%s", denied)
	}
}

func TestOnlyReadsOfContentsAndChangesAreUse(t *testing.T) {
	record := func(f *idleFixture, label string) string {
		item := &vault.Record{VaultID: f.vaultID, Type: "secret", Label: label, Payload: json.RawMessage(`{"value":"x"}`)}
		if err := f.store.CreateRecord(t.Context(), item, vault.AccessContext{}); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	grant := func(f *idleFixture) *vault.Grant {
		item := &vault.Grant{VaultID: f.vaultID, WorkspaceID: "w", ActorType: vault.ActorTypeAgent, ActorID: "a", Capability: "vault.personal.read"}
		if err := f.store.CreateGrant(t.Context(), item); err != nil {
			t.Fatal(err)
		}
		return item
	}
	account := func(f *idleFixture) string {
		item, err := f.store.CreateEmailAccount(t.Context(), vault.EmailAccountInput{
			VaultID: f.vaultID, Provider: "imap_smtp", EmailAddress: "me@mail.example", AuthType: "app_password",
			IMAPHost: "imap.mail.example", SMTPHost: "smtp.mail.example",
			Credentials: vault.EmailAccountCredentials{Password: "made-up-mail-password"},
		})
		if err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	bundle := func(f *idleFixture) *vault.ExportBundle {
		out, err := f.store.Export(t.Context(), vault.ExportRequest{VaultID: f.vaultID, Password: "bundle-password", VaultPassword: testVaultPassword})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	send := func(method, url string, body any) func(*idleFixture, http.Handler) *httptest.ResponseRecorder {
		return func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, method, strings.ReplaceAll(url, "VAULT", f.vaultID), body)
		}
	}
	type request = func(*idleFixture, http.Handler) *httptest.ResponseRecorder
	uses := map[string]request{
		"read a record": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder { return get(t, h, f.recordURL) },
		"read a file":   func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder { return get(t, h, f.fileURL) },
		"export": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return export(t, h, f.vaultID, map[string]any{"current_vault_password": testVaultPassword, "bundle_password": "bundle-password"})
		},
		"add a record": send(http.MethodPost, "/api/vault/records?vault_id=VAULT", map[string]any{"type": "secret", "label": "New", "payload": map[string]any{"value": "x"}}),
		"change a record": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodPatch, f.recordURL, map[string]any{"label": "Renamed"})
		},
		"delete a record": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodDelete, "/api/vault/records/"+record(f, "gone"), nil)
		},
		"attach a file": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performMultipartRequest(t, h, http.MethodPost, f.recordURL+"/attachments", nil, "file", "a.txt", []byte("a"))
		},
		"delete a file": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodDelete, f.fileURL, nil)
		},
		"add a folder": send(http.MethodPost, "/api/vault/folders?vault_id=VAULT", map[string]any{"path": "New"}),
		"delete a folder": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			if _, err := f.store.CreateFolder(t.Context(), &vault.Folder{VaultID: f.vaultID, Path: "Gone"}); err != nil {
				t.Fatal(err)
			}
			return performJSONRequest(t, h, http.MethodDelete, "/api/vault/folders?path=Gone&vault_id="+f.vaultID, nil)
		},
		"rename the vault": send(http.MethodPatch, "/api/vault/vaults/VAULT", map[string]any{"name": "Renamed"}),
		"add a grant":      send(http.MethodPost, "/api/vault/grants?vault_id=VAULT", map[string]any{"workspace_id": "w", "actor_type": "agent", "actor_id": "a", "capability": "vault.personal.read"}),
		"delete a grant": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodDelete, "/api/vault/grants/"+grant(f).ID, nil)
		},
		"add a mail account": send(http.MethodPost, "/api/vault/email-accounts?vault_id=VAULT", map[string]any{
			"provider": "imap_smtp", "email_address": "me@mail.example", "auth_type": "app_password", "imap_host": "imap.mail.example", "smtp_host": "smtp.mail.example",
			"credentials": map[string]any{"password": "made-up-mail-password"},
		}),
		"change a mail account": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodPatch, "/api/vault/email-accounts/"+account(f), map[string]any{"label": "Mail"})
		},
		"delete a mail account": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodDelete, "/api/vault/email-accounts/"+account(f), nil)
		},
		"import into it": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodPost, "/api/vault/import", map[string]any{"import_password": "bundle-password", "bundle": bundle(f), "target_vault_id": f.vaultID})
		},
	}
	// What a page asks for by itself, and what changed or showed nothing.
	idle := map[string]request{
		"the vault list": send(http.MethodGet, "/api/vault/vaults", nil),
		"a status":       send(http.MethodGet, "/api/vault/status?vault_id=VAULT", nil),
		"record names":   send(http.MethodGet, "/api/vault/records?vault_id=VAULT", nil),
		"folder names":   send(http.MethodGet, "/api/vault/folders?vault_id=VAULT", nil),
		"grants":         send(http.MethodGet, "/api/vault/grants?vault_id=VAULT", nil),
		"mail accounts":  send(http.MethodGet, "/api/vault/email-accounts?vault_id=VAULT", nil),
		"privacy":        send(http.MethodGet, "/api/vault/privacy?vault_id=VAULT", nil),
		"private index": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			f.handler.Recovery = func(*http.Request) *vault.RecoveryCatalog { return &vault.RecoveryCatalog{Owner: "owner"} }
			return performJSONRequest(t, h, http.MethodPost, "/api/vault/private-index", map[string]any{"vault_id": f.vaultID})
		},
		"an import preview": func(f *idleFixture, h http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, h, http.MethodPost, "/api/vault/import?preview=true", map[string]any{"import_password": "bundle-password", "bundle": bundle(f), "target_vault_id": f.vaultID})
		},
		"a wrong password": send(http.MethodPost, "/api/vault/unlock", map[string]any{"vault_password": "wrong"}),
		"a refused change": send(http.MethodPost, "/api/vault/folders?vault_id=VAULT", map[string]any{"path": ""}),
		"a program's read": func(f *idleFixture, _ http.Handler) *httptest.ResponseRecorder {
			return get(t, f.handler, f.recordURL)
		},
		"a program's change": func(f *idleFixture, _ http.Handler) *httptest.ResponseRecorder {
			return performJSONRequest(t, f.handler, http.MethodPatch, f.recordURL, map[string]any{"label": "Renamed"})
		},
	}

	for name, ask := range uses {
		t.Run("use/"+name, func(t *testing.T) {
			t.Parallel()
			f := newIdleFixture(t)
			browser := unlockedBrowser(t, f.handler, f.vaultID)
			f.wait(10 * time.Minute)
			if rec := ask(f, browser); rec.Code >= 300 {
				t.Fatalf("got %d: %s", rec.Code, rec.Body.String())
			}
			f.wait(10 * time.Minute)
			if got := f.ended(t, browser); got != stillGood {
				t.Fatalf("it did not count as use: %q", got)
			}

			// After the idle time it brings nothing back.
			f.wait(15 * time.Minute)
			ask(f, browser)
			if got := f.ended(t, browser); got != ranOut {
				t.Fatalf("it brought a proof back that was over: %q", got)
			}
		})
	}
	for name, ask := range idle {
		t.Run("not use/"+name, func(t *testing.T) {
			t.Parallel()
			f := newIdleFixture(t)
			browser := unlockedBrowser(t, f.handler, f.vaultID)
			f.wait(10 * time.Minute)
			want, refused := map[string]int{
				"a wrong password": http.StatusUnauthorized, "a refused change": http.StatusBadRequest, "a program's read": http.StatusForbidden,
			}[name]
			if rec := ask(f, browser); refused && rec.Code != want || !refused && rec.Code >= 300 {
				t.Fatalf("got %d: %s", rec.Code, rec.Body.String())
			}
			f.wait(10 * time.Minute)
			if got := f.ended(t, browser); got != ranOut {
				t.Fatalf("it kept the proof alive: %q", got)
			}
		})
	}
}

func TestEachBrowserHasItsOwnIdleTime(t *testing.T) {
	f := newIdleFixture(t)
	first := unlockedBrowser(t, f.handler, f.vaultID)
	f.wait(10 * time.Minute)
	second := unlockedBrowser(t, f.handler, f.vaultID)
	f.wait(10 * time.Minute)
	if a, b := f.ended(t, first), f.ended(t, second); a != ranOut || b != stillGood {
		t.Fatalf("first %q, second %q", a, b)
	}
	get(t, second, f.recordURL)
	first.unlock(t, f.vaultID, testVaultPassword)
	f.wait(14 * time.Minute)
	if a, b := f.ended(t, first), f.ended(t, second); a != stillGood || b != stillGood {
		t.Fatalf("first %q, second %q", a, b)
	}
}

func TestTheIdleTimeHoldsFromTheMomentItIsSaved(t *testing.T) {
	f := newIdleFixture(t)
	browser := unlockedBrowser(t, f.handler, f.vaultID)
	f.wait(2 * time.Minute)
	f.handler.SetIdleTime(time.Minute)
	// Over from here on, though nobody has asked yet.
	f.handler.SetIdleTime(0)
	if got := f.ended(t, browser); got != ranOut {
		t.Fatalf("a proof that ran out came back with a longer time: %q", got)
	}

	browser.unlock(t, f.vaultID, testVaultPassword)
	f.wait(1000 * time.Hour)
	if got := f.ended(t, browser); got != stillGood {
		t.Fatalf("never: %q", got)
	}
	f.handler.SetIdleTime(time.Hour)
	if got := f.ended(t, browser); got != ranOut {
		t.Fatalf("a time chosen after never: %q", got)
	}

	f.handler.SetIdleTime(0)
	browser.unlock(t, f.vaultID, testVaultPassword)
	performJSONRequest(t, browser, http.MethodPost, "/api/vault/lock?vault_id="+f.vaultID, map[string]any{})
	if got := f.ended(t, browser); got != neverHad {
		t.Fatalf("Lock with the time at never: %q", got)
	}
}

func TestWhatIsRememberedAboutAProofThatRanOutIsBoundedAndGoneOnLock(t *testing.T) {
	f := newIdleFixture(t)
	var browsers []*testBrowser
	for range maxIdledProofs + 3 {
		token := f.handler.proofs.issue(f.vaultID, f.handler.proofs.mark())
		browser := newTestBrowser(f.handler)
		name := proofCookieName(httptest.NewRequest(http.MethodGet, "/api/vault/status", nil), f.vaultID)
		browser.cookies[name] = &http.Cookie{Name: name, Path: proofCookiePath, Value: token}
		browsers = append(browsers, browser)
		f.wait(time.Second)
	}
	f.wait(time.Hour)
	last := browsers[len(browsers)-1]
	f.ended(t, last)
	if live, idled := len(f.handler.proofs.proofs[f.vaultID]), len(f.handler.proofs.idled[f.vaultID]); live != 0 || idled != maxIdledProofs {
		t.Fatalf("remembered: %d live, %d over", live, idled)
	}
	for name, lock := range map[string]string{"this vault": f.vaultID, "every vault": ""} {
		token := f.handler.proofs.issue(f.vaultID, f.handler.proofs.mark())
		f.wait(time.Hour)
		if _, idled := f.handler.proofs.look(f.vaultID, token); !idled {
			t.Fatal("not remembered")
		}
		if err := f.store.Lock(t.Context(), lock); err != nil {
			t.Fatal(err)
		}
		if _, idled := f.handler.proofs.look(f.vaultID, token); idled || len(f.handler.proofs.idled) != 0 {
			t.Fatalf("lock %s: still remembered", name)
		}
	}
}

func TestTheIdleTimePassesWhileTheMacSleepsAndWhenItsClockIsSetBack(t *testing.T) {
	// time.Now carries both clocks; Add moves both and Round(0) drops one.
	start := time.Now()
	if got := unusedFor(start.Add(time.Hour).Round(0), start); got < time.Hour {
		t.Fatalf("asleep: %v", got)
	}
	if got := unusedFor(start.Add(time.Hour), start); got != time.Hour {
		t.Fatalf("awake: %v", got)
	}
}
