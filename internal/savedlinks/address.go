// Package savedlinks keeps the web links a person chose to save in Ori. It
// stores exactly what they confirmed and never reads, previews, expands or
// otherwise contacts an address.
package savedlinks

import (
	"net/netip"
	"net/url"
	"regexp"
	"strings"

	"golang.org/x/net/idna"

	"github.com/johnjallday/ori-agent/internal/publicread"
)

var (
	plainHost      = regexp.MustCompile(`^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$`)
	numericLabel   = regexp.MustCompile(`^(?:[0-9]+|0x[0-9a-f]*)$`)
	extraSecretKey = regexp.MustCompile(`(?i)^(?:(?:id|refresh|auth|session|csrf)[_-]?token|passwd|pwd)$`)
)

// CheckAddress decides whether Ori may keep an address, and later whether it
// may hand that address to the browser. It returns the host the browser will
// contact, in ASCII, so a lookalike name shows as what it is.
//
// publicread.ValidateURL refuses unsafe and credential-bearing addresses by
// Go's reading of them. A browser reads some addresses differently: it takes a
// backslash for a slash, maps full-width characters to ASCII, ignores a
// trailing dot, and reads a host ending in a number as an IPv4 address.
// Whatever the two could disagree on is refused here.
func CheckAddress(raw string) (string, error) {
	if _, err := publicread.ValidateURL(raw); err != nil {
		return "", ErrUnsafeAddress
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", ErrUnsafeAddress
	}
	beforeQuery, _, _ := strings.Cut(raw, "#")
	beforeQuery, _, _ = strings.Cut(beforeQuery, "?")
	_, rest, _ := strings.Cut(beforeQuery, "://")
	authority, _, _ := strings.Cut(rest, "/")
	if strings.Contains(beforeQuery, `\`) || strings.Contains(authority, "%") || hasCredentialParameter(u) {
		return "", ErrUnsafeAddress
	}

	host := strings.ToLower(u.Hostname())
	if strings.HasPrefix(authority, "[") {
		addr, err := netip.ParseAddr(host)
		if err != nil || addr.Zone() != "" {
			return "", ErrUnsafeAddress
		}
		return "[" + addr.String() + "]", nil
	}
	ascii, err := idna.Lookup.ToASCII(host)
	if err != nil {
		// Lookup refuses underscores, which browsers accept in a plain name.
		if !plainHost.MatchString(host) || strings.Contains(host, "xn--") {
			return "", ErrUnsafeAddress
		}
		ascii = host
	}
	bare := strings.TrimSuffix(ascii, ".")
	if !plainHost.MatchString(bare) {
		return "", ErrUnsafeAddress
	}
	if numericLabel.MatchString(bare[strings.LastIndexByte(bare, '.')+1:]) {
		if _, err := netip.ParseAddr(bare); err != nil {
			return "", ErrUnsafeAddress
		}
	}
	// The mapped name can be private even though the typed one did not look it.
	if _, err := publicread.ValidateURL("https://" + bare + "/"); err != nil {
		return "", ErrUnsafeAddress
	}
	return ascii, nil
}

// hasCredentialParameter covers what ValidateURL leaves out: sign-in flows also
// return tokens in the fragment, and under a few more names.
func hasCredentialParameter(u *url.URL) bool {
	for _, part := range []string{u.RawQuery, u.EscapedFragment()} {
		for _, pair := range strings.FieldsFunc(part, func(r rune) bool { return r == '&' || r == '?' || r == ';' }) {
			key, _, ok := strings.Cut(pair, "=")
			if !ok {
				continue
			}
			if decoded, err := url.QueryUnescape(key); err == nil {
				key = decoded
			}
			key = strings.TrimLeft(key, "/!")
			if publicread.IsCredentialKey(key) || extraSecretKey.MatchString(key) {
				return true
			}
		}
	}
	return false
}
