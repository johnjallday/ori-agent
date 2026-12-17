// Package filewords splits a file name into the words that say what the file
// is, the way Ori compares names when it remembers where similar files went.
// The Filing station's examples and Suggest folders' examples and rule offers
// share it, so both read "hotel-receipt-may.pdf" as the same kind of file as
// "hotel-receipt.pdf".
package filewords

import (
	"path"
	"strings"
	"unicode"
)

// maxWords is the most words a usable name has; a longer stem is noise.
const maxWords = 12

// Words returns the lowercased words of a file name's stem, split on anything
// that is not a letter or a digit. A name without an extension, with no word
// or more than 12, or with no word of at least three characters containing a
// letter gives nil: an extension alone never says what a file is.
func Words(name string) []string {
	ext := path.Ext(name)
	if ext == "" {
		return nil
	}
	stem := strings.ToLower(strings.TrimSuffix(name, ext))
	words := strings.FieldsFunc(stem, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	if len(words) == 0 || len(words) > maxWords || !Meaningful(words) {
		return nil
	}
	return words
}

// Meaningful says words hold at least one word of three or more characters
// (counted in bytes, as the Filing station always has) with a letter in it.
func Meaningful(words []string) bool {
	for _, w := range words {
		if len(w) >= 3 && strings.IndexFunc(w, unicode.IsLetter) >= 0 {
			return true
		}
	}
	return false
}

// Leading returns the words before the first word with a digit in it: what
// stays the same across dated or numbered copies ("screenshot" for
// "Screenshot 2026-12-01 at 10.31.22"). It is nil when those words are not
// Meaningful.
func Leading(words []string) []string {
	end := len(words)
	for i, w := range words {
		if strings.IndexFunc(w, unicode.IsDigit) >= 0 {
			end = i
			break
		}
	}
	if !Meaningful(words[:end]) {
		return nil
	}
	return words[:end]
}

// Shared returns the leading words two names start with, or nil when they
// share no Meaningful start.
func Shared(a, b []string) []string {
	a, b = Leading(a), Leading(b)
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	if !Meaningful(a[:n]) {
		return nil
	}
	return a[:n]
}
