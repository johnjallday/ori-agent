package linkcontext

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/publicread"
)

// The preview picture a page names, for Fill in details in Saved. Add link and
// every other reader of a page use Fetch, which says nothing of a picture.

const (
	// PictureMaxBytes is the most that is read of a picture.
	PictureMaxBytes = 5 << 20
	pictureTimeout  = 8 * time.Second
	pictureAccept   = "image/jpeg,image/png,image/webp,image/gif"
	// longHeadMaxBytes is the ceiling of a head that is read for its picture or
	// its feed too. A YouTube page names its title and picture some 830 KB into
	// its head.
	longHeadMaxBytes = 2 << 20
)

// Why the second request of a press gave nothing, beside a page's own reasons.
const (
	PageTooLarge PageStop = "too_large"
	PageTooFar   PageStop = "too_far" // more redirects than the reader follows
)

// Picture is what one fetch of a picture gave: the bytes as they arrived, which
// are untrusted, and where they came from. Stop says why there are none.
type Picture struct {
	Data []byte
	URL  *url.URL
	Stop PageStop
}

// FetchWithPicture is Fetch, and also gives the address of the preview picture
// the page's head names, or "". It is the same single read. The address is what
// a site sent: FetchPicture checks it.
func (p *HTTPPages) FetchWithPicture(ctx context.Context, target *url.URL) (Page, string, error) {
	page, also, err := p.read(ctx, target, longHeadMaxBytes, false)
	if err != nil {
		return page, "", err
	}
	return page, namedAddress(page, also.picture), nil
}

// namedAddress is an address that a page's head names, against where the read
// ended.
func namedAddress(page Page, named string) string {
	if named == "" {
		return ""
	}
	// Some sites escape their address twice.
	named = strings.ReplaceAll(named, "&amp;", "&")
	base, err := url.Parse(page.URL)
	if err != nil {
		return named
	}
	resolved, err := base.Parse(named)
	if err != nil {
		return named
	}
	return resolved.String()
}

// FetchPicture makes one request for a picture a page named, with no retry. The
// address and every redirect pass the check a page's redirects pass.
func (p *HTTPPages) FetchPicture(ctx context.Context, address string) Picture {
	data, from, stop := p.fetchNamed(ctx, address, pictureAccept, pictureTimeout, PictureMaxBytes)
	if stop == PageTooFar {
		stop = PageUnreachable // Fill in details has one word for both
	}
	return Picture{Data: data, URL: from, Stop: stop}
}

// fetchNamed is the one request for an address that a site sent. Stop says why
// it gave nothing.
func (p *HTTPPages) fetchNamed(ctx context.Context, address, accept string, limit time.Duration, maxBytes int64) (data []byte, from *url.URL, stop PageStop) {
	if _, err := publicread.ValidateURL(address); err != nil {
		return nil, nil, PageBlocked
	}
	if p == nil || p.client == nil {
		return nil, nil, PageUnreachable
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, nil, PageBlocked
	}
	req.Header.Set("User-Agent", pageUserAgent)
	req.Header.Set("Accept", accept)
	resp, err := p.client.Do(req)
	switch {
	case errors.Is(err, ErrPageHops):
		return nil, nil, PageTooFar
	case errors.Is(err, ErrPageRedirect):
		return nil, nil, PageBlocked
	case err != nil:
		return nil, nil, stopFor(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, nil, PageRefused
	}
	if resp.ContentLength > maxBytes {
		return nil, nil, PageTooLarge
	}
	if data, stop = readUpTo(resp.Body, maxBytes); stop != "" {
		return nil, nil, stop
	}
	return data, resp.Request.URL, ""
}

// readUpTo reads all of a body or none. Whatever length was declared, no more
// than the limit is read.
func readUpTo(body io.Reader, maxBytes int64) ([]byte, PageStop) {
	data, err := io.ReadAll(io.LimitReader(body, maxBytes+1))
	switch {
	case err != nil:
		return nil, stopFor(err)
	case int64(len(data)) > maxBytes:
		return nil, PageTooLarge
	}
	return data, ""
}
