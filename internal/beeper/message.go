package beeper

import (
	"strings"
	"unicode"
)

// MaxText is how long a message Ori sends may be, in characters. Beeper's
// reference names no limit for a send, and the apps behind it differ.
const MaxText = 2000

// CleanText is a message as it is sent: without the control characters that no
// box shows, and without the white space around it.
func CleanText(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, text))
}
