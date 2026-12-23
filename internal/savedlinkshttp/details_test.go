package savedlinkshttp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/urlsafety"
)

const (
	shortMaps = "https://maps.app.goo.gl/AbCdEf123"
	longMaps  = "https://www.google.com/maps/place/Caf%C3%A9+K%2FB/@35.6,139.7,17z/data=!4m2!3m1!1s0x60188b:0x4c1?entry=ttu&g_ep=Eg%3D%3D"
	appMaps   = "https://www.google.com/maps?q=Corner+Beach,+Panorama+Dr,+%231&ftid=0x54867a52f03be541:0x18dc599cdbf52a07&lucs=,94224825"
	details1  = "/api/saved-links/details"
)

// site answers for the whole web behind the real reader, and records what was
// asked of it.
type site struct {
	pages  map[string]http.HandlerFunc
	fail   error
	failAt map[string]error // fails one address, after the redirects before it
	asked  []string
}

func (s *site) RoundTrip(r *http.Request) (*http.Response, error) {
	address, _, _ := strings.Cut(r.URL.String(), "#") // which never leaves the computer
	s.asked = append(s.asked, address)
	if s.fail != nil {
		return nil, s.fail
	}
	if err := s.failAt[address]; err != nil {
		return nil, err
	}
	w := httptest.NewRecorder()
	if page := s.pages[address]; page != nil {
		page(w, r)
	} else {
		http.NotFound(w, r)
	}
	response := w.Result()
	response.Request = r
	return response, nil
}

func to(address string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", address)
		w.WriteHeader(http.StatusFound)
	}
}

func html(head string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "<html><head>"+head+"</head><body>BODY</body></html>")
	}
}

func (f *fixture) dump() string {
	f.t.Helper()
	return f.send("GET", "/api/saved-links", "", nil).Body.String()
}

// read asks once and checks that nothing saved changed and nothing was logged.
func (f *fixture) read(path, body string, status int) (got map[string]string) {
	f.t.Helper()
	before := f.dump()
	f.site.asked = nil
	var logged bytes.Buffer
	usual := log.Writer()
	log.SetOutput(&logged)
	w := f.send("POST", path, body, nil)
	log.SetOutput(usual)
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
		f.t.Fatalf("%s = %d %s; want %d", path, w.Code, w.Body, status)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		f.t.Fatal(err)
	}
	if f.dump() != before {
		f.t.Errorf("%s changed what is saved", path)
	}
	if logged.Len() > 0 {
		f.t.Errorf("%s logged %s", path, &logged)
	}
	return got
}

func TestFillInDetailsReadsOnceAndSaysOnlyTitleAndSite(t *testing.T) {
	f := newFixture(t)
	const start, end = "http://news.example.org/a?id=7", "https://www.example.org/story"
	f.site.pages = map[string]http.HandlerFunc{
		start: to(end),
		end:   html(`<title> Tom &amp; <b>Ana</b>` + "\u202e" + `</title><meta name="description" content="SECRET"><meta property="og:image" content="https://x.example/p.png">`),
	}
	item := f.call("POST", "/api/saved-links", `{"url":"`+start+`#part"}`, 201).Item
	if len(f.site.asked) != 0 {
		t.Fatalf("saving asked for %v", f.site.asked)
	}
	for _, request := range [][2]string{{"/api/saved-links/" + item.ID + "/details", ""}, {details1, `{"url":"` + start + `#part"}`}} {
		got := f.read(request[0], request[1], 200)
		if len(got) != 2 || got["title"] != "Tom & <b>Ana</b>" || got["host"] != "www.example.org" {
			t.Errorf("%s = %v", request[0], got)
		}
		if len(f.site.asked) != 2 || f.site.asked[0] != start || f.site.asked[1] != end {
			t.Errorf("%s asked for %v", request[0], f.site.asked)
		}
	}
	if w := f.send("GET", "/api/saved-links/"+item.ID+"/details", "", nil); w.Code != 405 && w.Code != 404 {
		t.Errorf("GET = %d", w.Code)
	}
}

