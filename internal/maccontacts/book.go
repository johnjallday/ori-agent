package maccontacts

import (
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/personname"
)

// Book is an address book as the helper reads it: names, numbers, birthdays and
// what identifies a card and its account. Nothing else is asked for.
type Book struct {
	Accounts []Account `json:"accounts"`
	// Default is the ID of the account a new contact goes to.
	Default string `json:"default"`
	Cards   []Card `json:"cards"`
}

// String keeps names and numbers out of anything that prints a Book.
func (Book) String() string { return "an address book" }

// GoString does the same for %#v.
func (Book) GoString() string { return "an address book" }

// Account is one account the Contacts app keeps cards in.
type Account struct {
	ID string `json:"id"`
	// Name is what macOS reports, which may say nothing to a person.
	Name string `json:"name"`
}

// Card is one contact in one account. The Contacts app shows the cards of one
// Person as a single contact.
type Card struct {
	ID           string    `json:"id"`
	Person       string    `json:"person"`
	Account      string    `json:"account"`
	Given        string    `json:"given,omitempty"`
	Middle       string    `json:"middle,omitempty"`
	Family       string    `json:"family,omitempty"`
	Nickname     string    `json:"nickname,omitempty"`
	Organization string    `json:"organization,omitempty"`
	Numbers      []Number  `json:"numbers,omitempty"`
	Birthday     *Birthday `json:"birthday,omitempty"`
}

// Number is a phone number of a card, as it is written there.
type Number struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// Birthday is a month and a day. Year is zero when the card has none.
type Birthday struct {
	Month int `json:"month"`
	Day   int `json:"day"`
	Year  int `json:"year,omitempty"`
}

// Name is the card's name as the Contacts app shows it.
func (c Card) Name() string {
	parts := []string{c.Given, c.Middle, c.Family}
	if personname.Unspaced(c.Given + c.Family) {
		parts = []string{c.Family, c.Middle, c.Given}
	}
	if name := strings.Join(strings.Fields(strings.Join(parts, " ")), " "); name != "" {
		return name
	}
	return strings.TrimSpace(c.Organization)
}

// named holds when name is this card's whole name, with or without a middle
// name.
func (c Card) named(name string) bool {
	return personname.Same(c.Name(), name) || personname.Same(Card{Given: c.Given, Family: c.Family}.Name(), name)
}

// mayBeNamed holds when Ori cannot rule out that name means this card: the same
// words in another order, a nickname, or a company.
func (c Card) mayBeNamed(name string) bool {
	return slices.ContainsFunc([]string{c.Name(), c.Given + " " + c.Family, c.Nickname, c.Organization}, func(own string) bool {
		return personname.Alike(own, name)
	})
}

func (b Book) card(id string) (Card, bool) {
	for _, card := range b.Cards {
		if card.ID == id {
			return card, true
		}
	}
	return Card{}, false
}

// holds is true when a card may hold number already, however it is written.
func (b Book) holds(number string) bool {
	return slices.ContainsFunc(b.Cards, func(card Card) bool {
		return slices.ContainsFunc(card.Numbers, func(own Number) bool { return mayBeSame(number, own.Value) })
	})
}

// Kind is what a change does.
type Kind string

// The two changes there are.
const (
	KindNumber  Kind = "number"  // a number for a contact that is there
	KindContact Kind = "contact" // a new contact
)

// Person is someone with a number that may be missing. The first name is the
// one to write; all of them are looked for.
type Person struct {
	Names  []string `json:"names"`
	Number string   `json:"number"`
}

// String keeps a number out of anything that prints a Person.
func (Person) String() string { return "a person with a number" }

// GoString does the same for %#v.
func (Person) GoString() string { return "a person with a number" }

// Change is one thing to add, exactly as a card shows it.
type Change struct {
	Kind Kind `json:"kind"`
	// Name is the contact's own name, or the one a new contact gets.
	Name   string `json:"name"`
	Number string `json:"number"`
	Label  string `json:"label"`
	// Card is the card that gets the number; empty for a new contact.
	Card        string `json:"card,omitempty"`
	Account     string `json:"account"`
	AccountName string `json:"account_name,omitempty"`
}

