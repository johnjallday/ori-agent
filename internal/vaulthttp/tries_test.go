package vaulthttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/vault"
)

func TestTooManyWrongPasswordsAreAnsweredInWords(t *testing.T) {
	db, err := database.Open(t.Context(), &database.Config{InMemory: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	now := time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	block := false
	waiting := make(chan struct{}, 1)
	dir := t.TempDir()
	store := vault.NewStore(db, vault.StoreOptions{
		VaultFilesBaseDir: dir,
		Clock: func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return now
		},
		PasswordWait: func(ctx context.Context, d time.Duration) error {
			if block {
				waiting <- struct{}{}
				<-ctx.Done()
				return ctx.Err()
			}
			mu.Lock()
			now = now.Add(d)
			mu.Unlock()
			return nil
		},
	})
	handler := NewHandler(store)
	item := createHandlerVault(t, store, "Personal")
	browser := unlockedBrowser(t, handler, item.ID)
	program := newTestBrowser(handler)

	type answer struct {
		Error   string `json:"error"`
		Code    string `json:"code"`
		Details struct {
			Checked bool `json:"checked"`
			Waited  int  `json:"waited_seconds"`
			Wait    int  `json:"wait_seconds"`
		} `json:"details"`
	}
	const typed = "made-up-wrong-password"
	for n := 1; n <= 10; n++ {
		rec := program.unlock(t, item.ID, typed)
		var got answer
		decodeJSONBody(t, rec, &got)
		if rec.Code != http.StatusUnauthorized || strings.Contains(rec.Body.String(), typed) {
			t.Fatalf("try %d: got %d: %s", n, rec.Code, rec.Body.String())
		}
		if (got.Code == codePasswordWait) != (n >= 5) {
			t.Fatalf("try %d: %+v", n, got)
		}
		if n == 6 && (got.Details.Waited != 2 || got.Details.Wait != 4 || !got.Details.Checked || !strings.Contains(got.Error, "waited 2 seconds, and the next one waits 4 seconds")) {
			t.Fatalf("the sixth: %+v", got)
		}
	}
	// The open vault and the live proof notice nothing.
	if got := contentsAccessOf(t, browser, item.ID); got != contentsGranted {
		t.Fatalf("the browser's proof: %q", got)
	}

	// While one try waits, the next is refused without being checked.
	block = true
	ctx, leave := context.WithCancel(t.Context())
	gone := make(chan error)
	go func() { gone <- store.Unlock(ctx, item.ID, typed) }()
	<-waiting
	rec := program.unlock(t, item.ID, testVaultPassword)
	var got answer
	decodeJSONBody(t, rec, &got)
	if rec.Code != http.StatusTooManyRequests || got.Code != codePasswordWait || got.Details.Checked || got.Details.Wait != 60 || rec.Header().Get("Retry-After") != "60" {
		t.Fatalf("got %d %v: %s", rec.Code, rec.Header(), rec.Body.String())
	}
	if rec := export(t, browser, item.ID, map[string]any{"current_vault_password": testVaultPassword, "bundle_password": "bundle-password"}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("export: got %d: %s", rec.Code, rec.Body.String())
	}
	leave()
	if err := <-gone; !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
	block = false

	denied := strings.Join(deniedReads(t, absoluteVaultFilePath(dir, item)), "\n")
	if denied != `export {"reason":"too_many_wrong_passwords"}` {
		t.Fatalf("audit log:\n%s", denied)
	}
	if rec := program.unlock(t, item.ID, testVaultPassword); rec.Code != http.StatusOK || contentsAccessOf(t, program, item.ID) != contentsGranted {
		t.Fatalf("the right password after its wait: got %d: %s", rec.Code, rec.Body.String())
	}
}
