package linkcontext

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const (
	channel  = "https://www.example.org/channel/"
	feedHere = "https://www.example.org/channel/feed.xml"
)

func rss(items string) string {
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Mine</title><link>https://www.example.org/</link>` + items + `</channel></rss>`
}

func linkTag(kind, href, rest string) string {
	return fmt.Sprintf(`<link rel="alternate" type=%q href=%q %s>`, kind, href, rest)
}

func parsed(t *testing.T, document string) Feed {
	t.Helper()
	return parseFeed([]byte(document), mustURL(t, feedHere))
}

func TestFetchHanded_TakesTheFeedTheHeadNames(t *testing.T) {
	const kind = "application/rss+xml"
	for name, tc := range map[string]struct{ head, want string }{
		"relative":             {linkTag(kind, "feed.xml", ""), "https://www.example.org/a/feed.xml"},
		"another address":      {linkTag("application/atom+xml", "//feeds.example.net/me?a=1&amp;b=2", ""), "https://feeds.example.net/me?a=1&b=2"},
		"the first of several": {linkTag(kind, "/1", "") + linkTag("application/atom+xml", "/2", ""), "https://www.example.org/1"},
		"comments first":       {linkTag(kind, "/x/feed/", `title="Me » Comments Feed"`) + linkTag(kind, "/comments/feed/", "") + linkTag(kind, "/feed/", `title="Me » Feed"`), "https://www.example.org/feed/"},
		"only comments":        {linkTag(kind, "/p/feed/", `title="Ich » Kommentar-Feed"`), ""},
		"a name like it":       {linkTag(kind, "/feed/", `title="Commentary » Feed"`), "https://www.example.org/feed/"},
		"other alternates":     {linkTag("application/json+oembed", "/o", "") + linkTag("text/xml+oembed", "/x", "") + linkTag("application/feed+json", "/j", "") + `<link rel="alternate" hreflang="de" href="/de">`, ""},
		"a stylesheet":         {`<link rel="stylesheet" type="application/rss+xml" href="/s">`, ""},
		"capitals":             {`<LINK REL="Alternate Home" TYPE="Application/RSS+XML; charset=utf-8" HREF=" /f ">`, "https://www.example.org/f"},
		"only in the body":     {`<title>T</title>`, ""},
		"itself":               {linkTag(kind, "/a/story#top", ""), "https://www.example.org/a/story#top"},
	} {
		transport := &rewriteTransport{routes: map[string]http.HandlerFunc{
			"example.org": func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, "https://www.example.org/a/story", http.StatusFound)
			},
			"www.example.org": func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				_, _ = io.WriteString(w, "<!doctype html><html lang=en><head>"+tc.head+`</head><body>`+linkTag(kind, "/body.xml", "")+`</body></html>`)
			},
		}}
		handed, err := NewHTTPPages(&http.Client{Transport: transport}).FetchHanded(t.Context(), mustURL(t, "https://example.org/"))
		if err != nil || handed.feed != tc.want || handed.Own != nil || handed.NamesFeed() != (tc.want != "") {
			t.Errorf("%s = %q %v %v", name, handed.feed, handed.Own, err)
		}
		if data, _ := json.Marshal(handed); tc.want != "" && name != "itself" && strings.Contains(string(data), tc.want) {
			t.Errorf("%s: the answer carries the feed's address: %s", name, data)
		}
	}
}

