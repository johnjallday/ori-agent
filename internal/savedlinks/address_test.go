package savedlinks

import (
	"errors"
	"strings"
	"testing"
)

func TestCheckAddressKeepsOrdinaryLinksAndNamesTheirHost(t *testing.T) {
	for raw, host := range map[string]string{
		"https://www.instagram.com/reel/C8abcDEFghi/?igsh=MzRlODBiNWFlZA==": "www.instagram.com",
		"https://Example.com/a?b=1&c=two%20words#section-3":                 "example.com",
		"http://example.com":        "example.com",
		"https://example.com:443/x": "example.com",
		"https://example.com./x":    "example.com.",
		"https://en.wikipedia.org/wiki/Caf%C3%A9#:~:text=coffee;tea":                    "en.wikipedia.org",
		"https://www.google.com/maps/place/Caf%C3%A9/@35.66,139.7,17z/data=!4m2!3m1!1s": "www.google.com",
		"https://my_site.example.com/":                                                  "my_site.example.com",
		"https://bücher.example/":                                                       "xn--bcher-kva.example",
		"https://аpple.com/":                                                            "xn--pple-43d.com", // Cyrillic а
		"https://example.com/search?q=a\\b":                                             "example.com",
		"https://93.184.216.34/x":                                                       "93.184.216.34",
		"https://[2606:4700:4700::1111]/":                                               "[2606:4700:4700::1111]",
	} {
		got, err := CheckAddress(raw)
		if err != nil || got != host {
			t.Errorf("CheckAddress(%q) = %q, %v; want %q", raw, got, err, host)
		}
	}
}

func TestCheckAddressRefusesUnsafeAndCredentialBearingAddresses(t *testing.T) {
	for _, raw := range []string{
		"", " https://example.com", "example.com/x", "//example.com", "https://", "https:///example.com",
		"javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://example.com/x", "https:example.com",
		"https://user:pass@example.com/", "https://user@example.com/",
		"https://example.com/?access_token=abc", "https://example.com/?a=1&password=x", "https://example.com/?id_token=abc",
		"https://example.com/#access_token=abc", "https://example.com/#a=1&key=abc", "https://example.com/#/cb?refresh_token=x",
		"https://example.com/#%6Bey=abc",
		"http://localhost/x", "http://localhost./x", "http://printer.local/", "http://intranet/", "http://127.0.0.1/",
		"http://127.0.0.1./", "http://2130706433/", "http://0x7f.1/", "http://10.0.0.8/", "http://[::1]/", "http://[fe80::1%25en0]/",
		"http://example.0x7f/", "http://1.2.3.4.5/", "https://example.com:8443/",
		// What a browser reads differently from Go.
		"http://127.0.0.1/", "http://127。0。0。1/", "http://ｌocalhost/",
		`https://example.com\@evil.example/`, `https://evil.example\.example.com/`, `https://example.com/a\b`,
		"https://exam%70le.com/", "https://exa<mple.com/", "https://example.com/\n", "https://example.com/\u202e",
		"https://example.com/" + strings.Repeat("a", 2000),
	} {
		if host, err := CheckAddress(raw); !errors.Is(err, ErrUnsafeAddress) || host != "" {
			t.Errorf("CheckAddress(%q) = %q, %v; want refusal", raw, host, err)
		}
	}
}
