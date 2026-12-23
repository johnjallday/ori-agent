package maccontacts

import (
	"regexp"
	"strings"
	"unicode"
)

var e164 = regexp.MustCompile(`^\+[1-9][0-9]{6,14}$`)

func international(number string) bool { return e164.MatchString(number) }

// International is number as "+", country code and digits, or false when it is
// not a whole number with a country code.
func International(number string) (string, bool) {
	number = strings.TrimSpace(number)
	if !strings.HasPrefix(number, "+") || strings.ContainsFunc(number, unicode.IsLetter) {
		return "", false
	}
	number = "+" + digitsOf(number)
	return number, international(number)
}

// extension is what follows a number to reach one phone behind it. A word in
// front of a number is none.
var extension = regexp.MustCompile(`(?i)(\p{Nd}[\s.)]*)(ext|x|#|;|,|p|w).*$`)

// digitsOf are a number's digits, in the numerals of any script.
func digitsOf(number string) string {
	var out strings.Builder
	for _, r := range number {
		if !unicode.IsDigit(r) {
			continue
		}
		zero := r
		for unicode.IsDigit(zero-1) && r-zero < 9 {
			zero--
		}
		if r <= '9' {
			zero = '0'
		}
		out.WriteRune('0' + (r - zero))
	}
	return out.String()
}

const (
	// shortest is how many digits a number without its country and area code has
	// at least, for its end to mean anything.
	shortest = 5
	// telling is how many equal digits at the end leave open whether two
	// numbers are one: some countries put a digit in the middle for a mobile
	// called from abroad.
	telling = 8
	// longest is how many digits a number with its country code has at most.
	longest = 15
)

// mayBeSame is false only when own, as somebody wrote it, is certainly not
// number, which has its country code. Where that cannot be told it is true.
func mayBeSame(number, own string) bool {
	full := digitsOf(number)
	if whole := digitsOf(own); len(whole) > longest && len(full) >= telling && strings.Contains(whole, full[len(full)-telling:]) {
		return true // two numbers in one field, and this can be one of them
	}
	written := digitsOf(extension.ReplaceAllString(own, "$1"))
	// "00" before a country code and "0" before an area code.
	bare := strings.TrimLeft(written, "0")
	if full == "" || bare == "" {
		return false
	}
	switch {
	case strings.HasSuffix(full, bare), strings.HasSuffix(full, written):
		return len(written) >= shortest
	case strings.HasSuffix(bare, full):
		return true
	}
	abroad := strings.HasPrefix(strings.TrimSpace(own), "+") || strings.HasPrefix(written, "00")
	switch {
	case abroad && len(bare) == len(full):
		return false // two whole numbers of one length that differ
	case len(full) == 11 && full[0] == '1' && (len(bare) == 10 || (len(bare) == 11 && bare[0] == '1')):
		return false // in North America a number has ten digits, always
	}
	return sharedEnd(full, bare) >= telling
}

func sharedEnd(a, b string) int {
	n := 0
	for n < len(a) && n < len(b) && a[len(a)-1-n] == b[len(b)-1-n] {
		n++
	}
	return n
}
