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
	// pictureHeadMaxBytes is the ceiling of a head that is read for its picture
	// too. A YouTube page names its title and picture some 830 KB into its head.
	pictureHeadMaxBytes = 2 << 20
)

// PageTooLarge stops only the fetch of a picture.
const PageTooLarge PageStop = "too_large"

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
	page, picture, err := p.read(ctx, target, pictureHeadMaxBytes)
	if err != nil || picture == "" {
		return page, "", err
	}
	// Some sites escape their address twice.
	picture = strings.ReplaceAll(picture, "&amp;", "&")
	base, err := url.Parse(page.URL)
	if err != nil {
		return page, picture, nil
	}
	resolved, err := base.Parse(picture)
	if err != nil {
		return page, picture, nil
	}
	return page, resolved.String(), nil
}

// FetchPicture makes one request for a picture a page named, with no retry. The
// address and every redirect pass the check a page's redirects pass.
func (p *HTTPPages) FetchPicture(ctx context.Context, address string) Picture {
	if _, err := publicread.ValidateURL(address); err != nil {
		return Picture{Stop: PageBlocked}
	}
	if p == nil || p.client == nil {
		return Picture{Stop: PageUnreachable}
	}
	ctx, cancel := context.WithTimeout(ctx, pictureTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return Picture{Stop: PageBlocked}
	}
	req.Header.Set("User-Agent", pageUserAgent)
	req.Header.Set("Accept", pictureAccept)
	resp, err := p.client.Do(req)
	if err != nil {
		if errors.Is(err, ErrPageRedirect) && !errors.Is(err, ErrPageHops) {
			return Picture{Stop: PageBlocked}
		}
		return Picture{Stop: stopFor(err)}
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return Picture{Stop: PageRefused}
	}
	if resp.ContentLength > PictureMaxBytes {
		return Picture{Stop: PageTooLarge}
	}
	// Whatever length was declared, no more than this is read.
	data, err := io.ReadAll(io.LimitReader(resp.Body, PictureMaxBytes+1))
	switch {
	case err != nil:
		return Picture{Stop: stopFor(err)}
	case len(data) > PictureMaxBytes:
		return Picture{Stop: PageTooLarge}
	}
	return Picture{Data: data, URL: resp.Request.URL}
}
