package savedlinkshttp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
	"github.com/johnjallday/ori-agent/internal/urlsafety"
)

const (
	myPage   = "https://www.example.org/@me"
	myFeed   = "https://feeds.example.net/SECRET-FEED.xml"
	readPage = "/api/saved-pages/read"
	namesIt  = `<title>Me &amp; mine</title><link rel="alternate" type="application/rss+xml" href="` + myFeed + `">`
)

var askPage = `{"url":"` + myPage + `"}`

func feedOf(items string) http.HandlerFunc {
	return bytesAs("text/html", []byte(`<?xml version="1.0"?><rss version="2.0"><channel><title>Mine</title>`+items+`</channel></rss>`))
}

func posts(from, to int) (items string) {
	for i := from; i <= to; i++ {
		items += fmt.Sprintf(`<item><title>Post %d</title><link>https://www.example.org/p/%d</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><description>BODY</description></item>`, i, i)
	}
	return items
}

// press reads a page, and checks that nothing was kept, logged or let out.
func (f *fixture) press(path, body string) (got posted) {
	f.t.Helper()
	before := f.dump()
	f.site.asked = nil
	var logged bytes.Buffer
	usual := log.Writer()
	log.SetOutput(&logged)
	w := f.send("POST", path, body, nil)
	log.SetOutput(usual)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		f.t.Fatalf("%s = %d %s", path, w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "SECRET") || strings.Contains(w.Body.String(), "BODY") || logged.Len() > 0 {
		f.t.Errorf("something got out: %.300s %s", w.Body, &logged)
	}
	if f.dump() != before {
		f.t.Error("a read kept something")
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		f.t.Fatal(err)
	}
	return got
}

func keepOf(got posted, numbers ...int) string {
	in := map[string]any{"url": myPage, "read_at": got.ReadAt}
	var entries []map[string]string
	for _, i := range numbers {
		entries = append(entries, map[string]string{"url": got.Feed.Entries[i].URL, "title": got.Feed.Entries[i].Title})
	}
	in["entries"] = entries
	body, _ := json.Marshal(in)
	return string(body)
}

func (f *fixture) library() (library savedlinks.Library) {
	f.t.Helper()
	if err := json.Unmarshal([]byte(f.dump()), &library); err != nil {
		f.t.Fatal(err)
	}
	return library
}

