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
		"https://example.com?a=1":   "example.com",
		"https://example.com:443/x": "example.com",
		"https://example.com./x":    "example.com.",
		"https://en.wikipedia.org/wiki/Caf%C3%A9#:~:text=coffee;tea":                    "en.wikipedia.org",
		"https://en.wikipedia.org/wiki/100%25":                                          "en.wikipedia.org",
		"https://en.wikipedia.org/wiki/Secret:_A_Novel":                                 "en.wikipedia.org",
		"https://fa.wikipedia.org/wiki/%D9%85%DB%8C%E2%80%8C%D8%AE":                     "fa.wikipedia.org",
		"https://example.com/a#:~:text=50%25%20off":                                     "example.com",
		"https://example.com/?a=1;b=2":                                                  "example.com",
		"https://example.com/sale?off=100%&text=one%0Atwo":                              "example.com",
		"https://example.com/list?page_token=abc&nextToken=def":                         "example.com",
		"https://example.com/share?u=https%3A%2F%2Fnews.example.com%2Fa%3Fid%3D7":       "example.com",
		"https://example.com/@someone:here/post":                                        "example.com",
		"https://example.com/" + strings.Repeat("a", MaxAddress-20):                     "example.com",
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
		"javascript:alert(1)", "javascript://example.com/%0Aalert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://example.com/x", "https:example.com",
		"https://user:pass@example.com/", "https://user@example.com/",
		"https://example.com/?access_token=abc", "https://example.com/?a=1&password=x", "https://example.com/?id_token=abc",
		"https://example.com/#access_token=abc", "https://example.com/#a=1&key=abc", "https://example.com/#/cb?refresh_token=x",
		"https://example.com/#%6Bey=abc", "https://example.com?token=abc",
		"https://example.com/?session_id=abcd1234", "https://example.com/?oauth_token=abc", "https://example.com/?reset_token=abc",
		"https://example.com/?auth_code=abc", "https://example.com/?user_password=abc", "https://example.com/?user[password]=abc",
		"https://example.com/?pass=abc", "https://example.com/?sid=abc", "https://example.com/?PHPSESSID=abc",
		"https://example.com/?accessToken=abc", "https://example.com/x;jsessionid=ABC", "https://example.com/?a=1;token=abc",
		"https://example.com/?next=https%3A%2F%2Fu%3Apw%40x.com", "https://example.com/?next=https%3A%2F%2Fx.com%2F%3Ftoken%3Dabc",
		"https://example.com/sk-abcdefghijkl", "https://example.com/bot123456:AAbbCCddEEffGG/x",
		"http://localhost/x", "http://localhost./x", "http://printer.local/", "http://intranet/", "http://127.0.0.1/",
		"http://127.0.0.1./", "http://2130706433/", "http://0x7f.1/", "http://10.0.0.8/", "http://[::1]/", "http://[fe80::1%25en0]/",
		"http://example.0x7f/", "http://1.2.3.4.5/", "https://example.com:8443/",
		// What a browser reads differently from Go.
		"http://127.0.0.1/", "http://127。0。0。1/", "http://ｌocalhost/", "https://[::ffff:8.8.8.8]/",
		`https://example.com\@evil.example/`, `https://evil.example\.example.com/`, `https://example.com/a\b`,
		"https://exam%70le.com/", "https://exa<mple.com/", "https://example.com/\n", "https://example.com/\u202e",
	} {
		if host, err := CheckAddress(raw); !errors.Is(err, ErrUnsafeAddress) || host != "" {
			t.Errorf("CheckAddress(%q) = %q, %v; want refusal", raw, host, err)
		}
	}
	// Too long is said as that, never as unsafe.
	if _, err := CheckAddress("https://example.com/" + strings.Repeat("a", MaxAddress)); !errors.Is(err, ErrInvalid) {
		t.Errorf("an address over the limit = %v, want ErrInvalid", err)
	}
}
