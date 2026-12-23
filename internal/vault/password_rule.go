package vault

import (
	"strings"
	"unicode"

	"github.com/rivo/uniseg"
)

// minPasswordLength is how many characters a password needs where it is chosen:
// for a new vault, for a vault made from an import and for an export file. A
// password that already exists is never measured, or a vault made before the
// rule could not be opened any more. The pages say the rule beside each field
// and leave the counting to this file.
const minPasswordLength = 12

// ruleError is a refusal whose words a page shows as they are.
type ruleError string

func (e ruleError) Error() string { return string(e) }

const (
	ErrVaultPasswordTooShort  ruleError = "Choose a longer password. A new vault needs at least 12 characters."
	ErrExportPasswordTooShort ruleError = "Choose a longer password for the file. An export needs at least 12 characters."
)

// passwordTooShort counts characters as a person does: a letter with its accent
// is one however it was typed, so is an emoji made of several, and characters
// that show nothing by themselves are none. Space around the password does not count, because an export file's
// password is trimmed.
func passwordTooShort(password string) bool {
	return passwordLength(password) < minPasswordLength
}

func passwordLength(password string) int {
	unseen := func(r rune) bool { return unicode.In(r, unicode.M, unicode.Cf) }
	password = strings.TrimFunc(password, func(r rune) bool { return unicode.IsSpace(r) || unseen(r) })
	length := 0
	for seen := uniseg.NewGraphemes(password); seen.Next(); {
		if strings.TrimLeftFunc(seen.Str(), unseen) != "" {
			length++
		}
	}
	return length
}