func TestAPageHandedOverIsReadOnceAndKeptOnlyOnKeep(t *testing.T) {
	f := newFixture(t)
	f.site.pages = map[string]http.HandlerFunc{
		"http://example.org/me": to(myPage),
		myPage:                  html(namesIt),
		myFeed:                  feedOf(posts(1, 12)),
	}
	f.call("POST", "/api/saved-links", `{"url":"https://www.example.org/p/2","title":"Mine by hand"}`, 201)
	f.call("POST", "/api/saved-links", `{"url":"https://example.com/other"}`, 201)
	got := f.press(readPage, `{"url":"http://example.org/me"}`)
	if want := []string{"http://example.org/me", myPage, myFeed}; !slices.Equal(f.site.asked, want) {
		t.Fatalf("one press asked for %v", f.site.asked)
	}
	if got.Host != "www.example.org" || got.Title != "Me & mine" || got.Problem != "" || got.Feed == nil || got.Feed.Host != "feeds.example.net" ||
		got.Feed.Problem != "" || got.Feed.Unusable != 0 || got.Feed.More || len(got.Feed.Entries) != 12 {
		t.Fatalf("read = %+v %+v", got, got.Feed)
	}
	if e := got.Feed.Entries[0]; e != (postedEntry{URL: "https://www.example.org/p/1", Host: "www.example.org", Title: "Post 1", Date: "2026-12-21"}) || !got.Feed.Entries[1].Saved {
		t.Errorf("entries = %+v", got.Feed.Entries[:2])
	}
	f.site.asked = nil
	f.call("POST", "/api/saved-pages", keepOf(got, 0, 2, 11), 200)
	f.call("POST", "/api/saved-pages", keepOf(got, 0, 2, 11), 200)
	library := f.library()
	var names []string
	for _, item := range library.Items {
		names = append(names, item.Title+":"+string(item.Mark))
	}
	if want := []string{"Post 1:made", "Post 3:made", "Post 12:made", ":saved", "Mine by hand:saved"}; !slices.Equal(names, want) || len(library.Pages) != 1 {
		t.Fatalf("kept %v, %+v", names, library.Pages)
	}
	if page := library.Pages[0]; page.URL != myPage || page.Host != "www.example.org" || page.ReadAt.IsZero() || strings.Contains(f.dump(), "SECRET") {
		t.Errorf("the page = %+v", page)
	}
	if len(f.site.asked) != 0 {
		t.Errorf("Keep asked for %v", f.site.asked)
	}
	again := f.press("/api/saved-pages/"+library.Pages[0].ID+"/read", "")
	saved := 0
	for _, entry := range again.Feed.Entries {
		if entry.Saved {
			saved++
		}
	}
	if saved != 4 || !slices.Equal(f.site.asked, []string{myPage, myFeed}) {
		t.Errorf("read again: %d saved, asked for %v", saved, f.site.asked)
	}

	f.user.id = "someone-else"
	if other := f.library(); len(other.Items)+len(other.Pages) != 0 {
		t.Errorf("another owner sees %+v", other)
	}
	f.site.asked = nil
	path := "/api/saved-pages/" + library.Pages[0].ID
	if answer := f.call("POST", path+"/read", "", 404); answer.Error != "page_not_found" || len(f.site.asked) != 0 {
		t.Errorf("another owner's read = %+v after %v", answer, f.site.asked)
	}
	f.call("DELETE", path, "", 404)
	if theirs := f.press(readPage, askPage); theirs.Feed.Entries[0].Saved {
		t.Error("another owner is told what is in Saved")
	}
	f.user.id = "local"
	f.call("DELETE", path, "", 204)
	if after := f.library(); len(after.Pages) != 0 || len(after.Items) != 5 {
		t.Errorf("after Forget = %+v", after)
	}
	if answer := f.call("DELETE", path, "", 404); answer.Error != "page_not_found" {
		t.Errorf("forgotten twice = %+v", answer)
	}
}

