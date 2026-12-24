package linkcontext

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"golang.org/x/net/html"

	"github.com/johnjallday/ori-agent/internal/publicread"
	"github.com/johnjallday/ori-agent/internal/urlsafety"
)

const (
	pageTimeout      = 10 * time.Second
	pageMaxRedirects = 3
	// pageMaxBytes bounds what is read of a response. Only the document head
	// is parsed, and parsing stops at <body>, so this is a ceiling for a long
	// head, not an allowance for the page.
	pageMaxBytes  = 512 << 10
	pageUserAgent = "ori-agent/link-context"
	pageAccept    = "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5"
)

// ErrPageRedirect is a redirect the reader refused: too many hops, or a hop
// to an address that is not public.
var ErrPageRedirect = errors.New("link context: redirect refused")

// ErrPageHops is the ErrPageRedirect of a chain that was only too long.
var ErrPageHops = fmt.Errorf("%w: too many", ErrPageRedirect)

// HTTPPages reads what a public page says about itself: its <title> and its
// meta description (or the Open Graph equivalents). It parses the document
// head only and stops at <body>; nothing in the page's body is read or kept.
//
// Every request and every redirect hop must pass publicread.ValidateURL (http
// or https on the default port, a public host, no credential-like material in
// the address), and the transport dials only public addresses it resolved
// itself. Unlike publicread's reader, a redirect may change scheme or host
// (http to https, a www host, a DOI resolver), up to pageMaxRedirects hops,
// because the address a person pastes is very often one of those.
type HTTPPages struct {
	client *http.Client
}

// NewHTTPPages builds the reader on urlsafety's public transport. A non-nil
// client is for tests: it must bring its own transport.
func NewHTTPPages(client *http.Client) *HTTPPages {
	if client == nil {
		client = &http.Client{Transport: urlsafety.NewPublicTransport()}
	}
	clone := *client
	clone.Timeout = pageTimeout
	clone.Jar = nil
	clone.CheckRedirect = checkHop
	return &HTTPPages{client: &clone}
}

// checkHop decides every redirect, of a page, a picture and a feed alike.
func checkHop(req *http.Request, via []*http.Request) error {
	if len(via) > pageMaxRedirects {
		return ErrPageHops
	}
	if _, err := publicread.ValidateURL(req.URL.String()); err != nil {
		return ErrPageRedirect
	}
	if asked, ok := req.Context().Value(trailKey{}).(trail); ok && !asked.add(req.URL) {
		return ErrPageHops // round in a circle, in a press that asks for nothing twice
	}
	// No cookies, credentials or referrer survive a hop.
	clear(req.Header)
	req.Header.Set("User-Agent", pageUserAgent)
	req.Header.Set("Accept", via[0].Header.Get("Accept"))
	return nil
}

// Fetch implements PageFetcher. A page that cannot be reached or says nothing
// about itself is Readable false, not an error; only a refused redirect is an
// error, because it means the address led somewhere Ori must not go.
func (p *HTTPPages) Fetch(ctx context.Context, target *url.URL) (Page, error) {
	page, _, err := p.read(ctx, target, pageMaxBytes, false)
	return page, err
}

// beside is what a read finds beside the Page and never in it, so nothing made
// from a Page, such as an Observation, can carry it.
type beside struct {
	picture string   // the address of the picture the head names
	feed    string   // the address of the feed the head names
	own     *Feed    // what was posted, when the page is itself a feed
	cut     PageStop // why the head ended before its end, if it did
}

