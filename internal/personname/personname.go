// Package personname compares people's names without case and accents.
package personname

import (
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Fold is text without case, accents and the white space around it.
func Fold(text string) string {
	var out strings.Builder
	for _, r := range norm.NFD.String(strings.TrimSpace(text)) {
		if !unicode.Is(unicode.Mn, r) {
			out.WriteRune(unicode.ToLower(r))
		}
	}
	return norm.NFC.String(out.String())
}

// Words are the words of a name or a sentence, without case and accents.
func Words(text string) []string {
	return strings.FieldsFunc(Fold(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// Same holds for one whole name written twice. A name in a script that puts no
// space between its parts is the same with and without one.
func Same(a, b string) bool {
	x, y := whole(a), whole(b)
	return x != "" && x == y
}

func whole(name string) string {
	parts := strings.Fields(Fold(name))
	if Unspaced(name) {
		return strings.Join(parts, "")
	}
	return strings.Join(parts, " ")
}

// Alike holds for two names with the same words in any order, whatever stands
// between them. It may be the same name or not.
func Alike(a, b string) bool {
	x, y := Words(a), Words(b)
	slices.Sort(x)
	slices.Sort(y)
	return len(x) > 0 && slices.Equal(x, y)
}

// Unspaced reports whether name is in a script whose names have the family name
// first and need no space: Chinese, Japanese or Korean.
func Unspaced(name string) bool {
	return strings.ContainsFunc(name, func(r rune) bool {
		return unicode.In(r, unicode.Han, unicode.Hangul, unicode.Hiragana, unicode.Katakana)
	})
}

// Split is a whole name as an address book keeps it. Only a name of two words
// is split; any other is kept whole as the given name.
func Split(name string) (given, family string) {
	parts := strings.Fields(name)
	switch {
	case len(parts) != 2:
		return strings.Join(parts, " "), ""
	case Unspaced(name):
		return parts[1], parts[0]
	default:
		return parts[0], parts[1]
	}
}
