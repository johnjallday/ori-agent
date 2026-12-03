package outsidefetch

import (
	"context"
	"errors"
	"strings"
)

// Keys (plugin dashboards PRD, Slice C). A plugin may declare up to MaxKeys
// keys, each bound to one of its declared hosts and sent in one request
// header. The user enters the key on an Ori screen; Ori keeps it in the vault
// and attaches it here, so the page never holds it, never sees the headers
// Ori sent, and cannot send it to any other host.
const (
	MaxKeys           = 4
	MaxKeyIDBytes     = 32
	MaxKeyLabelRunes  = 60
	MaxKeyHeaderBytes = 64
	MaxKeyPrefixBytes = 32
	MaxKeyTextBytes   = 4096
)

// The fixed codes for keys. key_not_declared is the answer to a page that
// names a key its manifest did not declare.
const (
	CodeKeyMissing     = "key_missing"
	CodeVaultLocked    = "vault_locked"
	CodeKeyNotDeclared = "key_not_declared"
)

// Key is one key a plugin declared, taken from Ori's registration of the
// installed release, never from the page.
type Key struct {
	ID     string
	Host   string
	Header string
	Prefix string
}

// Secret is the key the user gave Ori for one declared key.
type Secret struct {
	Value string
	// Version changes whenever the stored key is replaced, so an answer
	// fetched with an older key is never reused.
	Version string
}

// KeySource reads the keys users gave Ori. It answers ErrKeyMissing when no
// key is stored for this plugin, key and host, and ErrVaultLocked when one is
// stored in a vault that is locked.
type KeySource interface {
	Lookup(ctx context.Context, pluginID string, key Key) (Secret, error)
}

var (
	ErrKeyMissing  = errors.New("outsidefetch: key is not set")
	ErrVaultLocked = errors.New("outsidefetch: the vault holding the key is locked")
)

// ValidKeyID reports whether id is a key id a manifest may declare and a page
// may name: a lowercase letter, then lowercase letters, digits, "-" or "_",
// at most 32 bytes.
func ValidKeyID(id string) bool {
	if id == "" || len(id) > MaxKeyIDBytes || id[0] < 'a' || id[0] > 'z' {
		return false
	}
	for index := 0; index < len(id); index++ {
		ch := id[index]
		if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '-' && ch != '_' {
			return false
		}
	}
	return true
}

// refusedKeyHeaders change where or how a request goes, or are headers Ori
// sets itself. A key is never sent in one of them.
var refusedKeyHeaders = map[string]struct{}{
	"host": {}, "cookie": {}, "connection": {}, "keep-alive": {}, "transfer-encoding": {},
	"te": {}, "trailer": {}, "upgrade": {}, "content-length": {}, "expect": {},
	"forwarded": {}, "via": {}, "max-forwards": {}, "range": {}, "accept-encoding": {},
	"user-agent": {}, "accept": {}, "referer": {}, "origin": {},
}

var refusedKeyHeaderPrefixes = []string{"proxy-", "x-forwarded-", "if-", "sec-"}

// ValidKeyHeader reports whether name is a header a key may be sent in: an
// HTTP token of at most 64 bytes that does not change where or how the
// request goes.
func ValidKeyHeader(name string) bool {
	if name == "" || len(name) > MaxKeyHeaderBytes {
		return false
	}
	for index := 0; index < len(name); index++ {
		if !isTokenChar(name[index]) {
			return false
		}
	}
	lower := strings.ToLower(name)
	if _, refused := refusedKeyHeaders[lower]; refused {
		return false
	}
	for _, prefix := range refusedKeyHeaderPrefixes {
		if strings.HasPrefix(lower, prefix) {
			return false
		}
	}
	return true
}

// isTokenChar is RFC 9110's tchar.
func isTokenChar(ch byte) bool {
	switch {
	case ch >= 'a' && ch <= 'z', ch >= 'A' && ch <= 'Z', ch >= '0' && ch <= '9':
		return true
	}
	return strings.IndexByte("!#$%&'*+-.^_`|~", ch) >= 0
}

// ValidKeyPrefix reports whether prefix may come before the key in its
// header: at most 32 printable ASCII characters (spaces allowed), or none.
func ValidKeyPrefix(prefix string) bool {
	return len(prefix) <= MaxKeyPrefixBytes && printableASCII(prefix)
}

// NormalizeKeyText trims the whitespace around a pasted key and reports
// whether what is left may be stored: 1-4096 printable ASCII characters with
// no line break or other control character.
func NormalizeKeyText(raw string) (string, bool) {
	text := strings.TrimSpace(raw)
	if text == "" || len(text) > MaxKeyTextBytes || !printableASCII(text) {
		return "", false
	}
	return text, true
}

func printableASCII(text string) bool {
	for index := 0; index < len(text); index++ {
		if text[index] < 0x20 || text[index] > 0x7e {
			return false
		}
	}
	return true
}
