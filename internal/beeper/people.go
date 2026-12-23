package beeper

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/vault"
	"golang.org/x/text/unicode/norm"
)

// Limits of one look for a person. Beeper lists chats by last activity, so the
// people someone talks to are on the first pages.
const (
	chatsPerPage    = 200
	maxChatPages    = 5
	maxChatsBytes   = 8 << 20
	findTimeout     = 15 * time.Second
	noteToSelfTitle = "Note to self"
)

// Why Ori cannot look for people. Closed, slow, refused and not understood are
// the client's errors, and a locked vault is the vault's.
var (
	ErrNotConnected = errors.New("beeper: not connected")
	ErrNoAccounts   = errors.New("beeper: no account is chosen")
)

// ChatRef is Beeper's own name for one chat. It is for Ori's code only, never
// for a page, a model, a log or a saved card, and prints as nothing.
type ChatRef struct {
	account string
	chat    string
}

// String keeps Beeper's IDs out of anything that prints a ChatRef.
func (ChatRef) String() string { return "beeper chat" }

// GoString does the same for %#v.
func (ChatRef) GoString() string { return "beeper chat" }

// Person is someone the person has a one-to-one chat with.
type Person struct {
	Chat ChatRef
	Name string
	App  string
	// LastTalked is zero when Beeper names no date.
	LastTalked time.Time
}

// Found is who a name matched. Partial is true when older chats were not
// looked at.
type Found struct {
	People  []Person
	Partial bool
}