// String keeps a number out of anything that prints a Change.
func (Change) String() string { return "a contact change" }

// GoString does the same for %#v.
func (Change) GoString() string { return "a contact change" }

// Propose is the one change that would give p's number a contact, or false.
//
// There is none when a card may hold the number already, when more than one
// contact has the name, or when a contact only may have it: a wrong "no
// contact" would put a double into the address book.
func (b Book) Propose(p Person) (Change, bool) {
	if len(p.Names) == 0 || !international(p.Number) || b.holds(p.Number) {
		return Change{}, false
	}
	var sure []Card
	people := map[string]bool{}
	for _, card := range b.Cards {
		switch {
		case slices.ContainsFunc(p.Names, card.named):
			sure = append(sure, card)
			people[card.Person] = true
		case slices.ContainsFunc(p.Names, card.mayBeNamed):
			people[card.Person] = true
		}
	}
	change := Change{Kind: KindContact, Name: p.Names[0], Number: p.Number, Label: LabelMobile, Account: b.Default}
	switch {
	case len(people) > 1 || (len(people) == 1 && len(sure) == 0):
		return Change{}, false
	case len(people) == 1:
		// One contact can have a card in several accounts. The number goes to
		// one of them: the one in the default account, else the first.
		card := sure[max(slices.IndexFunc(sure, func(c Card) bool { return c.Account == b.Default }), 0)]
		change.Kind, change.Name, change.Card, change.Account = KindNumber, card.Name(), card.ID, card.Account
	}
	at := slices.IndexFunc(b.Accounts, func(a Account) bool { return a.ID == change.Account })
	if at < 0 {
		return Change{}, false // nowhere to save it that Ori could name
	}
	change.AccountName = b.Accounts[at].Name
	return change, true
}

// Added finds what a change wrote, in the address book as it is after it.
// before is the address book as it was, or nil when that is not known. It is
// false when there is nothing of it, or more than one thing it could be.
func (b Book) Added(before *Book, change Change) (Wrote, bool) {
	var found []Wrote
	given, family := personname.Split(change.Name)
	for _, card := range b.Cards {
		if card.Account != change.Account || (change.Kind == KindNumber && card.ID != change.Card) {
			continue
		}
		var was Card
		if before != nil {
			var had bool
			if was, had = before.card(card.ID); had != (change.Kind == KindNumber) {
				continue
			}
		}
		wrote := Wrote{Kind: change.Kind, Card: card.ID}
		if change.Kind == KindContact {
			if len(card.Numbers) != 1 || card.Given != given || card.Family != family {
				continue
			}
			wrote.Given, wrote.Family = given, family
		}
		fresh := slices.Clone(card.Numbers)
		for _, old := range was.Numbers {
			if at := slices.Index(fresh, old); at >= 0 {
				fresh = slices.Delete(fresh, at, at+1)
			}
		}
		for _, number := range fresh {
			if number.Label == change.Label && digitsOf(number.Value) == digitsOf(change.Number) {
				wrote.Number = number
				found = append(found, wrote)
			}
		}
	}
	if len(found) != 1 {
		return Wrote{}, false
	}
	return found[0], true
}

// Holds reports whether what was written is still there just so: for a number,
// once on its card; for a contact, with its name, its one number and nothing
// else that a read shows.
func (b Book) Holds(w Wrote) bool {
	card, ok := b.card(w.Card)
	if !ok {
		return false
	}
	times := 0
	for _, number := range card.Numbers {
		if number == w.Number {
			times++
		}
	}
	if times != 1 || w.Kind == KindNumber {
		return times == 1
	}
	only := Card{ID: card.ID, Person: card.Person, Account: card.Account, Given: w.Given, Family: w.Family}
	return len(card.Numbers) == 1 && card.Given == only.Given && card.Family == only.Family &&
		card.Middle == "" && card.Nickname == "" && card.Organization == "" && card.Birthday == nil
}
