package savedlinkshttp

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/picture"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

// A picture on a tile. One press on Fill in details in Saved reads the page once
// and fetches the one picture its head names. What was found waits in the page
// that asked, not here. Keep sends it back, and only then is a copy stored,
// which the store makes itself. Tiles get that copy from Ori, never from a site.

// Pages reads a page for Fill in details, with or without its picture, and a
// page that was handed over, with the feed it names.
type Pages interface {
	linkcontext.PageFetcher
	FetchHanded(ctx context.Context, target *url.URL) (linkcontext.Handed, error)
	FetchFeed(ctx context.Context, page linkcontext.Handed) linkcontext.Feed
	FetchWithPicture(ctx context.Context, target *url.URL) (linkcontext.Page, string, error)
	FetchPicture(ctx context.Context, address string) linkcontext.Picture
}

// pressTime holds both requests of a press and the decoding together, inside the
// 15 seconds the page waits for the answer.
const pressTime = 12 * time.Second

// maxKeep is the largest body of Keep: a tile's copy in base64, and its version.
const maxKeep = 256 << 10

// preview is a found picture that nothing has kept yet, or why there is none.
type preview struct {
	Host    string `json:"host,omitempty"` // the site it came from
	Data    []byte `json:"data,omitempty"` // Ori's own small JPEG of it
	Same    bool   `json:"same,omitempty"` // the save has this picture already
	Problem string `json:"problem,omitempty"`
}

// Why a page gave no picture, beside the reader's own reasons.
const (
	pictureNone     = "none"     // the page names none
	pictureUnusable = "unusable" // not a kind of picture Ori keeps
)

func (h *Handler) readWithPicture(w http.ResponseWriter, r *http.Request, owner, address string) {
	target := h.target(w, address)
	if target == nil {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pressTime)
	defer cancel()
	page, named, err := h.pages.FetchWithPicture(ctx, target)
	out := found(target, stopped(page, err, address))
	// A page that was refused, or stood before the one asked for, has no picture
	// of this save.
	if out.Problem == "" || out.Problem == problemNoTitle {
		out.Picture = h.preview(ctx, named)
		if out.Picture.Data != nil && h.store.HasPicture(ctx, owner, r.PathValue("id"), out.Picture.Data) {
			out.Picture = &preview{Host: out.Picture.Host, Same: true}
		}
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, out)
}

// preview fetches the picture a page named and makes the small copy of it. Its
// address goes no further than this.
func (h *Handler) preview(ctx context.Context, address string) *preview {
	if address == "" {
		return &preview{Problem: pictureNone}
	}
	got := h.pages.FetchPicture(ctx, address)
	if got.Stop != "" {
		return &preview{Problem: string(got.Stop)}
	}
	host, err := savedlinks.CheckAddress(got.URL.Scheme + "://" + got.URL.Host + "/")
	if err != nil {
		return &preview{Problem: string(linkcontext.PageBlocked)}
	}
	small, err := picture.Tile(ctx, got.Data)
	switch {
	case err == nil:
		return &preview{Host: host, Data: small}
	case errors.Is(err, picture.ErrTooLarge):
		return &preview{Problem: string(linkcontext.PageTooLarge)}
	case ctx.Err() != nil:
		return &preview{Problem: string(linkcontext.PageTimedOut)}
	}
	return &preview{Problem: pictureUnusable}
}

func (h *Handler) keepPicture(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Data     []byte `json:"data"`
		Expected string `json:"expected"`
	}
	h.changeUpTo(maxKeep, w, r, &in, func(owner string) error {
		item, err := h.store.KeepPicture(r.Context(), owner, r.PathValue("id"), in.Data, in.Expected)
		if errors.Is(err, savedlinks.ErrChanged) {
			fail(w, err, &item)
			return nil
		}
		return respondItem(w, item, err)
	})
}

func (h *Handler) takeOffPicture(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		item, err := h.store.TakeOffPicture(r.Context(), owner, r.PathValue("id"))
		return respondItem(w, item, err)
	})
}

// showPicture serves a kept copy to its owner, by the save's id.
func (h *Handler) showPicture(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r, false)
	if !ok {
		return
	}
	data, err := h.store.Picture(r.Context(), owner, r.PathValue("id"))
	if err != nil {
		fail(w, err, nil)
		return
	}
	w.Header().Set("Content-Type", picture.MimeType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data) // #nosec G705 -- a JPEG that Ori encoded itself, checked against its hash
}
