package vault

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// handClock is a clock the test moves. A wait on it ends when the test has
// moved it far enough, and with auto set the wait moves it itself.
type handClock struct {
	mu    sync.Mutex
	now   time.Time
	auto  bool
	waits []time.Duration
	ends  map[chan struct{}]time.Time
	begun chan struct{}
}

func newHandClock(auto bool) *handClock {
	return &handClock{
		now: time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC), auto: auto,
		ends: map[chan struct{}]time.Time{}, begun: make(chan struct{}, 100),
	}
}

func (c *handClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *handClock) Wait(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.waits = append(c.waits, d)
	if c.auto {
		c.now = c.now.Add(d)
		c.mu.Unlock()
		return ctx.Err()
	}
	over := make(chan struct{})
	c.ends[over] = c.now.Add(d)
	c.mu.Unlock()
	c.begun <- struct{}{}
	select {
	case <-over:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *handClock) Move(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	for over, end := range c.ends {
		if !c.now.Before(end) {
			close(over)
			delete(c.ends, over)
		}
	}
}

func (c *handClock) stillWaiting() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.ends)
}

func wrongKey() ([]byte, error) { return nil, ErrVaultPasswordInvalid }
func rightKey() ([]byte, error) { return []byte("key"), nil }

func seconds(values ...int) []time.Duration {
	out := make([]time.Duration, 0, len(values))
	for _, value := range values {
		out = append(out, time.Duration(value)*time.Second)
	}
	return out
}

func TestTriesWaitLongerAfterTheFifthWrongPassword(t *testing.T) {
	clock := newHandClock(true)
	tries := newPasswordTries(clock.Now, clock.Wait)
	for n := 1; n <= 12; n++ {
		_, err := tries.try(t.Context(), "v", wrongKey)
		if !errors.Is(err, ErrVaultPasswordInvalid) {
			t.Fatalf("try %d: %v", n, err)
		}
		if told := strings.Contains(err.Error(), "Too many"); told != (n >= 5) {
			t.Fatalf("try %d says %q", n, err)
		}
	}
	if want := seconds(2, 4, 8, 16, 32, 60, 60); !slices.Equal(clock.waits, want) {
		t.Fatalf("waited %v, want %v", clock.waits, want)
	}
	_, err := tries.try(t.Context(), "v", wrongKey)
	const want = "That is not this vault’s password. Too many wrong passwords for this vault: this try waited 60 seconds, and the next one waits 60 seconds."
	if err.Error() != want {
		t.Fatalf("got %q", err)
	}

	// Another vault has its own count, and time alone ends none.
	clock.waits = nil
	if _, err := tries.try(t.Context(), "w", rightKey); err != nil || len(clock.waits) != 0 {
		t.Fatalf("another vault waited %v: %v", clock.waits, err)
	}
	clock.Move(24 * time.Hour)
	if key, err := tries.try(t.Context(), "v", rightKey); err != nil || string(key) != "key" || !slices.Equal(clock.waits, seconds(60)) {
		t.Fatalf("the right password waited %v: %q, %v", clock.waits, key, err)
	}
	clock.waits = nil
	for range 5 {
		if _, err := tries.try(t.Context(), "v", wrongKey); !errors.Is(err, ErrVaultPasswordInvalid) {
			t.Fatal(err)
		}
	}
	if len(clock.waits) != 0 {
		t.Fatalf("the right password did not end the count: waited %v", clock.waits)
	}
}

func TestAnAnswerThatIsNotAWrongPasswordDoesNotCount(t *testing.T) {
	clock := newHandClock(true)
	tries := newPasswordTries(clock.Now, clock.Wait)
	broken := errors.New("broken file")
	for range 4 {
		_, _ = tries.try(t.Context(), "v", wrongKey)
	}
	for range 10 {
		if _, err := tries.try(t.Context(), "v", func() ([]byte, error) { return nil, broken }); !errors.Is(err, broken) {
			t.Fatal(err)
		}
	}
	_, _ = tries.try(t.Context(), "v", wrongKey)
	if len(clock.waits) != 0 {
		t.Fatalf("waited %v", clock.waits)
	}
	if _, _ = tries.try(t.Context(), "v", wrongKey); len(clock.waits) != 1 {
		t.Fatal("a broken file ended the count")
	}
}

