package maccontacts

import (
	"fmt"
	"strings"
	"testing"
)

func TestMayBeSame(t *testing.T) {
	cases := []struct {
		number, own string
		same        bool
	}{
		{"+15555550143", "+1 555 555 0143", true},
		{"+15555550143", "(555) 555-0143", true},
		{"+15555550143", "1-555-555-0143", true},
		{"+15555550143", "001 555 555 0143", true},
		{"+15555550143", "011 1 555 555 0143", true},
		{"+15555550143", "555.555.0143 ext. 12", true},
		{"+15555550143", "WhatsApp +1 555 555 0143", true},
		{"+15555550143", "work: 555 555 0143 x12", true},
		{"+15555550143", "555 555 0143, 555 555 0199", true}, // two in one field
		{"+15555550143", "555 555 0144, 555 555 0199", false},
		{"+15555550143", "555-0143", true},   // no area code
		{"+15555550143", "٥٥٥٥٥٥٠١٤٣", true}, // other numerals
		{"+15555550143", "555 555 0144", false},
		{"+15555550143", "+1 555 555 0144", false},
		{"+15555550143", "444 555 0143", false}, // another area code
		{"+15555550143", "0143", false},         // too short to say anything
		{"+15555550143", "", false},
		{"+447700900123", "07700 900123", true},
		{"+447700900123", "+44 (0)7700 900123", true},
		{"+447700900123", "07700 900124", false},
		{"+821055501234", "010-5550-1234", true},
		{"+390655501234", "06 5550 1234", true},
		{"+5491155501234", "+54 11 5550 1234", true}, // the 9 of a mobile from abroad
		{"+525555501234", "+52 1 55 5550 1234", true},
		{"+447700900123", "+49 7700 900123", false}, // another country
	}
	for _, c := range cases {
		if got := mayBeSame(c.number, c.own); got != c.same {
			t.Errorf("mayBeSame(%q, %q) = %v", c.number, c.own, got)
		}
	}
}

func TestInternational(t *testing.T) {
	for in, want := range map[string]string{"+1 555 555 0143": "+15555550143", " +15555550143 ": "+15555550143", "5555550143": "", "+0155555501": "", "+15x": "", "": "", "+1555CALLME": ""} {
		got, ok := International(in)
		if ok != (want != "") || (ok && got != want) {
			t.Errorf("International(%q) = %q, %v", in, got, ok)
		}
	}
}

func madeUp(cards ...Card) Book {
	for i := range cards {
		if cards[i].ID == "" {
			cards[i].ID = fmt.Sprintf("c%d", i)
		}
		if cards[i].Person == "" {
			cards[i].Person = cards[i].ID
		}
		if cards[i].Account == "" {
			cards[i].Account = "a"
		}
	}
	return Book{Accounts: []Account{{ID: "a", Name: "iCloud"}, {ID: "b", Name: "On My Mac"}}, Default: "a", Cards: cards}
}

func TestPropose(t *testing.T) {
	const number = "+15555550142"
	dana := Person{Names: []string{"Dana Kim"}, Number: number}
	for name, c := range map[string]struct {
		person Person
		book   Book
		want   string // kind, card and account
	}{
		"no contact":                {dana, madeUp(), "contact  a"},
		"the one contact":           {dana, madeUp(Card{Given: "Dana", Family: "Kim", Account: "b"}), "number c0 b"},
		"case and accents":          {Person{Names: []string{"JOSÉ díaz"}, Number: number}, madeUp(Card{Given: "Jose", Family: "Diaz"}), "number c0 a"},
		"all in one name field":     {dana, madeUp(Card{Given: "Dana Kim"}), "number c0 a"},
		"with a middle name":        {dana, madeUp(Card{Given: "Dana", Middle: "Lee", Family: "Kim"}), "number c0 a"},
		"family name first":         {Person{Names: []string{"김다나"}, Number: number}, madeUp(Card{Given: "다나", Family: "김"}), "number c0 a"},
		"another number of theirs":  {dana, madeUp(Card{Given: "Dana", Family: "Kim", Numbers: []Number{{Value: "555 555 0190"}}}), "number c0 a"},
		"held in another spelling":  {dana, madeUp(Card{Given: "Dana", Family: "Kim", Numbers: []Number{{Value: "(555) 555-0142"}}}), ""},
		"held by somebody else":     {dana, madeUp(Card{Given: "Mum", Numbers: []Number{{Value: "15555550142"}}}), ""},
		"two contacts of one name":  {dana, madeUp(Card{Given: "Dana", Family: "Kim"}, Card{Given: "dana", Family: "KIM", Account: "b"}), ""},
		"one contact, two accounts": {dana, madeUp(Card{ID: "x", Person: "p", Given: "Dana", Family: "Kim", Account: "b"}, Card{ID: "y", Person: "p", Given: "Dana", Family: "Kim"}), "number y a"},
		"only a first name there":   {dana, madeUp(Card{Given: "Dana"}), "contact  a"},
		"the words turned around":   {dana, madeUp(Card{Given: "Kim", Family: "Dana"}), ""},
		"the name is a nickname":    {dana, madeUp(Card{Given: "Danielle", Family: "Kimball", Nickname: "Dana Kim"}), ""},
		"two names, one contact":    {Person{Names: []string{"Dee", "Dana Kim"}, Number: number}, madeUp(Card{Given: "Dana", Family: "Kim"}), "number c0 a"},
		"no country code":           {Person{Names: []string{"Dana Kim"}, Number: "5555550142"}, madeUp(), ""},
		"no name":                   {Person{Number: number}, madeUp(), ""},
		"no account to save it in":  {dana, Book{Default: "a"}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			change, ok := c.book.Propose(c.person)
			got := ""
			if ok {
				got = fmt.Sprintf("%s %s %s", change.Kind, change.Card, change.Account)
			}
			if got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
			if ok && change.Number != number {
				t.Fatal("another number")
			}
		})
	}
}

func TestNothingPrintsWhatItHolds(t *testing.T) {
	book := madeUp(Card{Given: "Dana", Numbers: []Number{{Value: "+15555550142"}}})
	person := Person{Names: []string{"Dana"}, Number: "+15555550142"}
	change := Change{Name: "Dana", Number: "+15555550142"}
	wrote := Wrote{Given: "Dana", Number: Number{Value: "+15555550142"}}
	for _, value := range []any{book, person, change, wrote, &book, &change} {
		for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
			if text := fmt.Sprintf(format, value); strings.Contains(text, "Dana") || strings.Contains(text, "0142") {
				t.Errorf("%s of %T prints %q", format, value, text)
			}
		}
	}
}
