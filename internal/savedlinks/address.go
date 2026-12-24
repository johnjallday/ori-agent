// Package savedlinks keeps the web links a person chose to save in Ori. It
// stores exactly what they confirmed and never reads, previews, expands or
// otherwise contacts an address. The two exceptions are outside this package, in
// savedlinkshttp, and each is one press on one address that passed CheckAddress.
// Fill in details reads a link, and in Saved fetches the one preview picture
// that page names. See what's there reads a page the person hands over as
// theirs, and the one feed that page names. What either finds is stored only
// once they confirm it.
package savedlinks

import (
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/idna"

	"github.com/johnjallday/ori-agent/internal/publicread"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// MaxAddress is in bytes. Shared map, shop and search links run to thousands.
const MaxAddress = 8000

var (
	plainHost    = regexp.MustCompile(`^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$`)
	numericLabel = regexp.MustCompile(`^(?:[0-9]+|0x[0-9a-f]*)$`)

	// Names publicread.IsCredentialKey leaves out, also as the last word of a
	// longer one: reset_token, user[password], PHPSESSID.
	secretName = regexp.MustCompile(`(?i)(?:token|password|sess(?:ion)?[_-]?id|(?:^|[_.\[-])(?:pass(?:wd|code|phrase)?|pwd|secret|otp|jwt|sid|auth[_-]?code))\]?$`)
	// A place in a long list, not a way in.
	pagingName = regexp.MustCompile(`(?i)(?:page|next|continuation|cursor)[_-]?token$`)
	// https://name:password@host inside another address.
	innerSignIn = regexp.MustCompile(`://[^/?#@\s]+:[^/?#@\s]*@`)
	botToken    = regexp.MustCompile(`(?:\b|\bbot)[0-9]{5,}:[A-Za-z0-9_-]{12,}\b`)
)

// CheckAddress decides whether Ori may keep an address, and later whether it
// may hand that address to the browser. It returns the host the browser will
// contact, in ASCII, so a lookalike name shows as what it is.
//
// publicread.ValidateURL judges the destination: scheme, port, sign-in and
// host. A browser reads some destinations differently from Go: it takes a
// backslash for a slash, maps full-width characters to ASCII, ignores a
// trailing dot, and reads a host ending in a number as an IPv4 address.
// Whatever the two could disagree on is refused here.
//
// The rest of the address means nothing to Ori, so it only has to be free of
// credentials. An odd but ordinary path or query is kept as it is.
func CheckAddress(raw string) (string, error) {
	if len(raw) > MaxAddress {
		return "", ErrInvalid
	}
	if !utf8.ValidString(raw) || strings.ContainsFunc(raw, func(r rune) bool {
		return unicode.IsControl(r) || unicode.IsSpace(r) || unicode.Is(unicode.Cf, r)
	}) {
		return "", ErrUnsafeAddress
	}
	scheme, rest, ok := strings.Cut(raw, "://")
	if !ok {
		return "", ErrUnsafeAddress
	}
	authority, tail := rest, ""
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		authority, tail = rest[:i], rest[i:]
	}
	path := tail
	if i := strings.IndexAny(tail, "?#"); i >= 0 {
		path = tail[:i]
	}
	origin := scheme + "://" + authority + "/"
	if _, err := publicread.ValidateURL(origin); err != nil {
		return "", ErrUnsafeAddress
	}
	u, err := url.Parse(origin)
	if err != nil || strings.ContainsAny(authority, `%\`) || strings.Contains(path, `\`) || carriesCredential(tail) {
		return "", ErrUnsafeAddress
	}

	host := strings.ToLower(u.Hostname())
	if strings.HasPrefix(authority, "[") {
		addr, err := netip.ParseAddr(host)
		// Go and browsers write an IPv4 address inside IPv6 differently.
		if err != nil || addr.Zone() != "" || addr.Is4In6() {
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

// carriesCredential looks at everything after the host. It recognizes sign-in
// details by their name or by their shape; it cannot recognize every secret.
func carriesCredential(tail string) bool {
	for _, text := range []string{tail, unescape(tail)} {
		if sensitive.ContainsSecretLikeText(text) || botToken.MatchString(text) || innerSignIn.MatchString(text) {
			return true
		}
	}
	return namesCredential(tail, 3)
}

// namesCredential reports whether a name=value pair in the path, query or
// fragment is a credential, also inside an address passed along as a value.
func namesCredential(text string, depth int) bool {
	for _, pair := range strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune("/?#&;", r) }) {
		name, value, ok := strings.Cut(pair, "=")
		if !ok || value == "" {
			continue
		}
		name = strings.TrimLeft(unescape(name), "/!")
		if publicread.IsCredentialKey(name) || secretName.MatchString(name) && !pagingName.MatchString(name) {
			return true
		}
		if value = unescape(value); depth > 0 && strings.Contains(value, "://") && namesCredential(value, depth-1) {
			return true
		}
	}
	return false
}

func unescape(text string) string {
	if plain, err := url.PathUnescape(text); err == nil {
		return plain
	}
	return text
}