// Sent together, five are checked at once and the rest one after another.
func TestTriesSentTogetherGainNothing(t *testing.T) {
	clock := newHandClock(false)
	tries := newPasswordTries(clock.Now, clock.Wait)
	checking := make(chan struct{}, 100)
	hold := make(chan struct{})
	answers := make(chan error, 100)
	send := func() {
		go func() {
			_, err := tries.try(t.Context(), "v", func() ([]byte, error) {
				checking <- struct{}{}
				<-hold
				return wrongKey()
			})
			answers <- err
		}()
	}
	for range 5 {
		send()
		<-checking
	}
	// None of the five is answered yet, and the next ones wait all the same.
	for range 4 {
		send()
		<-clock.begun
	}
	if want := seconds(2, 6, 14, 30); !slices.Equal(clock.waits, want) {
		t.Fatalf("waiting until %v, want %v", clock.waits, want)
	}
	// Only so many wait at once.
	for range 3 {
		_, err := tries.try(t.Context(), "v", rightKey)
		if !errors.Is(err, ErrVaultPasswordWait) || errors.Is(err, ErrVaultPasswordInvalid) {
			t.Fatalf("got %v", err)
		}
		if want := "Too many wrong passwords for this vault. This try was not checked. Wait 30 seconds, then try again."; err.Error() != want {
			t.Fatalf("got %q", err)
		}
	}
	if left := tries.remaining("v"); left != 30*time.Second {
		t.Fatalf("remaining = %v", left)
	}
	if _, err := tries.try(t.Context(), "w", rightKey); err != nil {
		t.Fatalf("another vault: %v", err)
	}
	close(hold)
	for range 5 {
		if err := <-answers; !errors.Is(err, ErrVaultPasswordInvalid) {
			t.Fatalf("got %v", err)
		}
	}
	for n, step := range seconds(2, 4, 8, 16) {
		// One second early nobody's wait is over: the clock ends a wait itself,
		// so there is nothing to sleep for.
		clock.Move(step - time.Second)
		if left := clock.stillWaiting(); left != 4-n {
			t.Fatalf("step %d: %d still wait one second early, want %d", n+1, left, 4-n)
		}
		clock.Move(time.Second)
		<-checking
		if err := <-answers; !errors.Is(err, ErrVaultPasswordInvalid) {
			t.Fatalf("got %v", err)
		}
		if left := clock.stillWaiting(); left != 3-n {
			t.Fatalf("step %d: %d still wait, want %d", n+1, left, 3-n)
		}
	}
	if tries.vaults["v"].wrong != 9 || tries.vaults["v"].open != 0 || len(tries.vaults["v"].due) != 0 || tries.remaining("v") != 0 {
		t.Fatalf("left behind: %+v", tries.vaults["v"])
	}
}

func TestATryEndsWhenItsCallerGoesAway(t *testing.T) {
	clock := newHandClock(false)
	tries := newPasswordTries(clock.Now, clock.Wait)
	for range 5 {
		_, _ = tries.try(t.Context(), "v", wrongKey)
	}
	for range 20 {
		ctx, leave := context.WithCancel(t.Context())
		done := make(chan error)
		go func() {
			_, err := tries.try(ctx, "v", func() ([]byte, error) {
				t.Error("a password was checked with nobody waiting for it")
				return rightKey()
			})
			done <- err
		}()
		<-clock.begun
		leave()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	}
	// None of the twenty counted or kept its place.
	if got := *tries.vaults["v"]; got.wrong != 5 || got.open != 0 || len(got.due) != 0 {
		t.Fatalf("left behind: %+v", got)
	}
	if last := clock.waits[len(clock.waits)-1]; last != 2*time.Second {
		t.Fatalf("the last one was to wait %v", last)
	}
}

func TestTheQueueEndsWithTheLastOneThatStillWaits(t *testing.T) {
	for name, order := range map[string][]int{"the middle one first": {1, 2}, "the last one first": {2, 1}} {
		t.Run(name, func(t *testing.T) {
			clock := newHandClock(false)
			tries := newPasswordTries(clock.Now, clock.Wait)
			for range 5 {
				_, _ = tries.try(t.Context(), "v", wrongKey)
			}
			var leave [3]context.CancelFunc
			var gone [3]chan error
			for n := range 3 {
				var ctx context.Context
				ctx, leave[n] = context.WithCancel(t.Context())
				gone[n] = make(chan error, 1)
				go func() {
					_, err := tries.try(ctx, "v", rightKey)
					gone[n] <- err
				}()
				<-clock.begun
			}
			if left := tries.remaining("v"); left != 14*time.Second {
				t.Fatalf("three wait %v", left)
			}
			for _, n := range order {
				leave[n]()
				if err := <-gone[n]; !errors.Is(err, context.Canceled) {
					t.Fatalf("got %v", err)
				}
			}
			if left := tries.remaining("v"); left != 2*time.Second {
				t.Fatalf("one waits %v", left)
			}
			leave[0]()
			if err := <-gone[0]; !errors.Is(err, context.Canceled) {
				t.Fatalf("got %v", err)
			}
			if left := tries.remaining("v"); left != 0 {
				t.Fatalf("nobody waits %v", left)
			}
		})
	}
}