func TestOthersAreToldNothingOfAFeedAndReadTheSame(t *testing.T) {
	asked := 0
	transport := &rewriteTransport{routes: map[string]http.HandlerFunc{
		"www.example.org": func(w http.ResponseWriter, _ *http.Request) {
			asked++
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, `<html><head><title>Story</title>`+linkTag("application/rss+xml", "https://feeds.example.org/SECRET", "")+`</head></html>`)
		},
		"feed.example.org": func(w http.ResponseWriter, _ *http.Request) {
			asked++
			_, _ = io.WriteString(w, rss(`<item><title>SECRET</title></item>`))
		},
	}}
	pages := NewHTTPPages(&http.Client{Transport: transport})
	observation, err := testObserver(nil, pages).Observe(t.Context(), "https://www.example.org/")
	if err != nil || observation.Title != "Story" || asked != 1 {
		t.Fatalf("%+v %v after %d", observation, err, asked)
	}
	page, picture, err := pages.FetchWithPicture(t.Context(), mustURL(t, "https://www.example.org/"))
	if err != nil || page.Title != "Story" || picture != "" || asked != 2 {
		t.Fatalf("%+v %q %v after %d", page, picture, err, asked)
	}
	itself, err := pages.Fetch(t.Context(), mustURL(t, "https://feed.example.org/"))
	if err != nil || itself.Readable || itself.Title != "" || asked != 3 {
		t.Fatalf("a feed read as a page: %+v %v after %d", itself, err, asked)
	}
	if data, _ := json.Marshal([]any{observation, page, itself}); strings.Contains(string(data), "SECRET") {
		t.Fatalf("told of the feed: %s", data)
	}
}

func TestParseFeed_TakesNameLinkAndDayInEveryForm(t *testing.T) {
	const want = "Tom & Ana <b>live</b>|https://www.example.org/1|2026-12-21"
	for name, document := range map[string]string{
		"rss": rss(`<item><media:title>No</media:title><title>Tom &amp; Ana &lt;b&gt;live&lt;/b&gt;</title><atom:link href="https://no.example/"/><link> https://www.example.org/1 </link>
			<guid isPermaLink="false">https://no.example/2</guid><pubDate>Mon, 21 Dec 2026 23:59:04 -0800</pubDate><description>SECRET</description><dc:creator>SECRET</dc:creator><category>SECRET</category><enclosure url="https://secret.example/"/></item>`),
		"rss with only a guid": rss(`<item><title><![CDATA[Tom & Ana <b>live</b>]]></title><guid>https://www.example.org/1</guid><dc:date>2026-12-21T01:02:03Z</dc:date></item>`),
		"rss in its own space": strings.Replace(rss(`<item><title>Tom &amp; Ana &lt;b&gt;live&lt;/b&gt;</title><link>/1</link><pubDate>21 Dec 2026 10:00 +0900</pubDate></item>`), "<rss ", `<rss xmlns="http://backend.userland.com/rss2" `, 1),
		"rdf":                  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Mine</title></channel><item><title>Tom &amp; Ana &lt;b&gt;live&lt;/b&gt;</title><link>https://www.example.org/1</link><dc:date>2026-12-21</dc:date></item></rdf:RDF>`,
		"atom": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>Mine</title><link href="https://no.example/"/><entry><link rel="self" href="https://no.example/s"/><link rel="alternate" href="https://www.example.org/1"/><link href="https://no.example/3"/>
			<title type="html">Tom &amp; Ana &lt;b&gt;live&lt;/b&gt;</title><updated>2026-12-22T00:00:00Z</updated><published>2026-12-21T00:00:00+00:00</published><author><name>SECRET</name></author><content><title>SECRET</title></content><media:group><media:title>SECRET</media:title></media:group></entry></feed>`,
		"atom against its bases": `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://www.example.org/x/"><entry xml:base=".."><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Tom &amp; <i>Ana</i> &lt;b&gt;live&lt;/b&gt;</div></title><link href="1"/><updated>2026-12-21T00:00:00Z</updated></entry></feed>`,
		"a byte order mark":      "\ufeff" + rss(`<item><title>Tom &amp; Ana &lt;b&gt;live&lt;/b&gt;</title><link>https://www.example.org/1</link><pubDate>Mon, 21 Dec 2026 00:00:00 GMT</pubDate></item>`),
	} {
		feed := parsed(t, document)
		if feed.Stop != "" || feed.More || len(feed.Entries) != 1 {
			t.Errorf("%s = %+v", name, feed)
			continue
		}
		if e := feed.Entries[0]; e.Title+"|"+e.Link+"|"+e.Date != want {
			t.Errorf("%s = %+v", name, e)
		}
	}
	latin := parsed(t, "<?xml version=\"1.0\" encoding=\"iso-8859-1\"?><rss><channel><item><title>Caf\xe9&nbsp;au lait</title></item></channel></rss>")
	if want := []FeedEntry{{Title: "Café au lait"}}; !reflect.DeepEqual(latin.Entries, want) {
		t.Errorf("a declared encoding = %+v", latin)
	}
	odd := parsed(t, rss(`<item><description>only this</description></item><item><title>`+strings.Repeat("é", 300)+`</title><link>javascript:alert(1)</link><pubDate>yesterday</pubDate></item><item><title>c</title><guid>post-17</guid></item>`))
	if len(odd.Entries) != 3 || odd.Entries[0] != (FeedEntry{}) || odd.Entries[1].Title != strings.Repeat("é", MaxTextRunes) || odd.Entries[1].Link != "javascript:alert(1)" || odd.Entries[1].Date != "" || odd.Entries[2].Link != "" {
		t.Errorf("odd entries = %+v", odd.Entries)
	}
}