// reportedChat is what Ori takes from a chat. Beeper also sends a preview of
// the last message, phone numbers and addresses. They have no field here, so
// they are not decoded.
type reportedChat struct {
	ID           string `json:"id"`
	AccountID    string `json:"accountID"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	LastActivity string `json:"lastActivity"`
	Participants struct {
		Total int `json:"total"`
		Items []struct {
			FullName string `json:"fullName"`
			IsSelf   bool   `json:"isSelf"`
		} `json:"items"`
	} `json:"participants"`
}

// onlySelf is true when nobody but the person is in the chat.
func (c reportedChat) onlySelf() bool {
	return len(c.Participants.Items) == 1 && c.Participants.Total <= 1 && c.Participants.Items[0].IsSelf
}

// oneToOne holds for a chat with one other person, and for Beeper's Note to
// self. How Beeper types that one is not measured, so it is also known by its
// title and by having nobody else in it.
func (c reportedChat) oneToOne() bool {
	if c.ID == "" || c.AccountID == "" {
		return false
	}
	if c.Type == "single" {
		return c.Participants.Total <= 2
	}
	return c.onlySelf() && fold(c.Title) == fold(noteToSelfTitle)
}

// names are the names a chat's person goes by, the one to show first. A phone
// number or an address in place of a name is not one.
func (c reportedChat) names() []string {
	var out []string
	add := func(name string) {
		if name = cleanName(name); name != "" && !looksPrivate(name) && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	add(c.Title)
	for _, participant := range c.Participants.Items {
		if !participant.IsSelf {
			add(participant.FullName)
		}
	}
	if c.onlySelf() {
		add(noteToSelfTitle)
	}
	return out
}

// connected returns a connection that may be used now.
func (s *Service) connected(ctx context.Context, userID string) (vault.BeeperLogin, error) {
	login, found, err := s.read(ctx, userID)
	switch {
	case err != nil:
		return vault.BeeperLogin{}, err
	case !found:
		return vault.BeeperLogin{}, ErrNotConnected
	case !s.usable(login):
		return vault.BeeperLogin{}, ErrTokenRefused
	case len(login.Accounts) == 0:
		return vault.BeeperLogin{}, ErrNoAccounts
	}
	return login, nil
}

// HasConnection reports whether the person has a connection, working or not.
// It asks Beeper nothing.
func (s *Service) HasConnection(ctx context.Context, userID string) bool {
	_, found, err := s.read(ctx, userID)
	return found || err != nil
}

// Ready says why Ori could not look for people now, or nil.
func (s *Service) Ready(ctx context.Context, userID string) error {
	if _, err := s.connected(ctx, userID); err != nil {
		return err
	}
	return s.client.Open(ctx)
}

// FindPeople looks for name among the one-to-one chats of the accounts the
// person ticked, archived ones too. It reads no message.
func (s *Service) FindPeople(ctx context.Context, userID, name string) (Found, error) {
	known, partial, err := s.knownPeople(ctx, userID)
	if err != nil {
		return Found{}, err
	}
	asked := NameWords(name)
	var whole, starts []Person
	for _, one := range known {
		switch {
		case matches(one.names, asked, func(word, want string) bool { return word == want }):
			whole = append(whole, one.Person)
		case matches(one.names, asked, strings.HasPrefix):
			starts = append(starts, one.Person)
		}
	}
	if len(whole) == 0 {
		whole = starts
	}
	return Found{People: whole, Partial: partial}, nil
}

// knownPerson is a person with every name their chat gives them.
type knownPerson struct {
	Person
	names []string
	// self is Beeper's Note to self.
	self bool
}

// knownPeople reads Beeper's chat list once and returns who is in it: the one
// rule for a card, a lookup and the Contacts list.
func (s *Service) knownPeople(ctx context.Context, userID string) (known []knownPerson, partial bool, err error) {
	login, err := s.connected(ctx, userID)
	if err != nil {
		return nil, false, err
	}
	apps := appsOf(login)
	looking, cancel := context.WithTimeout(ctx, findTimeout)
	defer cancel()
	chats, partial, err := s.client.chats(looking, credentialOf(login))
	if errors.Is(err, ErrTokenRefused) {
		s.markRefused(ctx, userID, login.Token)
	}
	if err != nil {
		return nil, false, err
	}
	for _, chat := range chats {
		app, ticked := apps[chat.AccountID]
		names := chat.names()
		if !ticked || !chat.oneToOne() || len(names) == 0 {
			continue
		}
		person := Person{Chat: ChatRef{account: chat.AccountID, chat: chat.ID}, Name: names[0], App: app}
		if at, err := time.Parse(time.RFC3339, chat.LastActivity); err == nil {
			person.LastTalked = at.UTC()
		}
		known = append(known, knownPerson{Person: person, names: names, self: chat.onlySelf() || fold(chat.Title) == fold(noteToSelfTitle)})
	}
	return known, partial, nil
}

// appsOf names the ticked accounts by Beeper's ID for them.
func appsOf(login vault.BeeperLogin) map[string]string {
	apps := map[string]string{}
	for _, account := range login.Accounts {
		apps[account.ID] = account.Name
	}
	return apps
}

// matches holds when one of names has every asked word.
func matches(names, asked []string, same func(word, want string) bool) bool {
	if len(asked) == 0 {
		return false
	}
	return slices.ContainsFunc(names, func(name string) bool {
		words := NameWords(name)
		for _, want := range asked {
			if !slices.ContainsFunc(words, func(word string) bool { return same(word, want) }) {
				return false
			}
		}
		return true
	})
}

// NameWords are the words of a name or a sentence, without case and accents.
func NameWords(text string) []string {
	return strings.FieldsFunc(fold(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

func fold(text string) string {
	var out strings.Builder
	for _, r := range norm.NFD.String(strings.TrimSpace(text)) {
		if !unicode.Is(unicode.Mn, r) {
			out.WriteRune(unicode.ToLower(r))
		}
	}
	return norm.NFC.String(out.String())
}

// chats lists the newest chats, page by page. partial is true when Beeper has
// more than Ori looks at.
func (c *Client) chats(ctx context.Context, credential Credential) (all []reportedChat, partial bool, err error) {
	cursor := ""
	for range maxChatPages {
		query := url.Values{"limit": {strconv.Itoa(chatsPerPage)}}
		if cursor != "" {
			query.Set("cursor", cursor)
			query.Set("direction", "before")
		}
		got, err := c.send(ctx, c.requestTimeout, request{
			method: http.MethodGet, path: "/v1/chats?" + query.Encode(), credential: &credential, maxBytes: maxChatsBytes,
		})
		if err != nil {
			return nil, false, err
		}
		if got.status == http.StatusUnauthorized {
			return nil, false, ErrTokenRefused
		}
		var page struct {
			Items   []reportedChat `json:"items"`
			HasMore bool           `json:"hasMore"`
			Oldest  string         `json:"oldestCursor"`
		}
		if !got.ok() || json.Unmarshal(got.body, &page) != nil || page.Items == nil {
			return nil, false, ErrUnexpected
		}
		all = append(all, page.Items...)
		if !page.HasMore {
			return all, false, nil
		}
		if page.Oldest == "" || page.Oldest == cursor {
			return all, true, nil
		}
		cursor = page.Oldest
	}
	return all, true, nil
}