func newWaitingStore(t *testing.T, auto bool) (*Store, *handClock, Vault) {
	t.Helper()
	db, dir := newKeyringFixture(t)
	clock := newHandClock(auto)
	store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir, Clock: clock.Now, PasswordWait: clock.Wait})
	return store, clock, createTestVault(t, t.Context(), store, "Personal")
}

func TestUnlockAndExportShareOneCount(t *testing.T) {
	store, clock, item := newWaitingStore(t, true)
	const typed = "made-up-wrong-password"
	unlock := func(password string) error { return store.Unlock(t.Context(), item.ID, password) }
	export := func(password string) error {
		_, err := store.Export(t.Context(), ExportRequest{VaultID: item.ID, Password: "bundle-password", VaultPassword: password})
		return err
	}
	for n, try := range []func(string) error{unlock, export, unlock, export, unlock, export, unlock} {
		err := try(typed)
		if !errors.Is(err, ErrVaultPasswordInvalid) || strings.Contains(err.Error(), typed) {
			t.Fatalf("try %d: %v", n+1, err)
		}
	}
	// What was not typed, or was sent to no vault, is no try.
	if err := unlock("  "); !errors.Is(err, ErrVaultPasswordRequired) {
		t.Fatal(err)
	}
	if err := store.Unlock(t.Context(), "no-such-vault", typed); !errors.Is(err, ErrVaultNotFound) || len(store.tries.vaults) != 1 {
		t.Fatalf("%v, counts kept for %d vaults", err, len(store.tries.vaults))
	}
	if !slices.Equal(clock.waits, seconds(2, 4)) {
		t.Fatalf("waited %v", clock.waits)
	}
	// The vault stayed open, and the right password still works.
	if status, err := store.Status(t.Context(), item.ID); err != nil || status.Locked || status.PasswordWait != 0 {
		t.Fatalf("%+v, %v", status, err)
	}
	if err := export(testVaultPassword); err != nil {
		t.Fatal(err)
	}
	if err := unlock(typed); err == nil || strings.Contains(err.Error(), "Too many") {
		t.Fatalf("the right password did not end the count: %v", err)
	}
}

func TestAWaitingTryHoldsNothingUpAndALockOutlastsIt(t *testing.T) {
	for name, vaultID := range map[string]func(Vault) string{
		"this vault":  func(v Vault) string { return v.ID },
		"every vault": func(Vault) string { return "" },
	} {
		t.Run(name, func(t *testing.T) {
			store, clock, item := newWaitingStore(t, false)
			other := createTestVault(t, t.Context(), store, "Other")
			for range 5 {
				_ = store.Unlock(t.Context(), item.ID, "wrong")
			}
			done := make(chan error)
			go func() { done <- store.Unlock(t.Context(), item.ID, testVaultPassword) }()
			<-clock.begun
			if status, err := store.Status(t.Context(), item.ID); err != nil || status.PasswordWait != 2 {
				t.Fatalf("status while it waits: %+v, %v", status, err)
			}
			if err := store.Unlock(t.Context(), other.ID, testVaultPassword); err != nil {
				t.Fatal(err)
			}
			if _, err := store.ListRecords(t.Context(), RecordFilter{VaultID: item.ID}, AccessContext{}); err != nil {
				t.Fatal(err)
			}
			if err := store.Lock(t.Context(), vaultID(item)); err != nil {
				t.Fatal(err)
			}
			clock.Move(2 * time.Second)
			if err := <-done; !errors.Is(err, ErrVaultLocked) {
				t.Fatalf("got %v", err)
			}
			if status, _ := store.Status(t.Context(), item.ID); !status.Locked {
				t.Fatal("a password sent before the lock opened the vault after it")
			}
			if err := store.Unlock(t.Context(), item.ID, testVaultPassword); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestOriOpensItsOwnVaultWithoutWaiting(t *testing.T) {
	db, dir := newKeyringFixture(t)
	clock := newHandClock(false)
	store := NewStore(db, StoreOptions{VaultFilesBaseDir: dir, Clock: clock.Now, PasswordWait: clock.Wait})
	keyring := NewKeyring(store, NewMemorySecretStore())
	id, err := keyring.EnsureVault(t.Context(), "Email")
	if err != nil {
		t.Fatal(err)
	}
	for range 5 {
		_ = store.Unlock(t.Context(), id, "wrong")
	}
	for range 3 {
		if err := store.Lock(t.Context(), id); err != nil {
			t.Fatal(err)
		}
		if _, err := keyring.EnsureVault(t.Context(), "Email"); err != nil {
			t.Fatal(err)
		}
	}
	if len(clock.waits) != 0 || store.tries.vaults[id].wrong != 5 {
		t.Fatalf("waited %v, count %d", clock.waits, store.tries.vaults[id].wrong)
	}
}