func TestParseFeed_RefusesWhatIsNoFeedAndStaysInsideItsLimits(t *testing.T) {
	item := `<item><title>a</title><link>https://www.example.org/1</link></item>`
	for name, document := range map[string]string{
		"nothing":            ``,
		"a page":             `<!doctype html><html><head><title>No</title></head><body><p>x<br></body></html>`,
		"xhtml":              `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head/></html>`,
		"json":               `{"version":"https://jsonfeed.org/version/1.1","items":[]}`,
		"a sitemap":          `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url/></urlset>`,
		"some other feed":    `<feed xmlns="https://other.example/"><entry/></feed>`,
		"cut off":            strings.TrimSuffix(rss(item), "</channel></rss>"),
		"not utf-8":          rss("<item><title>\xff\xfe</title></item>"),
		"an unknown charset": strings.Replace(rss(item), "UTF-8", "x-none", 1),
		"too deep":           rss(strings.Repeat("<a>", 100) + strings.Repeat("</a>", 100)),
	} {
		if feed := parsed(t, document); feed.Stop != FeedUnreadable || len(feed.Entries) != 0 {
			t.Errorf("%s = %+v", name, feed)
		}
	}
	if feed := parsed(t, rss("")); feed.Stop != "" || len(feed.Entries) != 0 {
		t.Errorf("no entries = %+v", feed)
	}
	if feed := parsed(t, rss(strings.Repeat(item, feedMaxEntries+1))); len(feed.Entries) != feedMaxEntries || !feed.More {
		t.Errorf("too many = %d %v", len(feed.Entries), feed.More)
	}
	// A declared entity is never expanded.
	if feed := parsed(t, `<!DOCTYPE rss [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]>`+rss(`<item><title>&b;</title></item>`)); len(feed.Entries) != 1 || feed.Entries[0].Title != "&b;" {
		t.Errorf("an entity = %+v", feed)
	}
	if feed := parsed(t, rss(`<item><title>`+strings.Repeat("a ", 1<<20)+`</title><link>https://www.example.org/`+strings.Repeat("a", 1<<20)+`</link></item>`)); len(feed.Entries) != 1 || len(feed.Entries[0].Title) > MaxTextRunes || len(feed.Entries[0].Link) > feedMaxText {
		t.Errorf("long text = %.200v", feed)
	}
}

