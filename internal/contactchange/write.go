package contactchange

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// A change is written at most once. Its offer is taken out before the helper
// starts, a key is never used for a second write, and the helper reads the
// address book again right before it writes. What was started is in the vault
// first: when that cannot be kept, nothing is written, because nothing could
// take it back.

func changeOf(made vault.ContactChange) (change maccontacts.Change, ok bool) {
	return change, json.Unmarshal(made.Change, &change) == nil
}

func indexOf(made []vault.ContactChange, key string) int {
	return slices.IndexFunc(made, func(m vault.ContactChange) bool { return m.Key == key })
}

// mark sets how far a made change got, when it is still kept.
func (s *Service) mark(ctx context.Context, userID, key string, state vault.ContactChangeState, wrote *maccontacts.Wrote) error {
	return s.people.UpdateContactChanges(ctx, userID, func(kept *vault.ContactChanges) bool {
		at := indexOf(kept.Made, key)
		if at < 0 {
			return false // disconnected meanwhile
		}
		if state == "" {
			kept.Made = slices.Delete(kept.Made, at, at+1)
			return true
		}
		kept.Made[at].State = state
		if wrote != nil {
			kept.Made[at].Wrote, _ = json.Marshal(wrote)
		}
		return true
	})
}

// settle clears up what an earlier press left open, with the address book as it
// is now. A write that Ori was stopped in is kept when it is there, without Undo:
// the person may have written it. Otherwise, and when the person was told that it
// is unclear, it is forgotten, and offered again when the number is not there.
func (s *Service) settle(ctx context.Context, userID string, book maccontacts.Book) error {
	return s.people.UpdateContactChanges(ctx, userID, func(kept *vault.ContactChanges) bool {
		changed := false
		kept.Made = slices.DeleteFunc(kept.Made, func(m vault.ContactChange) bool {
			return m.State == vault.ContactChangeUnclear && set(&changed)
		})
		for i := len(kept.Made) - 1; i >= 0; i-- {
			if kept.Made[i].State != vault.ContactChangeWriting {
				continue
			}
			changed = true
			change, ok := changeOf(kept.Made[i])
			if _, there := book.Added(nil, change); !ok || !there {
				kept.Made = slices.Delete(kept.Made, i, i+1)
				continue
			}
			kept.Made[i].State = vault.ContactChangeKept
		}
		return changed
	})
}

func set(flag *bool) bool { *flag = true; return true }

// remember keeps one more made change, and forgets the oldest beyond a limit:
// first those that are over.
func remember(kept *vault.ContactChanges, made vault.ContactChange) {
	kept.Made = append(kept.Made, made)
	for len(kept.Made) > mostMade {
		over := slices.IndexFunc(kept.Made, func(m vault.ContactChange) bool {
			return m.State == vault.ContactChangeKept || m.State == vault.ContactChangeRemoved
		})
		kept.Made = slices.Delete(kept.Made, max(over, 0), max(over, 0)+1)
	}
}

// Add writes the change a key stands for, on the person's press.
func (s *Service) Add(ctx context.Context, userID, key string) (Done, error) {
	// The press counts, also when the page is left.
	ctx = context.WithoutCancel(ctx)
	p := s.person(userID)
	p.working.Lock()
	defer p.working.Unlock()

	offers, kept, state := s.open(ctx, userID)
	if state == StateUnreadable {
		return Done{}, vault.ErrVaultLocked
	}
	if at := indexOf(kept.Made, key); at >= 0 {
		return s.again(ctx, userID, kept.Made[at])
	}
	at := slices.IndexFunc(offers, func(o offer) bool { return o.key == key })
	if at < 0 {
		return Done{}, ErrGone
	}
	chosen := offers[at]
	change, err := json.Marshal(chosen.change)
	if err != nil {
		return Done{}, err
	}
	started := vault.ContactChange{Key: key, State: vault.ContactChangeWriting, At: s.now().UTC(), Change: change, App: chosen.app}
	err = s.people.UpdateContactChanges(ctx, userID, func(kept *vault.ContactChanges) bool {
		remember(kept, started)
		return true
	})
	if err != nil {
		return Done{}, err
	}
	s.withdraw(p, key)

	answer, err := s.book.Add(ctx, maccontacts.AddRequest{Person: chosen.Person, Change: chosen.change})
	outcome, wrote, book := s.added(ctx, chosen.change, answer, err)
	mark := vault.ContactChangeState("") // nothing was written: forget it
	switch outcome {
	case OutcomeAdded:
		mark = vault.ContactChangeAdded
	case OutcomeFound:
		mark = vault.ContactChangeKept
	case OutcomeUnclear:
		mark = vault.ContactChangeUnclear
	}
	// When this fails the change stays "writing", and the next look settles it.
	_ = s.mark(ctx, userID, key, mark, wrote)
	s.takeIn(p, answer.Status, err, book)
	if outcome == OutcomeUnclear {
		// Not again by itself, and not before the next look.
		s.withdrawRef(p, refOf(chosen.change))
	}
	return Done{Outcome: outcome, Review: s.Review(ctx, userID)}, nil
}