// read is the one read of a page. Only with orFeed is a page that is itself a
// feed read as one.
func (p *HTTPPages) read(ctx context.Context, target *url.URL, maxBytes int64, orFeed bool) (page Page, also beside, err error) {
	page = Page{URL: target.String(), Kind: kindFromPath(target)}
	if p == nil || p.client == nil {
		return page, also, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return page, also, nil
	}
	req.Header.Set("User-Agent", pageUserAgent)
	req.Header.Set("Accept", pageAccept)
	resp, err := p.client.Do(req)
	if err != nil {
		// Bare: the client's error names the refused target, which may be a
		// signed address that must not reach a log.
		if errors.Is(err, ErrPageHops) {
			return Page{}, also, ErrPageHops
		}
		if errors.Is(err, ErrPageRedirect) {
			return Page{}, also, ErrPageRedirect
		}
		page.Stop = stopFor(err)
		var failed *url.Error
		if errors.As(err, &failed) && failed.URL != page.URL {
			page.StoppedAt = failed.URL
		}
		return page, also, nil
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.Request != nil && resp.Request.URL != nil {
		page.URL = resp.Request.URL.String()
		page.Kind = kindFromPath(resp.Request.URL)
	}
	if resp.StatusCode != http.StatusOK {
		page.Stop = PageRefused
		return page, also, nil
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	mediaType = strings.ToLower(mediaType)
	answer := io.Reader(resp.Body)
	if orFeed && mediaType != "application/pdf" {
		// The document says what it is. Its header may say anything.
		var isFeed bool
		if isFeed, answer = startsFeed(resp.Body); isFeed {
			feed := feedFrom(answer, resp.Request.URL)
			also.own = &feed
			return page, also, nil
		}
	}
	body := &headReader{Reader: io.LimitReader(answer, maxBytes)}
	switch mediaType {
	case "application/pdf":
		// A document is known by its address. It is never downloaded here.
		page.Kind = KindDocument
		page.Title = documentTitle(resp.Request.URL)
		return page, also, nil
	case "text/html", "application/xhtml+xml":
		page.Kind = KindPage
		page.Title, page.Description, also = readHead(body)
	case "text/markdown", "text/x-markdown":
		page.Kind = KindPage
		page.Title = markdownTitle(body)
	case "text/plain":
		page.Kind = KindPage
	default:
		return page, also, nil
	}
	page.Title, page.Description = Text(page.Title), Text(page.Description)
	page.Readable = page.Title != "" || page.Description != ""
	if body.err != nil {
		also.cut = stopFor(body.err)
	}
	if !page.Readable {
		page.Stop = also.cut
	}
	return page, also, nil
}

// headReader remembers a failure that the parsers take for the end of the page.
type headReader struct {
	io.Reader
	err error
}

func (r *headReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	if err != nil && !errors.Is(err, io.EOF) {
		r.err = err
	}
	return n, err
}

// stopFor names a failure without repeating it: the client's error holds the
// address.
func stopFor(err error) PageStop {
	var slow interface{ Timeout() bool }
	switch {
	case errors.Is(err, urlsafety.ErrBlockedAddress):
		return PageBlocked
	case errors.As(err, &slow) && slow.Timeout():
		return PageTimedOut
	}
	return PageUnreachable
}

// readHead tokenizes the document until <body> (or the end of <head>) and
// keeps the title, the description and the addresses of the preview picture and
// the feed as the page wrote them, Open Graph before a Twitter card. It never
// reads text outside <title>.
func readHead(body io.Reader) (title, description string, also beside) {
	tokens := html.NewTokenizer(body)
	var ogTitle, ogDescription, ogImage, cardImage string
	inTitle := false
	var titleText strings.Builder
	finish := func() (string, string, beside) {
		title, description := pickHead(titleText.String(), ogTitle, description, ogDescription)
		also.picture = cmp.Or(ogImage, cardImage)
		return title, description, also
	}
	for {
		switch tokens.Next() {
		case html.ErrorToken:
			return finish()
		case html.StartTagToken, html.SelfClosingTagToken:
			name, hasAttr := tokens.TagName()
			switch string(name) {
			case "body":
				return finish()
			case "title":
				inTitle = true
			case "link":
				if hasAttr && also.feed == "" {
					also.feed = feedLink(tokens)
				}
			case "meta":
				if !hasAttr {
					continue
				}
				key, content := metaPair(tokens)
				switch key {
				case "description":
					if description == "" {
						description = content
					}
				case "og:description", "twitter:description":
					if ogDescription == "" {
						ogDescription = content
					}
				case "og:title", "twitter:title":
					if ogTitle == "" {
						ogTitle = content
					}
				case "og:image", "og:image:url", "og:image:secure_url":
					ogImage = cmp.Or(ogImage, strings.TrimSpace(content))
				case "twitter:image", "twitter:image:src":
					cardImage = cmp.Or(cardImage, strings.TrimSpace(content))
				}
			}
		case html.EndTagToken:
			name, _ := tokens.TagName()
			switch string(name) {
			case "title":
				inTitle = false
			case "head":
				return finish()
			}
		case html.TextToken:
			if inTitle && titleText.Len() < 4*MaxTextRunes {
				titleText.Write(tokens.Text())
			}
		}
	}
}

func pickHead(title, ogTitle, description, ogDescription string) (string, string) {
	if strings.TrimSpace(title) == "" {
		title = ogTitle
	}
	if strings.TrimSpace(description) == "" {
		description = ogDescription
	}
	return html.UnescapeString(strings.TrimSpace(title)), html.UnescapeString(strings.TrimSpace(description))
}

// metaPair reads a <meta> tag's name (or property) and content.
func metaPair(tokens *html.Tokenizer) (key, content string) {
	for {
		name, value, more := tokens.TagAttr()
		switch strings.ToLower(string(name)) {
		case "name", "property":
			key = strings.ToLower(strings.TrimSpace(string(value)))
		case "content":
			content = string(value)
		}
		if !more {
			return key, content
		}
	}
}

// markdownTitle is a Markdown document's first heading, from its first few
// lines only.
func markdownTitle(body io.Reader) string {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 4096), 16<<10)
	for line := 0; line < 20 && scanner.Scan(); line++ {
		text := bytes.TrimSpace(scanner.Bytes())
		if heading, ok := bytes.CutPrefix(text, []byte("# ")); ok {
			return string(heading)
		}
	}
	return ""
}

// kindFromPath calls an address ending in .pdf a document before anything is
// fetched, so a document that cannot be reached is still known as one.
func kindFromPath(target *url.URL) Kind {
	if target != nil && strings.EqualFold(path.Ext(target.Path), ".pdf") {
		return KindDocument
	}
	return KindPage
}

// documentTitle names a document by the last segment of its address.
func documentTitle(target *url.URL) string {
	if target == nil {
		return ""
	}
	segment, err := url.PathUnescape(path.Base(target.Path))
	if err != nil || segment == "/" || segment == "." {
		return ""
	}
	return segment
}