func TestParseFeed_NeverGrowsAnAddressPastItsLimit(t *testing.T) {
	long := "https://www.example.org/" + strings.Repeat("a", 1<<20) + "/"
	atom := func(base, entry string) string {
		return `<feed xmlns="` + atomSpace + `" xml:base="` + base + `">` + strings.Repeat(entry, 200) + `</feed>`
	}
	half := strings.Repeat("a", feedMaxAddress/2+1)
	for name, document := range map[string]string{
		"a long base":             atom(long, `<entry><link href="b"/></entry>`),
		"a long base of an entry": atom("/", `<entry xml:base="/`+half+half+`/"><link href="b"/></entry>`),
		"bases that add up":       atom("/"+half+"/", `<entry xml:base="`+half+`/"><link href="b"/></entry>`),
		"a base and a link":       atom("/"+half+"/", `<entry><link href="`+half+`"/></entry>`),
		"a base that grows":       atom("/"+strings.Repeat("é", feedMaxAddress/3)+"/", `<entry><link href="b"/></entry>`),
		"a long href":             atom("/", `<entry><link href="`+half+half+`"/></entry>`),
	} {
		feed := parsed(t, document)
		if feed.Stop != "" || len(feed.Entries) != 200 {
			t.Errorf("%s = %d entries, %q", name, len(feed.Entries), feed.Stop)
		}
		for _, entry := range feed.Entries {
			if strings.HasPrefix(entry.Link, "http") || len(entry.Link) > feedMaxAddress {
				t.Errorf("%s gave a link of %d bytes", name, len(entry.Link))
				break
			}
		}
	}
}

func TestFetchFeed_IsOneCheckedRequest(t *testing.T) {
	good := rss(`<item><title>a</title><link>/1</link></item>`)
	serve := func(kind, body, declared string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", kind)
			if declared != "" {
				w.Header().Set("Content-Length", declared)
			}
			_, _ = io.WriteString(w, body)
		}
	}
	to := func(address string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", address)
			w.WriteHeader(http.StatusFound)
		}
	}
	routes := map[string]http.HandlerFunc{
		"ok.example.net":      serve("text/html", good, ""), // whatever it says it is
		"moved.example.net":   to("https://ok.example.net/f"),
		"back.example.net":    to(channel),
		"round.example.net":   to("https://round.example.net/f"),
		"private.example.net": to("http://192.168.1.1/f"),
		"signed.example.net":  to("https://ok.example.net/f?token=abc"),
		"page.example.net":    serve("application/rss+xml", "<html><head><title>Hi</title></head></html>", ""),
		"full.example.net":    serve("", good+strings.Repeat(" ", FeedMaxBytes-len(good)), ""),
		"over.example.net":    serve("", good+strings.Repeat(" ", FeedMaxBytes-len(good)+1), "10"),
		"honest.example.net":  serve("", "", fmt.Sprint(FeedMaxBytes+1)),
		"gone.example.net":    http.NotFound,
	}
	long := []string{"a", "b", "c", "d", "e"}
	for i, host := range long[:4] {
		routes[host+".example.net"] = to("https://" + long[i+1] + ".example.net/f")
	}
	for feed, want := range map[string]PageStop{
		"https://ok.example.net/f":                            "",
		"http://moved.example.net/f":                          "",
		"https://full.example.net/f":                          "",
		"https://over.example.net/f":                          PageTooLarge,
		"https://honest.example.net/f":                        PageTooLarge,
		"https://back.example.net/f":                          PageTooFar,
		"https://round.example.net/f":                         PageTooFar,
		"https://a.example.net/f":                             PageTooFar,
		"https://private.example.net/f":                       PageBlocked,
		"https://signed.example.net/f":                        PageBlocked,
		"https://page.example.net/f":                          FeedUnreadable,
		"https://gone.example.net/f":                          PageRefused,
		"https://nowhere.example.net/f":                       PageUnreachable,
		"http://127.0.0.1/f":                                  PageBlocked,
		"http://localhost/f":                                  PageBlocked,
		"https://ok.example.net:8443/f":                       PageBlocked,
		"https://ok.example.net/f?key=a":                      PageBlocked,
		"file:///etc/passwd":                                  PageBlocked,
		"https://%zz/":                                        PageBlocked,
		"https://ok.example.net/" + strings.Repeat("a", 2000): PageBlocked,
		channel:              FeedUnreadable, // the page names itself
		channel + "#entries": FeedUnreadable,
	} {
		var asked []string
		transport := &rewriteTransport{routes: map[string]http.HandlerFunc{}}
		for host, handler := range routes {
			transport.routes[host] = func(w http.ResponseWriter, r *http.Request) {
				asked = append(asked, r.URL.String())
				if r.Header.Get("Cookie")+r.Header.Get("Referer")+r.Header.Get("Authorization") != "" || r.Header.Get("Accept") != feedAccept {
					t.Errorf("%s was sent %v", r.URL, r.Header)
				}
				w.Header().Set("Set-Cookie", "a=b")
				handler(w, r)
			}
		}
		transport.routes["www.example.org"] = func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.URL.String())
			htmlPage(linkTag("application/rss+xml", feed, ""))(w, r)
		}
		pages := NewHTTPPages(&http.Client{Transport: transport})
		handed, err := pages.FetchHanded(t.Context(), mustURL(t, channel))
		if err != nil {
			t.Fatal(err)
		}
		got := pages.FetchFeed(t.Context(), handed)
		if got.Stop != want || (want == "") != (len(got.Entries) == 1) {
			t.Errorf("%.60s = %q, %d entries", feed, got.Stop, len(got.Entries))
		}
		if want == "" && got.Entries[0].Link != "https://ok.example.net/1" && got.Entries[0].Link != "https://full.example.net/1" {
			t.Errorf("%s: the link is %s", feed, got.Entries[0].Link)
		}
		slices.Sort(asked)
		if len(slices.Compact(slices.Clone(asked))) != len(asked) || slices.ContainsFunc(asked, func(a string) bool {
			return strings.Contains(a, "192.168") || strings.Contains(a, "127.0.0.1") || strings.Contains(a, "token=") || strings.Contains(a, "key=")
		}) {
			t.Errorf("%.60s asked for %v", feed, asked)
		}
	}
	// The production transport does not dial what is not public.
	if got := NewHTTPPages(nil).FetchFeed(t.Context(), Handed{feed: "https://localhost/f", asked: trail{}}); got.Stop != PageBlocked {
		t.Errorf("localhost: %q", got.Stop)
	}
}

