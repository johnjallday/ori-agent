package vault

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"
)

// Ori has no login, so any program that reaches the port can try passwords for
// a vault. Five wrong ones are free. After that every try waits before it is
// checked, longer after each wrong one, and the tries for one vault are checked
// one after another, so that sending many at once gains nothing.

const (
	freePasswordTries = 5
	firstPasswordWait = 2 * time.Second
	// maxPasswordWait is the longest wait of one try, and also how far ahead
	// tries may queue: a try that would be checked later than this is refused
	// at once instead of holding a connection.
	maxPasswordWait = time.Minute
)

// ErrVaultPasswordWait is a try that was refused without being checked.
var ErrVaultPasswordWait = errors.New("vault: too many wrong vault passwords")

// PasswordWaitError is the answer to a try at a vault that has had too many
// wrong passwords. It wraps ErrVaultPasswordInvalid when the password was
// checked and is wrong, and ErrVaultPasswordWait when it was not checked.
type PasswordWaitError struct {
	Checked bool
	// Waited is how long this try waited before it was checked.
	Waited time.Duration
	// Wait is how long the next try waits or, for a try that was not checked,
	// how long until another is taken.
	Wait time.Duration
}

func (e *PasswordWaitError) Error() string {
	const many = "Too many wrong passwords for this vault"
	switch {
	case !e.Checked:
		return fmt.Sprintf("%s. This try was not checked. Wait %s, then try again.", many, inSeconds(e.Wait))
	case e.Waited > 0:
		return fmt.Sprintf("That is not this vault’s password. %s: this try waited %s, and the next one waits %s.", many, inSeconds(e.Waited), inSeconds(e.Wait))
	default:
		return fmt.Sprintf("That is not this vault’s password. %s: the next try waits %s.", many, inSeconds(e.Wait))
	}
}

func (e *PasswordWaitError) Unwrap() error {
	if e.Checked {
		return ErrVaultPasswordInvalid
	}
	return ErrVaultPasswordWait
}

func inSeconds(d time.Duration) string {
	if seconds := WholeSeconds(d); seconds != 1 {
		return fmt.Sprintf("%d seconds", seconds)
	}
	return "1 second"
}

// WholeSeconds rounds up, so that nobody is told to come back too early.
func WholeSeconds(d time.Duration) int {
	return int((max(d, 0) + time.Second - 1) / time.Second)
}

// passwordTries counts the wrong passwords typed for each vault, in memory. It
// has a lock of its own, held for the counting only: a try that waits holds
// nothing that another part of the store needs.
type passwordTries struct {
	now  func() time.Time
	wait func(context.Context, time.Duration) error

	mu     sync.Mutex
	vaults map[string]*vaultTries
}

type vaultTries struct {
	wrong int // wrong passwords since the last right one
	open  int // tries that are waiting or being checked
	// due is when each try that waits is checked, in the order they came.
	due []time.Time
}

// lastDue is when the last try that waits is checked.
func (t *vaultTries) lastDue() time.Time {
	if len(t.due) == 0 {
		return time.Time{}
	}
	return t.due[len(t.due)-1]
}

// done takes a try that waits no more out of the queue.
func (t *vaultTries) done(waits tryWait) {
	if at := slices.IndexFunc(t.due, waits.due.Equal); at >= 0 {
		t.due = slices.Delete(t.due, at, at+1)
	}
}

func newPasswordTries(now func() time.Time, wait func(context.Context, time.Duration) error) *passwordTries {
	if wait == nil {
		wait = waitFor
	}
	return &passwordTries{now: now, wait: wait, vaults: map[string]*vaultTries{}}
}

func waitFor(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// passwordWait is how long a try waits when this many others were wrong or are
// not answered yet. A try that is still open counts as wrong until it is not.
func passwordWait(before int) time.Duration {
	if before < freePasswordTries {
		return 0
	}
	wait := firstPasswordWait
	for range before - freePasswordTries {
		if wait *= 2; wait >= maxPasswordWait {
			return maxPasswordWait
		}
	}
	return wait
}

// try runs check once this try's turn has come, and counts its answer.
func (p *passwordTries) try(ctx context.Context, vaultID string, check func() ([]byte, error)) ([]byte, error) {
	tries, waits, err := p.enter(vaultID)
	if err != nil {
		return nil, err
	}
	if waits.next > 0 {
		if err := p.wait(ctx, waits.next); err != nil {
			p.leave(tries, waits)
			return nil, err
		}
		p.mu.Lock()
		tries.done(waits)
		p.mu.Unlock()
	}
	// From here the answer is counted even when the caller has gone away.
	key, err := check()
	if next := p.count(tries, err); next > 0 && errors.Is(err, ErrVaultPasswordInvalid) {
		return nil, &PasswordWaitError{Checked: true, Waited: waits.next, Wait: next}
	}
	return key, err
}

// tryWait is how long one try waits: next is until its turn and its own wait
// are over, own is its own wait alone.
type tryWait struct {
	own, next time.Duration
	due       time.Time
}

// enter lets a try in, or refuses it when it would be checked too far ahead.
func (p *passwordTries) enter(vaultID string) (*vaultTries, tryWait, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	tries := p.vaults[vaultID]
	if tries == nil {
		tries = &vaultTries{}
		p.vaults[vaultID] = tries
	}
	var waits tryWait
	if waits.own = passwordWait(tries.wrong + tries.open); waits.own > 0 {
		now := p.now()
		queued := max(tries.lastDue().Sub(now), 0)
		if queued+waits.own > maxPasswordWait {
			return nil, waits, &PasswordWaitError{Wait: queued}
		}
		waits.next = queued + waits.own
		waits.due = now.Add(waits.next)
		tries.due = append(tries.due, waits.due)
	}
	tries.open++
	return tries, waits, nil
}

// leave takes back a try whose caller went away before it was checked. The
// queue ends with the last one that still waits.
func (p *passwordTries) leave(tries *vaultTries, waits tryWait) {
	p.mu.Lock()
	defer p.mu.Unlock()
	tries.open--
	tries.done(waits)
}

// count records an answer and returns how long the next try waits. Only a wrong
// password counts, and a right one ends the count.
func (p *passwordTries) count(tries *vaultTries, err error) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	tries.open--
	switch {
	case errors.Is(err, ErrVaultPasswordInvalid):
		tries.wrong++
	case err == nil:
		tries.wrong = 0
	}
	return passwordWait(tries.wrong + tries.open)
}

// remaining is how long the last try that waits for this vault still waits.
func (p *passwordTries) remaining(vaultID string) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	tries := p.vaults[vaultID]
	if tries == nil {
		return 0
	}
	return max(tries.lastDue().Sub(p.now()), 0)
}
