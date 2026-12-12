package filesearch

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Filters use an extension (with or without a leading dot) and a half-open
// interval of instants. A missing download/observation cannot match a range.
type Filters struct {
	Type      string     `json:"type,omitempty"`
	Date      string     `json:"date,omitempty"`
	From      *time.Time `json:"from,omitempty"`
	Before    *time.Time `json:"before,omitempty"`
	LocalOnly bool       `json:"local_only,omitempty"`
}

type Request struct {
	Filters
	Term, Location, Cursor string
	Limit                  int
	// nil means personal search. A non-nil empty set is never all workspaces.
	Workspaces map[string]bool
}

var extension = regexp.MustCompile(`^\.?[a-z0-9][a-z0-9_+-]{0,15}$`)

func (q *Request) normalize() error {
	if len(q.Location) > 64 || !utf8.ValidString(q.Term) || len(q.Term) > 512 || utf8.RuneCountInString(q.Term) > 128 || len(q.Cursor) > 128 || q.Limit < 0 || q.Limit > 50 {
		return ErrRequest
	}
	if q.Workspaces != nil && len(q.Workspaces) == 0 {
		return ErrMissing
	}
	if q.Limit == 0 {
		q.Limit = 25
	}
	q.Term = folded(strings.TrimSpace(q.Term))
	if q.Type != "" {
		q.Type = folded(q.Type)
		if !extension.MatchString(q.Type) {
			return ErrRequest
		}
		q.Type = "." + strings.TrimPrefix(q.Type, ".")
	}
	switch q.Date {
	case "":
		q.Date = "modified"
	case "modified", "downloaded", "first_seen":
	default:
		return ErrRequest
	}
	for _, t := range []*time.Time{q.From, q.Before} {
		if t != nil && !time.Unix(0, t.UnixNano()).Equal(*t) {
			return ErrRequest
		}
	}
	if q.From != nil && q.Before != nil && !q.From.Before(*q.Before) {
		return ErrRequest
	}
	return nil
}

func nanos(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UnixNano()
}

func jsonText(v any) string { data, _ := json.Marshal(v); return string(data) }

func (s *Service) Query(ctx context.Context, owner, term, cursor string, limit int) (Page, error) {
	return s.QueryLocation(ctx, owner, term, "", cursor, limit)
}

func (s *Service) QueryLocation(ctx context.Context, owner, term, location, cursor string, limit int) (Page, error) {
	return s.Search(ctx, owner, Request{Term: term, Location: location, Cursor: cursor, Limit: limit})
}

func (s *Service) QueryWorkspaces(ctx context.Context, owner, term, cursor string, limit int, ids map[string]bool) (Page, error) {
	if len(ids) == 0 {
		return Page{}, ErrMissing
	}
	return s.Search(ctx, owner, Request{Term: term, Cursor: cursor, Limit: limit, Workspaces: ids})
}

type sortKey struct {
	rank         int
	negativeTime int64
	id           string
}

// Only a digest of the request and a bounded set of hints live between
// pages. A cursor carries neither a filename nor any reusable authority.
type lookup struct {
	owner, next string
	signature   [32]byte
	ids         []string
	fence       int64
	after       sortKey
	expires     time.Time
	hints       []candidate
}

func (s *Service) forgetLocked(id string) {
	for owner, p := range s.shares {
		if p.request.Source == id || time.Now().After(p.expires) {
			delete(s.shares, owner)
		}
	}
	s.lookups = slices.DeleteFunc(s.lookups, func(v lookup) bool { return slices.Contains(v.ids, id) || time.Now().After(v.expires) })
}

func (s *Service) scopeLocked(ctx context.Context, owner string, q Request) (Page, lookup, error) {
	page := Page{Hits: []Hit{}, Sources: []Source{}, Capabilities: s.Capabilities()}
	view := lookup{owner: owner}
	ss, err := s.visibleSourcesLocked(ctx, owner)
	if err != nil {
		return Page{}, lookup{}, err
	}
	q.Cursor = ""
	h := sha256.New()
	_, _ = h.Write([]byte(jsonText(q)))
	found := q.Location == ""
	for _, v := range ss {
		if q.Workspaces != nil && (v.Workspace == nil || !q.Workspaces[v.Workspace.ID]) {
			continue
		}
		page.Sources = append(page.Sources, v)
		if q.Location != "" && q.Location != v.ID {
			continue
		}
		found = true
		switch v.State {
		case "ready", "partial", "mapping", "interrupted", "queued", "offline":
			view.ids = append(view.ids, v.ID)
			_, _ = fmt.Fprintf(h, ":%s:%d:%t:%s", v.ID, v.Generation, v.State == "offline", jsonText(v.Workspace))
		}
	}
	if !found {
		return Page{}, lookup{}, ErrMissing
	}
	copy(view.signature[:], h.Sum(nil))
	return page, view, nil
}

func (s *Service) Search(ctx context.Context, owner string, q Request) (Page, error) {
	if err := q.normalize(); err != nil {
		return Page{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	page, view, err := s.scopeLocked(ctx, owner, q)
	if err != nil {
		return Page{}, err
	}
	s.forgetLocked("")
	var after = sortKey{rank: -1}
	if q.Cursor != "" {
		i := slices.IndexFunc(s.lookups, func(v lookup) bool { return v.next == q.Cursor && v.owner == owner && v.signature == view.signature })
		if i < 0 {
			return Page{}, ErrMissing
		}
		view = s.lookups[i]
		s.lookups = slices.Delete(s.lookups, i, i+1)
		after, view.next = view.after, ""
		if !view.stillVerified(page.Sources) {
			return Page{}, ErrMissing
		}
	} else {
		if len(view.ids) == 0 {
			return page, nil
		}
		if s.Native != nil && !q.LocalOnly && q.Term != "" {
			roots := make([]string, 0, len(view.ids))
			for _, v := range page.Sources {
				if v.State != "offline" && slices.Contains(view.ids, v.ID) {
					roots = append(roots, v.root)
				}
			}
			s.mu.Unlock()
			paths := s.nativePaths(ctx, roots, q.Term)
			s.mu.Lock()
			// The owner may have removed or unlinked a folder while native
			// search was gathering. Rebuild scope before observing any hint.
			previous := view.signature
			page, view, err = s.scopeLocked(ctx, owner, q)
			if err != nil || previous != view.signature {
				return Page{}, ErrMissing
			}
			if err = s.verifyHints(ctx, &view, page.Sources, paths, q.Term); err != nil {
				return Page{}, err
			}
		}
		if err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(MAX(rowid),0) FROM filename_entries`).Scan(&view.fence); err != nil {
			return Page{}, ErrUnavailable
		}
		view.expires = time.Now().Add(5 * time.Minute)
	}
	if err := s.rankedLocked(ctx, q, &view, after, &page); err != nil {
		return Page{}, err
	}
	if view.next != "" || len(view.hints) > 0 {
		if len(s.lookups) >= 16 {
			s.lookups = slices.Delete(s.lookups, 0, 1)
		}
		s.lookups = append(s.lookups, view)
	}
	return page, nil
}