func TestFetchHanded_APageThatIsItselfAFeedIsReadOnce(t *testing.T) {
	for name, tc := range map[string]struct {
		body string
		stop PageStop
	}{
		"a feed":    {rss(`<item><title>a</title><link>/1</link></item>`), ""},
		"too large": {rss(strings.Repeat(" ", FeedMaxBytes)), PageTooLarge},
		"cut off":   {`<rss><channel><item>`, FeedUnreadable},
	} {
		for _, kind := range []string{"application/rss+xml", "text/html", "text/plain", ""} {
			asked := 0
			transport := &rewriteTransport{routes: map[string]http.HandlerFunc{"www.example.org": func(w http.ResponseWriter, _ *http.Request) {
				asked++
				w.Header().Set("Content-Type", kind)
				_, _ = io.WriteString(w, tc.body)
			}}}
			handed, err := NewHTTPPages(&http.Client{Transport: transport}).FetchHanded(t.Context(), mustURL(t, feedHere))
			if err != nil || asked != 1 || handed.Own == nil || handed.Own.Stop != tc.stop || handed.NamesFeed() || (tc.stop == "") != (len(handed.Own.Entries) == 1) {
				t.Errorf("%s as %q = %.200v %v after %d", name, kind, handed, err, asked)
			}
		}
	}
	// A circle of redirects asks for no address twice.
	asked := 0
	transport := &rewriteTransport{routes: map[string]http.HandlerFunc{"www.example.org": func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.Header().Set("Location", feedHere)
		w.WriteHeader(http.StatusFound)
	}}}
	if _, err := NewHTTPPages(&http.Client{Transport: transport}).FetchHanded(t.Context(), mustURL(t, feedHere)); err != ErrPageHops || asked != 1 {
		t.Errorf("a circle = %v after %d", err, asked)
	}
}

func FuzzParseFeed(f *testing.F) {
	f.Add([]byte(rss(`<item><title>a</title><link>/1</link></item>`)))
	f.Add([]byte(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="1"/></entry></feed>`))
	f.Add([]byte("<rss></rss></a><channel><item></rss>"))
	from, _ := url.Parse(feedHere)
	f.Fuzz(func(t *testing.T, data []byte) {
		feed := parseFeed(data, from)
		if feed.Stop != "" && len(feed.Entries) > 0 {
			t.Fatal("a refused feed gave entries")
		}
	})
}
