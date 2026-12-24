package beeper

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// The phone numbers of the people in Keep close, for the changes Ori offers to
// your Mac's Contacts app (internal/contactchange).
//
// Beeper's contact list for an account names a number, and its reference calls
// the "id" there the primary key of a person. The other person in a one-to-one
// chat has the same ID, so the number is tied to a row by that and never by a
// name. The IDs can hold a number themselves: they stay in this file. The list
// and its record hold no number.
const (
	contactsPerPage  = 200
	maxContactPages  = 25 // of one account
	maxContactsBytes = 8 << 20
	// numbersFor is how many people Ori looks up at one time.
	numbersFor     = 100
	numbersTimeout = 30 * time.Second
)

// Reachable is someone in Keep close and the number Beeper has for them.
type Reachable struct {
	Key string // of their row
	// Names are what the person goes by, the one on the list first.
	Names []string
	App   string
	// Number is "+", the country code and digits.
	Number string
}

// String keeps the number out of anything that prints a Reachable.
func (Reachable) String() string { return "a person with a number" }

// GoString does the same for %#v.
func (Reachable) GoString() string { return "a person with a number" }

// reportedUser is what Ori takes of a person here, and only here.
type reportedUser struct {
	ID       string `json:"id"`
	FullName string `json:"fullName"`
	Number   string `json:"phoneNumber"`
	IsSelf   bool   `json:"isSelf"`
}

// CloseNumbers looks up the numbers of the people in Keep close. Someone whom
// Beeper names no number for, or more than one, is left out, and so is the
// person's own number. An error means that nothing can be said about anybody.
func (s *Service) CloseNumbers(ctx context.Context, userID string) ([]Reachable, error) {
	login, err := s.connected(ctx, userID)
	if err != nil {
		return nil, err
	}
	kept, err := s.store.ReadBeeperPeople(ctx, userID)
	if err != nil {
		return nil, err
	}
	apps := appsOf(login)
	people := slices.DeleteFunc(slices.Clone(kept.People), func(p vault.BeeperPerson) bool { return !p.Close || !listed(p, apps) })
	looking, cancel := context.WithTimeout(ctx, numbersTimeout)
	defer cancel()
	found, err := s.client.numbersOf(looking, credentialOf(login), people[:min(len(people), numbersFor)], apps)
	if errors.Is(err, ErrTokenRefused) {
		s.markRefused(ctx, userID, login.Token)
	}
	return found, err
}

func (c *Client) numbersOf(ctx context.Context, credential Credential, people []vault.BeeperPerson, apps map[string]string) ([]Reachable, error) {
	type wanted struct {
		Reachable
		numbers []string
	}
	var order []*wanted
	byAccount := map[string]map[string][]*wanted{} // account, then Beeper's ID of the person
	own := map[string]bool{}
	for _, p := range people {
		others, self, err := c.chatPeople(ctx, credential, ChatRef{account: p.Account, chat: p.Chat})
		if errors.Is(err, ErrChatGone) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if number, ok := maccontacts.International(self.Number); ok {
			own[number] = true
		}
		if len(others) != 1 || others[0].ID == "" {
			continue
		}
		one := &wanted{Reachable: Reachable{Key: p.Key, Names: []string{p.Name}, App: apps[p.Account]}}
		one.alsoNamed(others[0].FullName)
		order = append(order, one)
		if byAccount[p.Account] == nil {
			byAccount[p.Account] = map[string][]*wanted{}
		}
		byAccount[p.Account][others[0].ID] = append(byAccount[p.Account][others[0].ID], one)
	}
	for account, ids := range byAccount {
		err := c.contacts(ctx, credential, account, func(contact reportedUser) {
			number, ok := maccontacts.International(contact.Number)
			if !ok {
				return
			}
			if contact.IsSelf {
				own[number] = true
				return
			}
			for _, one := range ids[contact.ID] {
				one.alsoNamed(contact.FullName)
				if !slices.Contains(one.numbers, number) {
					one.numbers = append(one.numbers, number)
				}
			}
		})
		if err != nil {
			return nil, err
		}
	}
	var out []Reachable
	for _, one := range order {
		if len(one.numbers) == 1 && !own[one.numbers[0]] {
			one.Number = one.numbers[0]
			out = append(out, one.Reachable)
		}
	}
	return out, nil
}