func TestAPageThatGivesNoListSaysWhyAndAsksForNothingMore(t *testing.T) {
	f := newFixture(t)
	big := bytesAs("", append([]byte(`<rss><channel>`), make([]byte, linkcontext.FeedMaxBytes)...))
	for name, tc := range map[string]struct {
		page, feed http.HandlerFunc
		failFeed   error
		problem    string // of the page
		feedSays   string
		asked      int
	}{
		"no feed":               {page: html(`<title>Me</title>`), problem: "no_feed", asked: 1},
		"nothing at all":        {page: html(``), problem: "no_feed", asked: 1},
		"a picture":             {page: bytesAs("image/png", []byte("\x89PNG")), problem: "no_feed", asked: 1},
		"a sign-in page":        {page: html(strings.Replace(namesIt, "Me &amp; mine", "Log in", 1)), problem: "sign_in", asked: 1},
		"moved to a sign-in":    {page: to("https://www.example.org/login?next=me"), problem: "sign_in", asked: 2},
		"gone":                  {page: http.NotFound, problem: "refused", asked: 1},
		"moved to a private":    {page: to("http://192.168.1.1/"), problem: "blocked", asked: 1},
		"round in a circle":     {page: to(myPage), problem: "too_far", asked: 1},
		"feed on this computer": {page: html(strings.Replace(namesIt, myFeed, "http://127.0.0.1:8765/api/settings", 1)), feedSays: "blocked", asked: 1},
		"feed with a key":       {page: html(strings.Replace(namesIt, ".xml", ".xml?key=abc", 1)), feedSays: "blocked", asked: 1},
		"feed moves private":    {page: html(namesIt), feed: to("http://10.0.0.1/f"), feedSays: "blocked", asked: 2},
		"feed resolves private": {page: html(namesIt), failFeed: urlsafety.ErrBlockedAddress, feedSays: "blocked", asked: 2},
		"feed leads back":       {page: html(namesIt), feed: to(myPage), feedSays: "too_far", asked: 2},
		"feed is a page":        {page: html(namesIt), feed: html("<title>Hi</title>"), feedSays: "unreadable", asked: 2},
		"feed too large":        {page: html(namesIt), feed: big, feedSays: "too_large", asked: 2},
		"feed gone":             {page: html(namesIt), feed: http.NotFound, feedSays: "refused", asked: 2},
		"feed slow":             {page: html(namesIt), failFeed: slow{}, feedSays: "timeout", asked: 2},
		"feed unreachable":      {page: html(namesIt), failFeed: io.ErrUnexpectedEOF, feedSays: "unreachable", asked: 2},
		"feed with no entries":  {page: html(namesIt), feed: feedOf(""), feedSays: "empty", asked: 2},
		"itself, with none":     {page: feedOf(""), feedSays: "empty", asked: 1},
		"itself, cut off":       {page: bytesAs("", []byte("<rss><channel>")), feedSays: "unreadable", asked: 1},
	} {
		f.site.pages = map[string]http.HandlerFunc{myPage: tc.page, myFeed: tc.feed, "https://www.example.org/login?next=me": html(namesIt)}
		f.site.failAt = map[string]error{myFeed: tc.failFeed}
		got := f.press(readPage, askPage)
		says := ""
		if got.Feed != nil {
			says = got.Feed.Problem
			if len(got.Feed.Entries) != 0 {
				t.Errorf("%s gave %+v", name, got.Feed.Entries)
			}
		}
		if got.Problem != tc.problem || says != tc.feedSays || got.Host == "" || len(f.site.asked) != tc.asked {
			t.Errorf("%s = %+v %+v after %v", name, got, got.Feed, f.site.asked)
		}
		for _, asked := range f.site.asked {
			if strings.Contains(asked, "192.168") || strings.Contains(asked, "10.0.0.1") || strings.Contains(asked, "127.0.0.1") || strings.Contains(asked, "key=") {
				t.Errorf("%s asked for %s", name, asked)
			}
		}
	}
	f.site.fail = io.ErrUnexpectedEOF
	if got := f.press(readPage, askPage); got.Problem != "unreachable" || got.Feed != nil || len(f.site.asked) != 1 {
		t.Errorf("offline = %+v after %v", got, f.site.asked)
	}
	f.site.asked = nil
	for _, address := range []string{"http://127.0.0.1/", "https://example.org/?token=abc", "not a link", ""} {
		if answer := f.call("POST", readPage, fmt.Sprintf(`{"url":%q}`, address), 422); answer.Error != "unsafe_address" {
			t.Errorf("%q = %+v", address, answer)
		}
	}
	if answer := f.call("POST", readPage, `{"url":"https://example.org/`+strings.Repeat("a", 2100)+`"}`, 422); answer.Error != "unreadable_address" || len(f.site.asked) != 0 {
		t.Errorf("a long address = %+v after %v", answer, f.site.asked)
	}
}

func TestWhatAFeedHoldsIsOfferedOnlyWhenOriWouldKeepIt(t *testing.T) {
	f := newFixture(t)
	f.site.pages = map[string]http.HandlerFunc{myPage: feedOf(`
		<item><title>&lt;img src=x&gt; first</title><link>/p/1?a=1&amp;b=2</link></item>
		<item><title>The same link again</title><link>https://www.example.org/p/1?a=1&amp;b=2</link></item>
		<item><link>https://www.example.org/no-name</link></item>
		<item><title>No link</title></item>
		<item><title>Script</title><link>javascript:alert(1)</link></item>
		<item><title>Signed</title><link>https://www.example.org/p?access_token=abc</link></item>
		<item><title>Private</title><link>http://192.168.1.1/</link></item>`)}
	got := f.press(readPage, askPage)
	if !slices.Equal(f.site.asked, []string{myPage}) || got.Title != "" || len(got.Feed.Entries) != 2 || got.Feed.Unusable != 4 {
		t.Fatalf("%+v %+v after %v", got, got.Feed, f.site.asked)
	}
	if e := got.Feed.Entries[0]; e.Title != "<img src=x> first" || e.URL != "https://www.example.org/p/1?a=1&b=2" || got.Feed.Entries[1].Title != "" {
		t.Errorf("entries = %+v", got.Feed.Entries)
	}
	// A press offers at most what one Keep takes. Read again reaches the rest.
	f.site.pages[myPage] = feedOf(posts(1, 130))
	first := f.press(readPage, askPage)
	if len(first.Feed.Entries) != savedlinks.MaxKeep || !first.Feed.More {
		t.Fatalf("%d entries, more %v", len(first.Feed.Entries), first.Feed.More)
	}
	all := make([]int, savedlinks.MaxKeep)
	for i := range all {
		all[i] = i
	}
	f.call("POST", "/api/saved-pages", keepOf(first, all...), 200)
	if rest := f.press(readPage, askPage); len(rest.Feed.Entries) != 130 || rest.Feed.More || rest.Feed.Entries[129].Saved || !rest.Feed.Entries[0].Saved {
		t.Errorf("the rest = %d entries, more %v", len(rest.Feed.Entries), rest.Feed.More)
	}
}

