package savedlinkshttp

import (
	"context"
	"errors"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

// A page the person hands over as theirs. One press reads the page's head once
// and, when it names a feed, that feed once, and lists what was posted. The
// answer waits in the page that asked: nothing is stored or logged here, and the
// feed's address goes no further than the reader. Keep sends back what was
// ticked, asks no site for anything, and is the only write.

// posted is what one press gave. ReadAt goes back with Keep.
type posted struct {
	Host    string `json:"host"`
	Title   string `json:"title,omitempty"`   // the page's own, for keeping it as one link
	Problem string `json:"problem,omitempty"` // why the page itself gave nothing
	ReadAt  string `json:"read_at"`
	// Feed is set when the page was read, and named a feed or is one.
	Feed *postedFeed `json:"feed,omitempty"`
}

type postedFeed struct {
	Host    string        `json:"host,omitempty"`
	Problem string        `json:"problem,omitempty"`
	Entries []postedEntry `json:"entries"`
	// Unusable counts the entries without a link that Ori would keep, and More
	// says that there are entries past these.
	Unusable int  `json:"unusable"`
	More     bool `json:"more"`
}

type postedEntry struct {
	URL   string `json:"url"`
	Host  string `json:"host"`
	Title string `json:"title"`
	Date  string `json:"date"` // a day, as the feed has it, or ""
	Saved bool   `json:"saved"`
}

const (
	problemNoFeed = "no_feed" // the page names no feed that Ori reads
	feedEmpty     = "empty"
)

// maxKeepPage is the largest body of Keep: a hundred addresses of 8,000 bytes,
// each with its name, and room for what JSON escapes.
const maxKeepPage = 2 << 20

func (h *Handler) registerPages(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/saved-pages/read", h.readPage)
	mux.HandleFunc("POST /api/saved-pages/{id}/read", h.readPageAgain)
	mux.HandleFunc("POST /api/saved-pages", h.keepPage)
	mux.HandleFunc("DELETE /api/saved-pages/{id}", h.forgetPage)
}

// readPage reads a page that may not be on the list yet.
func (h *Handler) readPage(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL string `json:"url"`
	}
	var asking, address string
	h.change(w, r, &in, func(owner string) error {
		_, err := savedlinks.CheckAddress(in.URL)
		if err == nil {
			asking, address = owner, in.URL
		}
		return err
	})
	h.readPosted(w, r, asking, address)
}

// readPageAgain reads a page on the owner's list. The request only names its id.
func (h *Handler) readPageAgain(w http.ResponseWriter, r *http.Request) {
	var asking, address string
	h.change(w, r, nil, func(owner string) (err error) {
		asking = owner
		address, err = h.store.PageAddress(r.Context(), owner, r.PathValue("id"))
		return err
	})
	h.readPosted(w, r, asking, address)
}

// readPosted makes the one read of the page and the one of its feed. The address
// has passed CheckAddress; an empty one was refused and answered already.
func (h *Handler) readPosted(w http.ResponseWriter, r *http.Request, owner, address string) {
	target := h.target(w, address)
	if target == nil {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), pressTime)
	defer cancel()
	handed, err := h.pages.FetchHanded(ctx, target)
	page := found(target, stopped(handed.Page, err, address))
	out := posted{Host: page.Host, Title: page.Title, Problem: page.Problem, ReadAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if out.Problem == problemNoTitle {
		out.Problem = "" // it was read, and a list needs no title
	}
	switch {
	case out.Problem != "":
		// Refused, or not the page that was asked for.
	case handed.Own != nil:
		out.Feed, err = h.postedIn(r.Context(), owner, *handed.Own)
	case handed.NamesFeed():
		out.Feed, err = h.postedIn(r.Context(), owner, h.pages.FetchFeed(ctx, handed))
	default:
		out.Problem = problemNoFeed
	}
	if out.Feed != nil && err != nil {
		fail(w, savedlinks.ErrUnavailable, nil)
		return
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, out)
}

// postedIn is what the page is told of a feed: each link once, under the first
// name it has, in the feed's order.
func (h *Handler) postedIn(ctx context.Context, owner string, feed linkcontext.Feed) (*postedFeed, error) {
	out := &postedFeed{Problem: string(feed.Stop), More: feed.More, Entries: []postedEntry{}}
	if feed.Stop != "" {
		return out, nil
	}
	if feed.URL != nil {
		out.Host, _ = savedlinks.CheckAddress(feed.URL.Scheme + "://" + feed.URL.Host + "/")
	}
	if len(feed.Entries) == 0 {
		out.Problem = feedEmpty
		return out, nil
	}
	seen := map[string]bool{}
	var usable []postedEntry
	var addresses []string
	for _, entry := range feed.Entries {
		host, err := savedlinks.CheckAddress(entry.Link)
		if err != nil {
			out.Unusable++
			continue
		}
		if seen[entry.Link] {
			continue
		}
		seen[entry.Link] = true
		addresses = append(addresses, entry.Link)
		usable = append(usable, postedEntry{URL: entry.Link, Host: host, Title: entry.Title, Date: entry.Date})
	}
	saved, err := h.store.SavedAmong(ctx, owner, addresses)
	if err != nil {
		return out, err
	}
	// Only what can be ticked counts against the most that one press keeps, so
	// Read again reaches past what was kept before.
	offered := 0
	for _, entry := range usable {
		if entry.Saved = saved[entry.URL]; !entry.Saved {
			if offered == savedlinks.MaxKeep {
				out.More = true
				break
			}
			offered++
		}
		out.Entries = append(out.Entries, entry)
	}
	return out, nil
}

// keepPage writes what was ticked. It contacts nothing.
func (h *Handler) keepPage(w http.ResponseWriter, r *http.Request) {
	var in savedlinks.Keep
	h.changeUpTo(maxKeepPage, w, r, &in, func(owner string) error {
		library, made, err := h.store.KeepPage(r.Context(), owner, in)
		return respondKept(w, library, made, err)
	})
}

// respondKept answers a Keep: the whole library, or how many would have fit.
func respondKept(w http.ResponseWriter, library savedlinks.Library, made int, err error) error {
	var full *savedlinks.RoomError
	if errors.As(err, &full) {
		_ = orihttp.RespondJSON(w, http.StatusConflict, map[string]any{"error": "limit", "room": full.Room})
		return nil
	}
	if err != nil {
		return err
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, struct {
		savedlinks.Library
		Made int `json:"made"`
	}{library, made})
	return nil
}

func (h *Handler) forgetPage(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, nil, func(owner string) error {
		if err := h.store.ForgetPage(r.Context(), owner, r.PathValue("id")); err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	})
}