// again answers a press on a change that was already pressed. It writes
// nothing.
func (s *Service) again(ctx context.Context, userID string, made vault.ContactChange) (Done, error) {
	outcome := OutcomeUnclear
	switch made.State {
	case vault.ContactChangeAdded:
		outcome = OutcomeAdded
	case vault.ContactChangeKept:
		outcome = OutcomeFound
	case vault.ContactChangeRemoved:
		return Done{}, ErrGone
	}
	return Done{Outcome: outcome, Review: s.Review(ctx, userID)}, nil
}

// added says how an Add ended. Without a usable answer the address book is read
// again before anything is said.
func (s *Service) added(ctx context.Context, change maccontacts.Change, answer maccontacts.Answer, err error) (Outcome, *maccontacts.Wrote, *maccontacts.Book) {
	switch {
	case errors.Is(err, maccontacts.ErrNotStarted):
		return OutcomeNoAccess, nil, nil
	case err != nil:
		now, err := s.book.Read(ctx)
		if err != nil || now.Book == nil {
			return OutcomeUnclear, nil, nil
		}
		// A read does not tell who wrote it. The person can have added the
		// number by hand, and Undo must never remove theirs.
		if _, there := now.Book.Added(nil, change); there {
			return OutcomeFound, nil, now.Book
		}
		return OutcomeUnclear, nil, now.Book
	case answer.Status.Access != maccontacts.AccessAllowed:
		return OutcomeNoAccess, nil, nil
	}
	switch answer.Outcome {
	case maccontacts.OutcomeAdded:
		if answer.Wrote != nil {
			return OutcomeAdded, answer.Wrote, answer.Book
		}
	case maccontacts.OutcomeChanged:
		return OutcomeChanged, nil, answer.Book
	case maccontacts.OutcomeRefused:
		return OutcomeRefused, nil, answer.Book
	}
	return OutcomeUnclear, nil, answer.Book
}

// takeIn makes the line and the offers what the last answer says. An answer
// without an address book leaves the offers, except when Ori cannot look now.
func (s *Service) takeIn(p *person, status maccontacts.Status, err error, book *maccontacts.Book) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// A look that is on its way reads the address book after this press, so its
	// answer is the newer one.
	if book != nil {
		if p.counted {
			p.state = StateReady
			p.offer(book)
		}
		return
	}
	if errors.Is(err, maccontacts.ErrNotStarted) {
		err = nil // the status says why
	}
	p.offers = nil
	if p.state = stateOf(status, err); p.state == StateReady {
		p.state = StateFailed // allowed, but the address book could not be read
	}
}

func (s *Service) withdraw(p *person, key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p.offers = slices.DeleteFunc(slices.Clone(p.offers), func(o offer) bool { return o.key == key })
}

func (s *Service) withdrawRef(p *person, ref vault.ContactChangeRef) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p.offers = slices.DeleteFunc(slices.Clone(p.offers), func(o offer) bool { return refOf(o.change) == ref })
}

// Undo takes back what Add wrote for a key, when it is still just as Ori wrote
// it.
func (s *Service) Undo(ctx context.Context, userID, key string) (Done, error) {
	ctx = context.WithoutCancel(ctx)
	p := s.person(userID)
	p.working.Lock()
	defer p.working.Unlock()

	kept, err := s.people.ContactChanges(ctx, userID)
	if err != nil {
		return Done{}, err
	}
	at := indexOf(kept.Made, key)
	if at < 0 {
		return Done{}, ErrGone
	}
	var wrote maccontacts.Wrote
	switch made := kept.Made[at]; {
	case made.State == vault.ContactChangeRemoved:
		return Done{Outcome: OutcomeRemoved, Review: s.Review(ctx, userID)}, nil
	case made.State == vault.ContactChangeKept:
		return Done{Outcome: OutcomeChanged, Review: s.Review(ctx, userID)}, nil
	case made.State != vault.ContactChangeAdded || json.Unmarshal(made.Wrote, &wrote) != nil:
		return Done{}, ErrGone
	}
	answer, err := s.book.Undo(ctx, wrote)
	outcome, book := s.removed(ctx, wrote, answer, err)
	switch outcome {
	case OutcomeRemoved:
		_ = s.mark(ctx, userID, key, vault.ContactChangeRemoved, nil)
	case OutcomeChanged:
		_ = s.mark(ctx, userID, key, vault.ContactChangeKept, nil)
	}
	s.takeIn(p, answer.Status, err, book)
	return Done{Outcome: outcome, Review: s.Review(ctx, userID)}, nil
}

func (s *Service) removed(ctx context.Context, wrote maccontacts.Wrote, answer maccontacts.Answer, err error) (Outcome, *maccontacts.Book) {
	switch {
	case errors.Is(err, maccontacts.ErrNotStarted):
		return OutcomeNoAccess, nil
	case err != nil:
		now, err := s.book.Read(ctx)
		if err != nil || now.Book == nil {
			return OutcomeUnclear, nil
		}
		if now.Book.Gone(wrote) {
			return OutcomeRemoved, now.Book
		}
		return OutcomeUnclear, now.Book
	case answer.Status.Access != maccontacts.AccessAllowed:
		return OutcomeNoAccess, nil
	}
	switch answer.Outcome {
	case maccontacts.OutcomeRemoved:
		return OutcomeRemoved, answer.Book
	case maccontacts.OutcomeChanged:
		return OutcomeChanged, answer.Book
	case maccontacts.OutcomeRefused:
		return OutcomeRefused, answer.Book
	}
	return OutcomeUnclear, answer.Book
}
