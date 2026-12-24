package linkcontext

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func htmlPage(head string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "<html><head>"+head+`</head><body><meta property="og:image" content="/body.png"></body></html>`)
	}
}

func TestFetchWithPicture_TakesTheAddressTheHeadNames(t *testing.T) {
	for name, tc := range map[string]struct{ head, want string }{
		"open graph wins":     {`<meta name="twitter:image" content="https://a.example.org/card.png"><meta property="og:image" content="https://a.example.org/og.png">`, "https://a.example.org/og.png"},
		"only a card":         {`<meta name="twitter:image:src" content="https://a.example.org/card.png">`, "https://a.example.org/card.png"},
		"the first of two":    {`<meta property="og:image" content=" "><meta property="og:image" content="/1.png"><meta property="og:image" content="/2.png">`, "https://www.example.org/1.png"},
		"relative":            {`<meta property="og:image" content="../p.png?a=1&amp;b=2">`, "https://www.example.org/p.png?a=1&b=2"},
		"without a scheme":    {`<meta property="og:image" content="//cdn.example.org/p.png">`, "https://cdn.example.org/p.png"},
		"escaped twice":       {`<meta property="og:image" content="/p?f=webp&amp;amp;region=us">`, "https://www.example.org/p?f=webp&region=us"},
		"an icon or a video":  {`<link rel="icon" href="/i.png"><meta property="og:video" content="/v.mp4"><meta property="og:image:width" content="4">`, ""},
		"only in the body":    {`<title>T</title>`, ""},
		"past Fetch's limit":  {"<script>" + strings.Repeat("x", pageMaxBytes) + `</script><title>Far</title><meta property="og:image" content="/far.png">`, "https://www.example.org/far.png"},
		"past its own limit":  {"<script>" + strings.Repeat("x", pictureHeadMaxBytes) + `</script><meta property="og:image" content="/far.png">`, ""},
		"not a web address":   {`<meta property="og:image" content="data:image/png;base64,AAAA">`, "data:image/png;base64,AAAA"},
		"not even an address": {`<meta property="og:image" content="https://%zz/">`, "https://%zz/"},
	} {
		transport := &rewriteTransport{routes: map[string]http.HandlerFunc{
			"example.org": func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, "https://www.example.org/a/story", http.StatusFound)
			},
			"www.example.org": htmlPage(tc.head),
		}}
		page, got, err := NewHTTPPages(&http.Client{Transport: transport}).FetchWithPicture(t.Context(), mustURL(t, "https://example.org/"))
		if err != nil || got != tc.want {
			t.Errorf("%s = %q %v", name, got, err)
		}
		if data, _ := json.Marshal(page); tc.want != "" && strings.Contains(string(data), tc.want) {
			t.Errorf("%s: the page carries the picture's address: %s", name, data)
		}
	}
}

func TestAddLinkIsToldNothingOfAPicture(t *testing.T) {
	transport := &rewriteTransport{routes: map[string]http.HandlerFunc{
		"www.example.org": htmlPage(`<title>Story</title><meta property="og:image" content="https://cdn.example.org/SECRET.png">`),
	}}
	observation, err := testObserver(nil, NewHTTPPages(&http.Client{Transport: transport})).Observe(t.Context(), "https://www.example.org/")
	if err != nil || observation.Title != "Story" {
		t.Fatalf("%+v %v", observation, err)
	}
	if data, _ := json.Marshal(observation); strings.Contains(string(data), "SECRET") {
		t.Fatalf("the observation carries it: %s", data)
	}
	if len(transport.seenHeaders) != 1 {
		t.Fatalf("asked %v", transport.seenHeaders)
	}
}

func TestFetchPicture(t *testing.T) {
	send := func(size int, declared string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			if declared != "" {
				w.Header().Set("Content-Length", declared)
			}
			_, _ = w.Write(make([]byte, size))
		}
	}
	to := func(address string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", address)
			w.WriteHeader(http.StatusFound)
		}
	}
	transport := &rewriteTransport{routes: map[string]http.HandlerFunc{
		"ok.example.org":      send(100, ""),
		"moved.example.org":   to("https://ok.example.org/p"),
		"full.example.org":    send(PictureMaxBytes, ""),
		"over.example.org":    send(PictureMaxBytes+1, ""),
		"liar.example.org":    send(PictureMaxBytes+1, "10"),
		"honest.example.org":  send(1, strconv.Itoa(PictureMaxBytes+1)),
		"gone.example.org":    http.NotFound,
		"private.example.org": to("http://192.168.1.1/p"),
		"signed.example.org":  to("https://ok.example.org/p?token=abc"),
		"loop.example.org":    to("https://loop.example.org/again"),
	}}
	pages := NewHTTPPages(&http.Client{Transport: transport})
	for address, want := range map[string]PageStop{
		"https://ok.example.org/p":                            "",
		"http://moved.example.org/p":                          "",
		"https://full.example.org/p":                          "",
		"https://over.example.org/p":                          PageTooLarge,
		"https://liar.example.org/p":                          PageTooLarge,
		"https://honest.example.org/p":                        PageTooLarge,
		"https://gone.example.org/p":                          PageRefused,
		"https://nowhere.example.org/p":                       PageUnreachable,
		"https://private.example.org/p":                       PageBlocked,
		"https://signed.example.org/p":                        PageBlocked,
		"https://loop.example.org/p":                          PageUnreachable,
		"http://127.0.0.1/p":                                  PageBlocked,
		"https://ok.example.org/p?key=a&b=1":                  PageBlocked,
		"https://ok.example.org/p?signature=":                 PageBlocked,
		"data:image/png;base64,AAAA":                          PageBlocked,
		"https://%zz/":                                        PageBlocked,
		"https://ok.example.org/" + strings.Repeat("a", 2000): PageBlocked,
	} {
		transport.seenHeaders = nil
		got := pages.FetchPicture(t.Context(), address)
		if got.Stop != want || (want == "") != (got.Data != nil && got.URL != nil) {
			t.Errorf("%.60s: %q, %d bytes", address, got.Stop, len(got.Data))
		}
		for host, header := range transport.seenHeaders {
			if strings.HasPrefix(host, "192.") || strings.HasPrefix(host, "127.") {
				t.Errorf("%s was asked", host)
			}
			if header.Get("Cookie")+header.Get("Referer")+header.Get("Authorization") != "" || header.Get("Accept") != pictureAccept {
				t.Errorf("%s was sent %v", host, header)
			}
		}
	}
	// The production transport does not dial what is not public.
	if got := NewHTTPPages(nil).FetchPicture(t.Context(), "https://localhost/p"); got.Stop != PageBlocked {
		t.Errorf("localhost: %q", got.Stop)
	}
}
