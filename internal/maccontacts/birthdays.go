package maccontacts

import (
	"cmp"

	"github.com/johnjallday/ori-agent/internal/personname"
)

// contact is what the cards of one contact have in common.
func (c Card) contact() string { return cmp.Or(c.Person, c.ID) }

// BirthdaysOf returns the birthdays that soon holds for, by the name in names
// whose contact has them, without the year. See birthdayOf for who counts.
//
// It starts from the few contacts with such a birthday: comparing everybody
// with everybody takes seconds in a large address book.
func (b Book) BirthdaysOf(names []string, soon func(Birthday) bool) map[string]Birthday {
	some := map[string]bool{}
	for _, card := range b.Cards {
		if card.Birthday != nil && soon(*card.Birthday) {
			some[card.contact()] = true
		}
	}
	out := map[string]Birthday{}
	for _, card := range b.Cards {
		if !some[card.contact()] {
			continue
		}
		for _, name := range names {
			if !personname.Same(card.Name(), name) {
				continue
			}
			if born, ok := b.birthdayOf(name); ok && soon(born) {
				out[name] = born
			}
		}
	}
	return out
}

// birthdayOf is the birthday of the contact with this whole name. There is none
// when another contact has the name or may have it, and none when the contact's
// cards name different days: in doubt the note would go to the wrong person.
func (b Book) birthdayOf(name string) (Birthday, bool) {
	who, whole := "", false
	for _, card := range b.Cards {
		same := personname.Same(card.Name(), name)
		if !same && !card.named(name) && !card.mayBeNamed(name) {
			continue
		}
		if who != "" && who != card.contact() {
			return Birthday{}, false
		}
		who, whole = card.contact(), whole || same
	}
	var born Birthday
	if !whole {
		return born, false
	}
	for _, card := range b.Cards {
		if card.contact() != who || card.Birthday == nil {
			continue
		}
		day := Birthday{Month: card.Birthday.Month, Day: card.Birthday.Day}
		if born != (Birthday{}) && born != day {
			return Birthday{}, false
		}
		born = day
	}
	return born, born != Birthday{}
}