func TestPageRoutesNeedTheOwnerAndTheFence(t *testing.T) {
	f := newFixture(t)
	f.site.pages = map[string]http.HandlerFunc{myPage: feedOf(posts(1, 3))}
	got := f.press(readPage, askPage)
	keep := keepOf(got, 0)
	f.call("POST", "/api/saved-pages", keep, 200)
	path := "/api/saved-pages/" + f.library().Pages[0].ID
	before := f.dump()
	f.site.asked = nil
	for _, body := range []string{``, `{}`, `{"url":"` + myPage + `","read_at":"x","entries":[]}`, strings.Replace(keep, `"url"`, `"mark":"liked","url"`, 1),
		strings.Replace(keep, `"entries":[`, `"entries":[],"x":[`, 1), strings.Repeat(" ", maxKeepPage) + keep} {
		if w := f.send("POST", "/api/saved-pages", body, nil); w.Code != 400 && w.Code != 422 {
			t.Errorf("keep %.60q = %d", body, w.Code)
		}
	}
	routes := [][3]string{{"POST", readPage, askPage}, {"POST", path + "/read", ""}, {"POST", "/api/saved-pages", keepOf(got, 1)}, {"DELETE", path, ""}}
	for _, route := range routes {
		if w := f.send(route[0], route[1], route[2], func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }); w.Code != 403 {
			t.Errorf("another site's %v = %d", route[:2], w.Code)
		}
		f.user.id = ""
		f.call(route[0], route[1], route[2], 401)
		f.user.id = "local"
	}
	// A reset accepted between the read and Keep.
	if err := f.gate.TryFence(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, route := range routes {
		f.call(route[0], route[1], route[2], 503)
	}
	if f.dump() != before || len(f.site.asked) != 0 {
		t.Errorf("written or asked after the fence: %v", f.site.asked)
	}
}

func TestAResetEmptiesThePagesAndTheSaves(t *testing.T) {
	f := newFixture(t)
	path := filepath.Join(t.TempDir(), "profile.db")
	open := func() *savedlinks.Store {
		db, err := database.Open(t.Context(), &database.Config{Path: path})
		if err != nil {
			t.Fatal(err)
		}
		f.db = db
		f.mux = http.NewServeMux()
		store := savedlinks.NewStore(db)
		NewHandler(store, f.user, f.gate, linkcontext.NewHTTPPages(&http.Client{Transport: f.site})).Register(f.mux)
		return store
	}
	open()
	f.site.pages = map[string]http.HandlerFunc{myPage: html(namesIt), myFeed: feedOf(posts(1, 3))}
	f.call("POST", "/api/saved-pages", keepOf(f.press(readPage, askPage), 0, 1, 2), 200)
	if library := f.library(); len(library.Items) != 3 || len(library.Pages) != 1 {
		t.Fatalf("kept %+v", library)
	}
	if err := f.db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ResetAppRecords(t.Context(), path); err != nil {
		t.Fatal(err)
	}
	open()
	defer func() { _ = f.db.Close() }()
	if library := f.library(); len(library.Items)+len(library.Pages) != 0 {
		t.Errorf("after the reset %+v", library)
	}
}
