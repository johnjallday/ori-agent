package linkcontext

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"mime"
	"net/mail"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

// What was posted on a page that a person hands to Saved as their own: the feed
// its head names, read once, or the page itself when it is a feed. Add link and
// every other reader of a page are told nothing of a feed.

const (
	// FeedMaxBytes is the most that is read of a feed. The largest of the real
	// ones measured held 815 KB.
	FeedMaxBytes = 4 << 20
	feedTimeout  = 8 * time.Second
	feedAccept   = "application/atom+xml,application/rss+xml,application/xml;q=0.9,text/xml;q=0.9"
	// feedMaxEntries bounds what is taken out of a feed, feedMaxDepth how deep
	// its elements may stand, and feedMaxText the text of one value.
	feedMaxEntries = 2000
	feedMaxDepth   = 64
	feedMaxText    = 16 << 10
	// feedStartBytes is how far in a document has to say what it is.
	feedStartBytes = 64 << 10
)

// FeedUnreadable is an answer that is no feed, or none in a form Ori reads.
const FeedUnreadable PageStop = "unreadable"

// FeedEntry is all that is taken from an entry. Link is what the site sent, as
// an absolute address if it was one: whoever keeps it checks it. Date is the day
// the feed gives, in the feed's own time zone, or "".
type FeedEntry struct {
	Title string
	Link  string
	Date  string
}

// Feed is what one read of a feed gave, in its own order, which is untrusted.
// More says that it holds entries past those. Stop says why there are none.
type Feed struct {
	Entries []FeedEntry
	More    bool
	URL     *url.URL
	Stop    PageStop
}

// Handed is one read of a page that a person handed over. Own is set when the
// page is itself a feed. The address of a feed it names stays in here, for
// FetchFeed, with every address the press has asked for.
type Handed struct {
	Page  Page
	Own   *Feed
	feed  string
	asked trail
}

// NamesFeed reports whether there is a feed to fetch.
func (h Handed) NamesFeed() bool { return h.feed != "" }

// trail is the addresses that one press has asked for.
type trail map[string]bool

type trailKey struct{}

// add reports whether the address is new.
func (t trail) add(address *url.URL) bool {
	key := *address
	key.Fragment, key.RawFragment = "", ""
	key.Host = strings.ToLower(key.Hostname()) // only default ports get this far
	if key.Path == "" {
		key.Path = "/"
	}
	if t[key.String()] {
		return false
	}
	t[key.String()] = true
	return true
}

// Trails travel in the context, because checkHop sees every hop of a press.
func (t trail) in(ctx context.Context) context.Context {
	return context.WithValue(ctx, trailKey{}, t)
}

// FetchHanded is Fetch for a page that a person says is theirs: the same single
// read of its head, which also looks for the feed it names.
func (p *HTTPPages) FetchHanded(ctx context.Context, target *url.URL) (Handed, error) {
	asked := trail{}
	asked.add(target)
	page, also, err := p.read(asked.in(ctx), target, longHeadMaxBytes, true)
	if also.feed == "" && also.cut != "" {
		page.Stop = also.cut // it may name one further on
	}
	handed := Handed{Page: page, Own: also.own, asked: asked}
	if err != nil {
		return handed, err
	}
	handed.feed = namedAddress(page, also.feed)
	return handed, nil
}

// FetchFeed makes one request for the feed a page named, with no retry. The
// address and every redirect pass the check a page's redirects pass, and none
// is an address this press has asked for already.
func (p *HTTPPages) FetchFeed(ctx context.Context, handed Handed) Feed {
	target, err := url.Parse(handed.feed)
	if err != nil || handed.asked == nil {
		return Feed{Stop: PageBlocked}
	}
	if !handed.asked.add(target) {
		return Feed{Stop: FeedUnreadable} // it was read, and is no feed
	}
	data, from, stop := p.fetchNamed(handed.asked.in(ctx), handed.feed, feedAccept, feedTimeout, FeedMaxBytes)
	if stop != "" {
		return Feed{Stop: stop}
	}
	return parseFeed(data, from)
}

// ---- which feed a head names ----

// Forms of feed that Ori reads.
var feedTypes = []string{"application/atom+xml", "application/rss+xml"}

// commentsFeed tells the feed of what others answered from the feed of what was
// posted, by the last words of its title or a part of its address. WordPress
// and Blogger name both, and the words stand in the site's own language.
var (
	commentsTitle = regexp.MustCompile(`(?i)(?:^|[^\pL])(?:comments?(?:[ -]feed)?|comments? \((?:rss|atom)\)|kommentar(?:e|-feed)?|commentaires?|comentarios?|coment[aá]rios?|commenti)$`)
	commentsPath  = regexp.MustCompile(`(?i)(?:^|/)comments?(?:/|\.|$)`)
)

