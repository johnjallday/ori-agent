package beeper

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

// Who the person talks to most is measured by how many messages they wrote
// themselves in each one-to-one chat lately. A chat in which only the other
// side writes counts nothing, however busy it is.
//
// Ori counts for its one suggestion only. It takes a message's date, whose it
// is and what kind it is. What it says has no field here.
const (
	countWindow  = 90 * 24 * time.Hour
	countChats   = 60 // the newest chats
	countPages   = 10 // per chat
	countTimeout = 20 * time.Second
	// countGone is how many of the first chats may be gone before it is the
	// route that Beeper does not have.
	countGone = 3
	// countFailed is how many chats may fail before the rest say too little
	// about who the person writes to most.
	countFailed = 3
	// countAgain is how long Ori waits after a count that did not work.
	countAgain = 24 * time.Hour
)

// ErrNotCounted means that Beeper did not let Ori count, so there is no
// suggestion.
var ErrNotCounted = errors.New("beeper: the messages could not be counted")

// errNobody means that there was nobody to count yet, which is worth another try.
var errNobody = fmt.Errorf("nobody lately: %w", ErrNotCounted)

type reportedMessage struct {
	Timestamp string `json:"timestamp"`
	Mine      bool   `json:"isSender"`
	Type      string `json:"type"`
	Hidden    bool   `json:"isHidden"`
}

// written is false for a reaction, a notice of the app and a hidden message.
func (m reportedMessage) written() bool {
	return !m.Hidden && m.Type != "REACTION" && m.Type != "NOTICE"
}

// SuggestClose fills Keep close once, with the people the person writes to
// most. It does nothing once there is a suggestion, or the person picked
// anyone. The error says why there is none yet; the list is right either way.
func (s *Service) SuggestClose(ctx context.Context, userID string) (ContactList, error) {
	s.mu.Lock()
	counting := &s.person(userID).counting
	s.mu.Unlock()
	counting.Lock() // a second tab waits and finds the suggestion made
	defer counting.Unlock()
	err := s.suggest(ctx, userID)
	list, readErr := s.People(ctx, userID)
	return list, cmp.Or(err, readErr)
}

func (s *Service) suggest(ctx context.Context, userID string) error {
	connection := s.connectionOf(userID)
	login, err := s.connected(ctx, userID)
	if err != nil {
		return err
	}
	kept, err := s.store.ReadBeeperPeople(ctx, userID)
	if err != nil || kept.Picks != "" || kept.ReadAt.IsZero() {
		return err
	}
	s.mu.Lock()
	last := s.person(userID).notCounted
	s.mu.Unlock()
	if since := s.now().Sub(last); since >= 0 && since < countAgain {
		return ErrNotCounted // not at each opening
	}
	most, err := s.mostWritten(ctx, login, kept.People)
	switch {
	case errors.Is(err, ErrTokenRefused):
		s.markRefused(ctx, userID, login.Token)
	case errors.Is(err, ErrNotCounted) && !errors.Is(err, errNobody):
		s.setNotCounted(userID, s.now())
	}
	if err != nil {
		return err
	}
	return s.changePeople(ctx, userID, connection, func(kept *vault.BeeperPeople, _ map[string]string) bool {
		if kept.Picks != "" {
			return false // the person picked someone meanwhile
		}
		kept.Picks = vault.BeeperPicksSuggested
		for i := range kept.People {
			kept.People[i].Close = slices.Contains(most, kept.People[i].Key)
		}
		return true
	})
}

func (s *Service) setNotCounted(userID string, at time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.person(userID).notCounted = at
}

// mostWritten returns the keys of the people the person wrote to most. When the
// time runs out it stands on the newest chats counted until then, if those are
// enough for a full suggestion.
func (s *Service) mostWritten(ctx context.Context, login vault.BeeperLogin, people []vault.BeeperPerson) ([]string, error) {
	since, apps := s.now().Add(-countWindow), appsOf(login)
	recent := slices.DeleteFunc(slices.Clone(people), func(p vault.BeeperPerson) bool {
		return !listed(p, apps) || lastTalked(p).Before(since)
	})
	slices.SortStableFunc(recent, func(a, b vault.BeeperPerson) int { return lastTalked(b).Compare(lastTalked(a)) })
	recent = recent[:min(len(recent), countChats)]
	if len(recent) == 0 {
		return nil, errNobody
	}

	type score struct {
		key   string
		wrote int
	}
	var scores []score
	counted, gone, failed := false, 0, 0
	counting, cancel := context.WithTimeout(ctx, countTimeout)
	defer cancel()
	for _, p := range recent {
		wrote, err := s.client.countWritten(counting, credentialOf(login), ChatRef{account: p.Account, chat: p.Chat}, since)
		if errors.Is(err, ErrChatGone) {
			if gone++; !counted && gone == countGone {
				return nil, ErrNotCounted
			}
			continue
		}
		if ctx.Err() != nil {
			return nil, ctx.Err() // the page is gone
		}
		if err != nil && counting.Err() != nil {
			if len(scores) >= keepCloseSize {
				break
			}
			return nil, ErrNotCounted
		}
		if errors.Is(err, ErrUnexpected) || errors.Is(err, ErrSlow) {
			// One chat that Beeper cannot read does not cost the others.
			if failed++; failed == countFailed {
				return nil, ErrNotCounted
			}
			continue
		}
		if err != nil {
			return nil, err
		}
		counted = true
		if wrote > 0 {
			scores = append(scores, score{key: p.Key, wrote: wrote})
		}
	}
	if !counted {
		return nil, ErrNotCounted
	}
	// Of equals the one they talked to last comes first.
	slices.SortStableFunc(scores, func(a, b score) int { return b.wrote - a.wrote })
	var keys []string
	for _, one := range scores[:min(len(scores), keepCloseSize)] {
		keys = append(keys, one.key)
	}
	return keys, nil
}

// countWritten counts the messages the person wrote in one chat since a date.
// The reference names no page size and no order inside a page, so neither is
// relied on.
func (c *Client) countWritten(ctx context.Context, credential Credential, chat ChatRef, since time.Time) (int, error) {
	count, cursor := 0, ""
	for range countPages {
		path := chatPath(chat) + "/messages"
		if cursor != "" {
			path += "?" + url.Values{"cursor": {cursor}, "direction": {"before"}}.Encode()
		}
		got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: path, credential: &credential, maxBytes: maxChatsBytes})
		if err != nil {
			return 0, err
		}
		switch got.status {
		case http.StatusUnauthorized:
			return 0, ErrTokenRefused
		case http.StatusNotFound, http.StatusGone:
			return 0, ErrChatGone
		}
		var page struct {
			Items   []reportedMessage `json:"items"`
			HasMore bool              `json:"hasMore"`
			Oldest  string            `json:"oldestCursor"`
		}
		if !got.ok() || json.Unmarshal(got.body, &page) != nil || page.Items == nil {
			return 0, ErrUnexpected
		}
		older := false
		for _, message := range page.Items {
			at, err := time.Parse(time.RFC3339, message.Timestamp)
			if err != nil {
				continue
			}
			if at.Before(since) {
				older = true
			} else if message.Mine && message.written() {
				count++
			}
		}
		if older || !page.HasMore || page.Oldest == "" || page.Oldest == cursor {
			break
		}
		cursor = page.Oldest
	}
	return count, nil
}
