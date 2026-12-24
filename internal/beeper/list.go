package beeper

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// The Contacts list: the people of the ticked accounts, quietest first. Who is
// on it, in what order, and who has gone quiet are decided here.
//
// The list as last read is kept in the vault beside the connection. A row has a
// key that Ori made; Beeper's own IDs stay in the vault and in memory.

const (
	// keepCloseSize is how many people Ori suggests for Keep close.
	keepCloseSize = 6
	// quietAfter is how long nothing must have happened in a chat with someone
	// in Keep close before they have gone quiet.
	quietAfter = 30 * 24 * time.Hour
)

// ErrNotListed is a key that stands for nobody on the list.
var ErrNotListed = errors.New("beeper: nobody on the list has this key")

// Contact is one row of the list.
type Contact struct {
	Key  string `json:"key"`
	Name string `json:"name"`
	App  string `json:"app"`
	// LastTalked is absent when Beeper names no date.
	LastTalked *time.Time `json:"last_talked,omitempty"`
	Quiet      bool       `json:"quiet,omitempty"`
	// Wrote is when a card of Ori's last ended Sent for this chat. LastTalked
	// also moves when the other person writes; this does not. It is for Ori's
	// own code, and no page is told.
	Wrote time.Time `json:"-"`
}

// ContactList is the list as last read, both parts quietest first.
type ContactList struct {
	// ReadAt is absent until Beeper's chat list was read once.
	ReadAt *time.Time `json:"read_at,omitempty"`
	Close  []Contact  `json:"close"`
	Others []Contact  `json:"others"`
	// Partial is true when Beeper has older chats that Ori did not look at.
	Partial bool `json:"partial,omitempty"`
	// Picks is "suggested" while Keep close is Ori's suggestion as it was made,
	// "own" once the person changed it, and absent before either.
	Picks    vault.BeeperPicks `json:"picks,omitempty"`
	Revision int64             `json:"revision"`
}

// ListSummary is what the building says of the list. It takes no look at
// Beeper's chats.
type ListSummary struct {
	Close    int   `json:"close"`
	Quiet    int   `json:"quiet"`
	Revision int64 `json:"revision"`
}

// lastTalked is the later of what Beeper says and Ori's own last send.
func lastTalked(p vault.BeeperPerson) time.Time {
	if p.Wrote.After(p.LastTalked) {
		return p.Wrote
	}
	return p.LastTalked
}

// listed is true for a person on the list now.
func listed(p vault.BeeperPerson, apps map[string]string) bool {
	_, ticked := apps[p.Account]
	return ticked && p.Name != ""
}

// viewOf is the list as a page may see it. Someone without a date comes first:
// nothing is known to have happened there. They have not gone quiet, because
// Ori cannot tell.
func viewOf(kept vault.BeeperPeople, apps map[string]string, now time.Time) ContactList {
	list := ContactList{Close: []Contact{}, Others: []Contact{}, Partial: kept.Partial, Picks: kept.Picks, Revision: kept.Revision}
	if !kept.ReadAt.IsZero() {
		list.ReadAt = &kept.ReadAt
	}
	people := slices.DeleteFunc(slices.Clone(kept.People), func(p vault.BeeperPerson) bool { return !listed(p, apps) })
	slices.SortFunc(people, func(a, b vault.BeeperPerson) int {
		return cmp.Or(lastTalked(a).Compare(lastTalked(b)), strings.Compare(fold(a.Name), fold(b.Name)), strings.Compare(a.Key, b.Key))
	})
	for _, p := range people {
		row := Contact{Key: p.Key, Name: p.Name, App: apps[p.Account], Wrote: p.Wrote}
		at := lastTalked(p)
		if !at.IsZero() {
			row.LastTalked = &at
		}
		if !p.Close {
			list.Others = append(list.Others, row)
			continue
		}
		row.Quiet = !at.IsZero() && now.Sub(at) >= quietAfter
		list.Close = append(list.Close, row)
	}
	return list
}

// summaryOf is nil until the list was read once.
func summaryOf(kept vault.BeeperPeople, apps map[string]string, now time.Time) *ListSummary {
	list := viewOf(kept, apps, now)
	if list.ReadAt == nil {
		return nil
	}
	summary := &ListSummary{Close: len(list.Close), Revision: list.Revision}
	for _, row := range list.Close {
		if row.Quiet {
			summary.Quiet++
		}
	}
	return summary
}

// People is the list as last read, from Ori's own records only. It is empty
// without a connection.
func (s *Service) People(ctx context.Context, userID string) (ContactList, error) {
	login, found, err := s.read(ctx, userID)
	if err != nil || !found {
		return viewOf(vault.BeeperPeople{}, nil, s.now()), err
	}
	kept, err := s.store.ReadBeeperPeople(ctx, userID)
	return viewOf(kept, appsOf(login), s.now()), err
}

// ReadPeople reads Beeper's chat list and returns the new list. When Beeper
// could not be read it returns the list as it was, and why.
func (s *Service) ReadPeople(ctx context.Context, userID string) (ContactList, error) {
	started, connection := s.now().UTC(), s.connectionOf(userID)
	known, partial, err := s.knownPeople(ctx, userID)
	if err == nil {
		err = s.changePeople(ctx, userID, connection, func(kept *vault.BeeperPeople, apps map[string]string) bool {
			if kept.ReadAt.After(started) && !kept.ReadAt.After(s.now()) {
				return false // a later read is already there
			}
			merge(kept, known, partial, started, apps)
			return true
		})
	}
	list, readErr := s.People(ctx, userID)
	return list, cmp.Or(err, readErr)
}

// connectionOf numbers the connections a person made: Disconnect raises it, so
// nothing read through an ended connection is kept beside a later one.
func (s *Service) connectionOf(userID string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.person(userID).connections
}