func TestAShortMapsLinkGivesItsLongFormAsItArrived(t *testing.T) {
	f := newFixture(t)
	for _, long := range []string{longMaps, appMaps} {
		f.site.pages = map[string]http.HandlerFunc{shortMaps: to(long), long: html("<title>Google Maps</title>")}
		got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200)
		if got["address"] != long || got["host"] != "www.google.com" || got["title"] != "" || got["problem"] != "no_title" || len(f.site.asked) != 2 {
			t.Errorf("%s = %v after %v", long, got, f.site.asked)
		}
	}
	// A refused page still had an address, and only Maps gets it passed on.
	f.site.pages = map[string]http.HandlerFunc{shortMaps: to(longMaps)}
	if got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200); got["address"] != longMaps || got["problem"] != "refused" {
		t.Errorf("a refused Maps page = %v", got)
	}
	for _, other := range []string{"https://evil.example/maps/place/X/", "https://www.google.com.evil.example/maps/place/X/", "https://www.google.com/search?q=maps"} {
		f.site.pages = map[string]http.HandlerFunc{shortMaps: to(other), other: html("<title>X marks it</title>")}
		if got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200); got["address"] != "" || got["title"] != "X marks it" {
			t.Errorf("%s = %v", other, got)
		}
	}
	// An address that Ori would not keep is not offered.
	const session = "https://www.google.com/maps/place/X/?PHPSESSID=abc"
	f.site.pages = map[string]http.HandlerFunc{shortMaps: to(session), session: html("<title>Google Maps</title>")}
	if got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200); got["address"] != "" {
		t.Errorf("an address with a session = %v", got)
	}
}

type slow struct{}

func (slow) Error() string   { return "PRIVATE https://example.org/" }
func (slow) Timeout() bool   { return true }
func (slow) Temporary() bool { return true }

func TestAReadThatGivesNothingSaysWhy(t *testing.T) {
	f := newFixture(t)
	const page = "https://www.example.org/reel/1"
	answer := func(status int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }
	}
	for name, tc := range map[string]struct {
		page    http.HandlerFunc
		fail    error
		problem string
	}{
		"moved to a sign-in":  {to("https://www.example.org/accounts/login/?next=%2Freel"), nil, "sign_in"},
		"moved to an account": {to("https://accounts.example.org/start"), nil, "sign_in"},
		"consent":             {to("https://consent.google.com/m?continue=x"), nil, "sign_in"},
		"sign-in title":       {html("<title>Login • Example</title>"), nil, "sign_in"},
		"refused":             {answer(403), nil, "refused"},
		"gone":                {answer(404), nil, "refused"},
		"timeout":             {nil, slow{}, "timeout"},
		"deadline":            {nil, context.DeadlineExceeded, "timeout"},
		"offline":             {nil, io.ErrUnexpectedEOF, "unreachable"},
		"no title":            {html(`<meta name="description" content="SECRET">`), nil, "no_title"},
		"only the site":       {html("<title>Example</title>"), nil, "no_title"},
		"only the address":    {html("<title>example.org</title>"), nil, "no_title"},
		"not UTF-8":           {html("<title>\x83J\x83t\x83F Kitsune</title>"), nil, "no_title"},
		"private":             {to("http://192.168.1.1/admin"), nil, "blocked"},
		"loopback":            {to("http://127.0.0.1:8765/api/settings"), nil, "blocked"},
		"a key on the way":    {to("https://www.example.org/?access_token=abc"), nil, "blocked"},
	} {
		f.site.pages, f.site.fail = map[string]http.HandlerFunc{page: tc.page}, tc.fail
		if tc.problem == "sign_in" {
			for _, next := range []string{"https://www.example.org/accounts/login/?next=%2Freel", "https://accounts.example.org/start", "https://consent.google.com/m?continue=x"} {
				f.site.pages[next] = html("<title>Before you go on</title>")
			}
		}
		got := f.read(details1, `{"url":"`+page+`"}`, 200)
		if got["problem"] != tc.problem || got["title"] != "" || got["address"] != "" || got["host"] == "" || len(got) != 3 {
			t.Errorf("%s = %v", name, got)
		}
		for _, asked := range f.site.asked {
			if strings.Contains(asked, "192.168") || strings.Contains(asked, "127.0.0.1") || strings.Contains(asked, "access_token") {
				t.Errorf("%s asked for %s", name, asked)
			}
		}
		if len(f.site.asked) > 2 {
			t.Errorf("%s was tried again: %v", name, f.site.asked)
		}
	}
	f.site.fail = nil
	// The site that did not answer is the one named, and where the link led is kept.
	f.site.pages = map[string]http.HandlerFunc{shortMaps: to(longMaps)}
	f.site.failAt = map[string]error{longMaps: slow{}}
	if got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200); got["host"] != "www.google.com" || got["address"] != longMaps || got["problem"] != "timeout" {
		t.Errorf("a stall after a redirect = %v", got)
	}
	// One that Ori refused to dial is not named as a site that was contacted.
	f.site.failAt = map[string]error{longMaps: urlsafety.ErrBlockedAddress}
	if got := f.read(details1, `{"url":"`+shortMaps+`"}`, 200); got["host"] != "maps.app.goo.gl" || got["address"] != "" || got["problem"] != "blocked" {
		t.Errorf("a blocked hop = %v", got)
	}
	f.site.failAt = nil
	// A long chain is only long.
	f.site.pages = map[string]http.HandlerFunc{page: to(page + "/2"), page + "/2": to(page + "/3"), page + "/3": to(page + "/4"), page + "/4": to(page + "/5")}
	if got := f.read(details1, `{"url":"`+page+`"}`, 200); got["problem"] != "too_far" || len(f.site.asked) != 4 {
		t.Errorf("a long chain = %v after %v", got, f.site.asked)
	}
	// A word that the person's own link has says nothing about a sign-in.
	for _, own := range []string{"blog.example.org/consent", "login.example.org/story"} {
		f.site.pages = map[string]http.HandlerFunc{"http://" + own: to("https://" + own), "https://" + own: html("<title>What it means</title>")}
		if got := f.read(details1, `{"url":"http://`+own+`"}`, 200); got["title"] != "What it means" {
			t.Errorf("%s = %v", own, got)
		}
	}
	// A page about signing in is still a page.
	f.site.pages = map[string]http.HandlerFunc{page: html("<title>Login screens we like</title>")}
	if got := f.read(details1, `{"url":"`+page+`"}`, 200); got["title"] == "" {
		t.Errorf("an article = %v", got)
	}
}

