package savedlinkshttp

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/linkcontext"
	"github.com/johnjallday/ori-agent/internal/publicread"
	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

// Fill in details: the one place where Ori contacts a saved address. A person's
// press on one link is one read of it. The answer goes to the page they pressed
// it on, and is neither stored nor logged here.

// details is all the page is told. Address is set only when the link led on to
// Google Maps, because the long form carries the place's name.
type details struct {
	Host    string `json:"host"`
	Title   string `json:"title"`
	Address string `json:"address,omitempty"`
	Problem string `json:"problem,omitempty"`
}

// Why a read gave nothing, beside the reader's own reasons.
const (
	problemSignIn  = "sign_in"  // it wants a sign-in or an agreement first
	problemNoTitle = "no_title" // no title, or one that only names the site
	problemTooFar  = "too_far"  // more redirects than the reader follows
)

// savedDetails reads the owner's stored link. The request only names its id.
func (h *Handler) savedDetails(w http.ResponseWriter, r *http.Request) {
	var address string
	h.change(w, r, nil, func(owner string) (err error) {
		address, err = h.store.Destination(r.Context(), owner, r.PathValue("id"))
		return err
	})
	h.read(w, r, address)
}

// draftDetails reads a link that is being saved, before it is.
func (h *Handler) draftDetails(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL string `json:"url"`
	}
	var address string
	h.change(w, r, &in, func(string) error {
		_, err := savedlinks.CheckAddress(in.URL)
		if err == nil {
			address = in.URL
		}
		return err
	})
	h.read(w, r, address)
}

// read makes the one read. The address has passed CheckAddress; an empty one
// was refused and answered already. The reset fence is not held meanwhile:
// nothing is written.
func (h *Handler) read(w http.ResponseWriter, r *http.Request, address string) {
	if address == "" {
		return
	}
	target, err := url.Parse(address)
	if err == nil {
		// The reader applies this to every hop but the first.
		_, err = publicread.ValidateURL(address)
	}
	if err != nil {
		reply(w, http.StatusUnprocessableEntity, "unreadable_address", nil)
		return
	}
	if h.pages == nil {
		fail(w, savedlinks.ErrUnavailable, nil)
		return
	}
	page, err := h.pages.Fetch(r.Context(), target)
	if err != nil {
		page = linkcontext.Page{URL: address, Stop: linkcontext.PageBlocked}
		if errors.Is(err, linkcontext.ErrPageHops) {
			page.Stop = problemTooFar
		}
	}
	_ = orihttp.RespondJSON(w, http.StatusOK, found(target, page))
}

// found keeps what the page may be told of a read.
func found(asked *url.URL, page linkcontext.Page) details {
	reached := page.URL
	// A blocked address is not named as the site that failed: it is where the
	// link led, and Ori never contacted it.
	if page.StoppedAt != "" && page.Stop != linkcontext.PageBlocked {
		reached = page.StoppedAt
	}
	final, err := url.Parse(reached)
	if err != nil {
		final = asked
	}
	host, err := savedlinks.CheckAddress(final.Scheme + "://" + final.Host + "/")
	if err != nil {
		host, _ = savedlinks.CheckAddress(asked.Scheme + "://" + asked.Host + "/")
		return details{Host: host, Problem: string(linkcontext.PageBlocked)}
	}
	out := details{Host: host}
	moved := final.String() != asked.String()
	switch {
	case moved && isMaps(host, final.Path):
		// The page offers it only as an address that Ori would keep.
		if _, err := savedlinks.CheckAddress(final.String()); err == nil {
			out.Address = final.String()
		}
	case asksFirst(asked, final, page.Title):
		out.Problem = problemSignIn
		return out
	}
	switch {
	case page.Stop != "":
		out.Problem = string(page.Stop)
	case !page.Readable || page.Title == "" || garbled(page.Title) || onlyNamesSite(page.Title, host, final.Path):
		out.Problem = problemNoTitle
	default:
		out.Title = page.Title
	}
	return out
}

// mapsHost is MAPS_HOST in maps-links.js. Here it only decides whether a long
// address is passed on; which name it carries is decided there, once.
var mapsHost = regexp.MustCompile(`^(?:www\.|maps\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$`)

func isMaps(host, path string) bool {
	return mapsHost.MatchString(host) &&
		(strings.HasPrefix(host, "maps.") || path == "/maps" || strings.HasPrefix(path, "/maps/"))
}

var (
	signInHosts = []string{"accounts", "auth", "consent", "login", "signin", "sso"}
	signInParts = []string{"authwall", "consent", "log-in", "login", "login.php", "sign-in", "sign_in", "signin", "sso"}
	signInTitle = regexp.MustCompile(`(?i)^(?:log ?in|sign ?in)(?:\s*[|•·–—-].*)?$`)
)

// asksFirst recognizes a page put before the one that was asked for. Where a
// link led is the evidence, not what the person asked for themselves; a title
// counts only when it says nothing else.
func asksFirst(asked, final *url.URL, title string) bool {
	return signInTitle.MatchString(title) || signInAddress(final) && !signInAddress(asked)
}

func signInAddress(address *url.URL) bool {
	first, _, _ := strings.Cut(strings.ToLower(address.Hostname()), ".")
	return slices.Contains(signInHosts, first) ||
		slices.ContainsFunc(strings.Split(strings.ToLower(address.Path), "/"), func(part string) bool {
			return slices.Contains(signInParts, part)
		})
}

// garbled reports a title with bytes that were not UTF-8. The reader decodes no
// other encoding, so such a title is not worth offering.
func garbled(title string) bool {
	return strings.ContainsRune(title, unicode.ReplacementChar)
}

// onlyNamesSite reports a title that says where the page is and not what it is:
// “Instagram” on www.instagram.com, or “Google Maps”.
func onlyNamesSite(title, host, path string) bool {
	name := lettersOf(title)
	if isMaps(host, path) && strings.HasPrefix(name, "google") {
		return true
	}
	host = strings.TrimPrefix(host, "www.")
	return name == "" || name == lettersOf(host) || slices.Contains(strings.Split(lettersAndDots(host), "."), name)
}

func lettersOf(text string) string {
	return strings.ReplaceAll(lettersAndDots(strings.ReplaceAll(text, ".", "")), ".", "")
}

func lettersAndDots(text string) string {
	return strings.Map(func(r rune) rune {
		if r == '.' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) {
			return r
		}
		return -1
	}, cases.Fold().String(norm.NFKC.String(text)))
}