// changePeople changes the kept list, unless the connection it was read
// through has ended.
func (s *Service) changePeople(ctx context.Context, userID string, connection int, change func(kept *vault.BeeperPeople, apps map[string]string) bool) error {
	if s.store == nil {
		return ErrNotConnected
	}
	s.writing.Lock()
	defer s.writing.Unlock()
	login, found, err := s.store.ReadBeeperLogin(ctx, userID)
	if err != nil {
		return err
	}
	if !found || s.connectionOf(userID) != connection {
		return ErrNotConnected
	}
	return s.store.UpdateBeeperPeople(context.WithoutCancel(ctx), userID, func(kept *vault.BeeperPeople) bool {
		return change(kept, appsOf(login))
	})
}

// merge takes a new read into the kept list. The picks and Ori's own sends
// stay; everything else is what Beeper says now.
func merge(kept *vault.BeeperPeople, known []knownPerson, partial bool, at time.Time, apps map[string]string) {
	before := map[ChatRef]vault.BeeperPerson{}
	for _, p := range kept.People {
		before[ChatRef{account: p.Account, chat: p.Chat}] = p
	}
	people := make([]vault.BeeperPerson, 0, len(known))
	taken := map[ChatRef]bool{}
	for _, one := range known {
		// A chat can move from one page to the next while Ori reads them.
		if one.self || apps[one.Chat.account] == "" || taken[one.Chat] {
			continue
		}
		taken[one.Chat] = true
		p, had := before[one.Chat]
		if !had {
			p = vault.BeeperPerson{Key: uuid.NewString(), Account: one.Chat.account, Chat: one.Chat.chat}
		}
		delete(before, one.Chat)
		p.Name, p.LastTalked = one.Name, one.LastTalked
		people = append(people, p)
	}
	for _, p := range kept.People {
		if _, missing := before[ChatRef{account: p.Account, chat: p.Chat}]; !missing {
			continue
		}
		// Beyond the chats that Ori looks at, someone kept close is not gone:
		// they stay with their last known date. Anyone else who is missing leaves
		// the list, and only their pick or a recent send is remembered.
		if !partial || !p.Close || !listed(p, apps) {
			p.Name, p.LastTalked = "", time.Time{}
			if !p.Close && at.Sub(p.Wrote) >= quietAfter {
				continue
			}
		}
		people = append(people, p)
	}
	kept.People, kept.Partial, kept.ReadAt = people, partial, at
}

// KeepClose ticks or unticks one person. From then on the picks are the
// person's own. A key that stands for nobody changes nothing.
func (s *Service) KeepClose(ctx context.Context, userID, key string, keep bool) error {
	there := false
	err := s.changePeople(ctx, userID, s.connectionOf(userID), func(kept *vault.BeeperPeople, apps map[string]string) bool {
		at := indexOf(kept.People, key, apps)
		if there = at >= 0; !there || kept.People[at].Close == keep {
			return false
		}
		kept.People[at].Close, kept.Picks = keep, vault.BeeperPicksOwn
		return true
	})
	if err == nil && !there {
		return ErrNotListed
	}
	return err
}

func indexOf(people []vault.BeeperPerson, key string, apps map[string]string) int {
	return slices.IndexFunc(people, func(p vault.BeeperPerson) bool { return key != "" && p.Key == key && listed(p, apps) })
}

// PersonToWrite finds who a row's key stands for and makes sure that Beeper
// still has the chat. A chat that is gone, or no longer with one person, leaves
// the list at once.
func (s *Service) PersonToWrite(ctx context.Context, userID, key string) (Person, error) {
	login, err := s.connected(ctx, userID)
	if err != nil {
		return Person{}, err
	}
	kept, err := s.store.ReadBeeperPeople(ctx, userID)
	if err != nil {
		return Person{}, err
	}
	apps := appsOf(login)
	at := indexOf(kept.People, key, apps)
	if at < 0 {
		return Person{}, ErrNotListed
	}
	p := kept.People[at]
	chat := ChatRef{account: p.Account, chat: p.Chat}
	_, err = s.client.checkChat(ctx, credentialOf(login), chat)
	switch {
	case errors.Is(err, ErrTokenRefused):
		s.markRefused(ctx, userID, login.Token)
	case errors.Is(err, ErrChatGone), errors.Is(err, ErrChatChanged):
		_ = s.changePeople(ctx, userID, s.connectionOf(userID), func(kept *vault.BeeperPeople, apps map[string]string) bool {
			at := indexOf(kept.People, key, apps)
			if at >= 0 {
				kept.People[at].Name, kept.People[at].LastTalked = "", time.Time{}
			}
			return at >= 0
		})
	}
	if err != nil {
		return Person{}, err
	}
	return Person{Chat: chat, Name: p.Name, App: apps[p.Account], LastTalked: lastTalked(p)}, nil
}

// NoteSent remembers that a card of Ori's ended Sent for this chat. How soon
// Beeper's own date moves after a send is not measured.
func (s *Service) NoteSent(ctx context.Context, userID string, to ChatRef) error {
	return s.changePeople(ctx, userID, s.connectionOf(userID), func(kept *vault.BeeperPeople, _ map[string]string) bool {
		at := slices.IndexFunc(kept.People, func(p vault.BeeperPerson) bool { return p.Account == to.account && p.Chat == to.chat })
		if at < 0 {
			// Not read yet: the next read finds it here.
			at = len(kept.People)
			kept.People = append(kept.People, vault.BeeperPerson{Key: uuid.NewString(), Account: to.account, Chat: to.chat})
		}
		kept.People[at].Wrote = s.now().UTC()
		return true
	})
}