func TestARefusedAddressIsNeverRequested(t *testing.T) {
	f := newFixture(t)
	for address, want := range map[string]struct {
		status int
		code   string
	}{
		"":                                   {422, "unsafe_address"},
		"https://u:pw@example.com/":          {422, "unsafe_address"},
		"http://127.0.0.1/":                  {422, "unsafe_address"},
		"http://printer.local/":              {422, "unsafe_address"},
		"https://example.com/?a=1;b=2":       {422, "unreadable_address"},
		"https://example.com/?q=" + long2000: {422, "unreadable_address"},
	} {
		if got := f.read(details1, `{"url":"`+address+`"}`, want.status); got["error"] != want.code || len(got) != 1 {
			t.Errorf("%.60s = %v", address, got)
		}
		if len(f.site.asked) != 0 {
			t.Errorf("%.60s was requested", address)
		}
	}
	// Saved keeps an address the reader refuses.
	item := f.call("POST", "/api/saved-links", `{"url":"https://example.com/?a=1;b=2"}`, 201).Item
	path := "/api/saved-links/" + item.ID + "/details"
	if got := f.read(path, "", 422); got["error"] != "unreadable_address" || len(f.site.asked) != 0 {
		t.Errorf("stored = %v", got)
	}
	// A stored address is checked again, now.
	if _, err := f.db.ExecContext(t.Context(), `UPDATE saved_links SET url='http://127.0.0.1/'`); err != nil {
		t.Fatal(err)
	}
	if got := f.read(path, "", 422); got["error"] != "unsafe_address" || len(f.site.asked) != 0 {
		t.Errorf("changed on disk = %v", got)
	}
	for name, edit := range map[string]func(*http.Request){
		"another site": func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
		"no origin":    func(r *http.Request) { r.Header.Del("Origin") },
		"a form":       func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") },
	} {
		if w := f.send("POST", details1, `{"url":"https://example.com/"}`, edit); w.Code != 403 && w.Code != 415 || len(f.site.asked) != 0 {
			t.Errorf("%s = %d", name, w.Code)
		}
	}
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	if f.read(details1, `{"url":"https://example.com/"}`, 503); len(f.site.asked) != 0 {
		t.Error("read after the reset fence")
	}
}

var long2000 = strings.Repeat("a", 2000)