// feedLink is the address in a <link> that names the page's feed, or "". The
// first one in a head wins: a page names what it is about before the rest.
func feedLink(tokens *html.Tokenizer) string {
	var rel, kind, href, title string
	for {
		name, value, more := tokens.TagAttr()
		switch strings.ToLower(string(name)) {
		case "rel":
			rel = strings.ToLower(string(value))
		case "type":
			kind, _, _ = mime.ParseMediaType(string(value))
		case "href":
			href = strings.TrimSpace(string(value))
		case "title":
			title = strings.TrimSpace(string(value))
		}
		if !more {
			break
		}
	}
	if !slices.Contains(strings.Fields(rel), "alternate") || !slices.Contains(feedTypes, kind) {
		return ""
	}
	path, _, _ := strings.Cut(href, "?")
	if commentsTitle.MatchString(title) || commentsPath.MatchString(path) {
		return ""
	}
	return href
}

// ---- reading a feed ----

// feedMaxAddress is the longest address taken from a feed, in bytes. It holds
// before a relative one is resolved and after: a short feed with one very long
// base would otherwise make every one of its links as long.
const feedMaxAddress = 8000

const (
	atomSpace    = "http://www.w3.org/2005/Atom"
	atomOldSpace = "http://purl.org/atom/ns#"
	rdfSpace     = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
	dublinSpace  = "http://purl.org/dc/elements/1.1/"
	xmlSpace     = "http://www.w3.org/XML/1998/namespace"
)

// newFeedDecoder is the standard decoder, forgiving as feed readers are: many
// feeds use HTML's entities. It never expands an entity a document declares.
func newFeedDecoder(body io.Reader) *xml.Decoder {
	decoder := xml.NewDecoder(body)
	decoder.Strict = false
	decoder.Entity = xml.HTMLEntity
	decoder.CharsetReader = charset.NewReaderLabel
	return decoder
}

func isFeed(root xml.Name) bool {
	switch root.Local {
	case "rss":
		return true
	case "feed":
		return root.Space == atomSpace || root.Space == atomOldSpace
	}
	return root.Local == "RDF" && root.Space == rdfSpace
}

// startsFeed tells by a document's first element whether it is a feed, and
// gives the whole body back.
func startsFeed(body io.Reader) (bool, io.Reader) {
	var start bytes.Buffer
	decoder := newFeedDecoder(io.TeeReader(io.LimitReader(body, feedStartBytes), &start))
	is := false
	for {
		token, err := decoder.RawToken()
		if err != nil {
			break
		}
		if first, ok := token.(xml.StartElement); ok {
			is = slices.Contains([]string{"rss", "feed", "RDF"}, first.Name.Local)
			break
		}
	}
	return is, io.MultiReader(&start, body)
}

func feedFrom(body io.Reader, from *url.URL) Feed {
	data, stop := readUpTo(body, FeedMaxBytes)
	if stop != "" {
		return Feed{Stop: stop}
	}
	return parseFeed(data, from)
}

// draft is an entry while it is read.
type draft struct {
	depth                  int
	space                  string
	atom                   bool
	base                   *url.URL // of the link
	title, link, guid      strings.Builder
	posted, other, updated strings.Builder
}

// value is where the text of one of an entry's own elements goes, or nil. An
// Atom link is an attribute.
func (d *draft) value(element xml.StartElement, base *url.URL) *strings.Builder {
	if element.Name.Space == dublinSpace && element.Name.Local == "date" {
		return &d.other
	}
	if element.Name.Space != d.space {
		return nil // media:title and the like are about something else
	}
	switch element.Name.Local {
	case "title":
		return &d.title
	case "link":
		if !d.atom {
			d.base = base
			return &d.link
		}
		if rel := attribute(element, "rel"); d.link.Len() == 0 && (rel == "" || rel == "alternate") {
			if href := attribute(element, "href"); len(href) <= feedMaxAddress {
				d.base = base
				d.link.WriteString(href)
			}
		}
	case "guid":
		if !d.atom && !strings.EqualFold(attribute(element, "isPermaLink"), "false") {
			return &d.guid
		}
	case "pubDate", "published":
		return &d.posted
	case "updated":
		return &d.updated
	}
	return nil
}

