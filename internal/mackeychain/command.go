// Package mackeychain writes values into the macOS Keychain through
// security(1) without putting them on a command line, where every program on
// the Mac can read them in the process list.
package mackeychain

import (
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// maxLine is the longest line `security -i` reads, newline included, less one
// byte for its terminator. It cuts a longer line there and runs the rest as
// another command, which fails and prints part of the value.
const maxLine = 4095

var (
	// ErrValueTooLong means the value cannot reach security(1) in one line.
	// Nothing was written.
	ErrValueTooLong = errors.New("value is too long to store in the macOS Keychain safely")

	errUnsafeName = errors.New("keychain service or account name cannot be quoted safely")
)

// AddCommand returns the line that makes `security -i` add or replace one
// generic password in the default keychain. Write it to that command's
// standard input. The value travels in hexadecimal, so nothing in it can end
// the line or be read as an option.
func AddCommand(service, account, value string) (string, error) {
	return addCommand(service, account, value, "")
}

func addCommand(service, account, value, keychain string) (string, error) {
	names := []string{service, account}
	if keychain != "" {
		names = append(names, keychain)
	}
	for _, name := range names {
		if name == "" || strings.ContainsAny(name, "\"\\\r\n\x00") {
			return "", errUnsafeName
		}
	}
	line := fmt.Sprintf(`add-generic-password -U -s "%s" -a "%s" -X %s`, service, account, hex.EncodeToString([]byte(value)))
	if keychain != "" {
		line += ` "` + keychain + `"`
	}
	line += "\n"
	if len(line) > maxLine {
		return "", ErrValueTooLong
	}
	return line, nil
}

// SafeOutput is what security(1) printed, for an error message. It is empty
// when the output repeats the value, or any run of 16 characters of its
// hexadecimal form.
func SafeOutput(output, value string) string {
	output = strings.TrimSpace(output)
	if value == "" {
		return output
	}
	if strings.Contains(output, value) {
		return ""
	}
	const run = 16
	encoded, printed := hex.EncodeToString([]byte(value)), strings.ToLower(output)
	for start := 0; start == 0 || start+run <= len(encoded); start++ {
		if strings.Contains(printed, encoded[start:min(start+run, len(encoded))]) {
			return ""
		}
	}
	return output
}