func (r *Reachable) alsoNamed(name string) {
	if name = cleanName(name); name != "" && !looksPrivate(name) && !slices.Contains(r.Names, name) {
		r.Names = append(r.Names, name)
	}
}

// chatPeople names who else is in a chat, and the person themselves.
func (c *Client) chatPeople(ctx context.Context, credential Credential, chat ChatRef) (others []reportedUser, self reportedUser, err error) {
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: chatPath(chat), credential: &credential, maxBytes: maxContactsBytes})
	if err != nil {
		return nil, reportedUser{}, err
	}
	switch got.status {
	case http.StatusUnauthorized:
		return nil, reportedUser{}, ErrTokenRefused
	case http.StatusNotFound, http.StatusGone:
		return nil, reportedUser{}, ErrChatGone
	}
	var answer struct {
		ID           string `json:"id"`
		AccountID    string `json:"accountID"`
		Participants *struct {
			Items   []reportedUser `json:"items"`
			HasMore bool           `json:"hasMore"`
		} `json:"participants"`
	}
	if !got.ok() || json.Unmarshal(got.body, &answer) != nil || answer.Participants == nil {
		return nil, reportedUser{}, ErrUnexpected
	}
	if answer.ID != chat.chat || answer.AccountID != chat.account || answer.Participants.HasMore {
		return nil, reportedUser{}, nil
	}
	for _, person := range answer.Participants.Items {
		if person.IsSelf {
			self = person
		} else {
			others = append(others, person)
		}
	}
	return others, self, nil
}

// contacts hands every contact of an account to take, page by page, up to a
// limit. Beyond it a person is simply not found.
func (c *Client) contacts(ctx context.Context, credential Credential, account string, take func(reportedUser)) error {
	cursor := ""
	for range maxContactPages {
		query := url.Values{"limit": {strconv.Itoa(contactsPerPage)}}
		if cursor != "" {
			query.Set("cursor", cursor)
			query.Set("direction", "before")
		}
		got, err := c.send(ctx, c.requestTimeout, request{
			method: http.MethodGet, path: "/v1/accounts/" + url.PathEscape(account) + "/contacts/list?" + query.Encode(),
			credential: &credential, maxBytes: maxContactsBytes,
		})
		if err != nil {
			return err
		}
		if got.status == http.StatusUnauthorized {
			return ErrTokenRefused
		}
		var page struct {
			Items   []reportedUser `json:"items"`
			HasMore bool           `json:"hasMore"`
			Oldest  string         `json:"oldestCursor"`
		}
		if !got.ok() || json.Unmarshal(got.body, &page) != nil || page.Items == nil {
			return ErrUnexpected
		}
		for _, contact := range page.Items {
			take(contact)
		}
		if !page.HasMore || page.Oldest == "" || page.Oldest == cursor {
			return nil
		}
		cursor = page.Oldest
	}
	return nil
}

// ContactChanges is what Ori keeps of the changes to the address book. It is
// empty without a connection.
func (s *Service) ContactChanges(ctx context.Context, userID string) (vault.ContactChanges, error) {
	if s.store == nil {
		return vault.ContactChanges{}, nil
	}
	return s.store.ReadContactChanges(ctx, userID)
}

// UpdateContactChanges changes what Ori keeps of them. Without a connection it
// is ErrNotConnected and nothing is kept.
func (s *Service) UpdateContactChanges(ctx context.Context, userID string, change func(changes *vault.ContactChanges) bool) error {
	if s.store == nil {
		return ErrNotConnected
	}
	s.writing.Lock()
	defer s.writing.Unlock()
	err := s.store.UpdateContactChanges(context.WithoutCancel(ctx), userID, change)
	if errors.Is(err, vault.ErrRecordNotFound) {
		return ErrNotConnected
	}
	return err
}