func (d *draft) entry() FeedEntry {
	out := FeedEntry{Title: Text(strings.ToValidUTF8(d.title.String(), ""))}
	link := shortAddress(strings.TrimSpace(d.link.String()))
	if link == "" {
		// An RSS guid is the entry's address unless it says otherwise, but many
		// that are only a name forget to say so.
		if guid := strings.TrimSpace(d.guid.String()); strings.HasPrefix(guid, "https://") || strings.HasPrefix(guid, "http://") {
			link = guid
		}
	}
	if address, err := url.Parse(link); err == nil && link != "" && !address.IsAbs() && d.base != nil {
		link = d.base.ResolveReference(address).String()
	}
	out.Link = shortAddress(link)
	for _, text := range []*strings.Builder{&d.posted, &d.other, &d.updated} {
		if out.Date = feedDay(text.String()); out.Date != "" {
			break
		}
	}
	return out
}

// shortAddress is the address, or "" when it is over the limit.
func shortAddress(address string) string {
	if len(address) > feedMaxAddress {
		return ""
	}
	return address
}

// movedBase is where an xml:base leads. One over the limit leads nowhere, and
// nothing under it is resolved.
func movedBase(base *url.URL, value string) *url.URL {
	value = strings.TrimSpace(value)
	if len(value) > feedMaxAddress {
		return nil
	}
	moved, err := base.Parse(value)
	if err != nil {
		return base
	}
	if len(moved.String()) > feedMaxAddress {
		return nil
	}
	return moved
}

func attribute(element xml.StartElement, name string) string {
	for _, attr := range element.Attr {
		if attr.Name.Space == "" && attr.Name.Local == name {
			return strings.TrimSpace(attr.Value)
		}
	}
	return ""
}

// feedDay is the day of a date in one of the forms feeds use, as the feed has it.
func feedDay(text string) string {
	text = strings.TrimSpace(text)
	when, err := mail.ParseDate(text)
	for _, form := range []string{time.RFC3339, "2006-01-02T15:04Z07:00", "2006-01-02T15:04:05", time.DateOnly} {
		if err == nil {
			break
		}
		when, err = time.Parse(form, text)
	}
	if err != nil || when.Year() < 1970 || when.Year() > 9999 {
		return ""
	}
	return when.Format(time.DateOnly)
}

// parseFeed reads RSS 2.0 and its forerunners, RSS 1.0 and Atom. A document that
// ends halfway, or is anything else, gives nothing.
func parseFeed(data []byte, from *url.URL) Feed {
	decoder := newFeedDecoder(bytes.NewReader(data))
	feed := Feed{URL: from}
	unreadable := Feed{Stop: FeedUnreadable}
	bases := []*url.URL{from} // one for each open element, and the document's own
	var root xml.Name
	var now *draft
	var into *strings.Builder
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) && root.Local != "" {
			return feed
		}
		if err != nil {
			return unreadable
		}
		depth := len(bases) - 1
		switch token := token.(type) {
		case xml.StartElement:
			depth++
			if depth > feedMaxDepth {
				return unreadable
			}
			base := bases[len(bases)-1]
			for _, attr := range token.Attr {
				if attr.Name.Local == "base" && (attr.Name.Space == "xml" || attr.Name.Space == xmlSpace) && base != nil {
					base = movedBase(base, attr.Value)
				}
			}
			bases = append(bases, base)
			switch {
			case depth == 1:
				if !isFeed(token.Name) {
					return unreadable
				}
				root = token.Name
			case now == nil && startsEntry(root, token.Name, depth):
				if len(feed.Entries) == feedMaxEntries {
					feed.More = true
					return feed
				}
				now = &draft{depth: depth, space: token.Name.Space, atom: root.Local == "feed"}
			case now != nil && depth == now.depth+1:
				into = now.value(token, base)
			}
		case xml.EndElement:
			bases = bases[:len(bases)-1]
			if now != nil && depth == now.depth+1 {
				into = nil
			}
			if now != nil && depth == now.depth {
				feed.Entries = append(feed.Entries, now.entry())
				now = nil
			}
		case xml.CharData:
			if into != nil {
				into.Write(token[:min(len(token), max(0, feedMaxText-into.Len()))])
			}
		}
	}
}

// startsEntry reports whether an element is an entry of the feed, by where it
// stands: rss > channel > item, RDF > item, feed > entry.
func startsEntry(root, name xml.Name, depth int) bool {
	switch root.Local {
	case "rss":
		return depth == 3 && name.Local == "item"
	case "RDF":
		return depth == 2 && name.Local == "item"
	}
	return depth == 2 && name == xml.Name{Space: root.Space, Local: "entry"}
}
