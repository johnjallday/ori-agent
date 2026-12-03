// Package pathselection owns opaque, expiring references to folders the server
// has accepted as a selection: a path returned by a trusted native picker, or a
// path the user typed that passed the server's typed-path check
// (internal/folderpath) on a request from Ori's own page. Feature APIs accept
// the token rather than a browser-supplied path, so typed consumers can
// revalidate the exact selection.
package pathselection

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const DefaultTTL = 30 * time.Minute

var ErrUnavailable = errors.New("trusted path selection is unavailable")

type record struct {
	path      string
	scope     string
	folder    os.FileInfo // non-nil only for an operation-bound read-only link
	expiresAt time.Time
}

type Store struct {
	mu      sync.Mutex
	now     func() time.Time
	ttl     time.Duration
	records map[string]record
}

func NewStore() *Store {
	return &Store{now: func() time.Time { return time.Now().UTC() }, ttl: DefaultTTL, records: make(map[string]record)}
}

// Issue is called only with a path the server accepted: one returned by Ori's
// native picker, or a typed path that passed the typed-path check. The path is
// retained in process memory and never embedded in the opaque token.
func (s *Store) Issue(path string) (string, error) {
	return s.issue(path, "", nil)
}

// IssueFor binds a native selection to one server-known consumer scope, such
// as a workspace ID. Existing unscoped consumers keep using Issue.
func (s *Store) IssueFor(path, scope string) (string, error) {
	return s.issue(path, strings.TrimSpace(scope), nil)
}

// IssueForCreation holds the selected directory identity until Create. It is
// deliberately a different token kind, even if a workspace ID equals opID.
func (s *Store) IssueForCreation(path, opID string) (string, error) {
	if opID == "" || !filepath.IsAbs(path) {
		return "", ErrUnavailable
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", ErrUnavailable
	}
	info, err := os.Stat(path) // #nosec G304 G703 -- metadata only, on the server-accepted selection
	if err != nil || !info.IsDir() {
		return "", ErrUnavailable
	}
	return s.issue(path, opID, info)
}

func (s *Store) issue(path, scope string, folder os.FileInfo) (string, error) {
	if s == nil {
		return "", ErrUnavailable
	}
	path = filepath.Clean(strings.TrimSpace(path))
	if !filepath.IsAbs(path) {
		return "", ErrUnavailable
	}
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", ErrUnavailable
	}
	token := base64.RawURLEncoding.EncodeToString(bytes)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for key, candidate := range s.records {
		if !candidate.expiresAt.After(now) {
			delete(s.records, key)
		}
	}
	s.records[token] = record{path: path, scope: scope, folder: folder, expiresAt: now.Add(s.ttl)}
	return token, nil
}

// Resolve returns only an unscoped picker selection while it remains live.
// A consumer-scoped token must never be downgraded through this legacy path.
// Tokens are reusable across review and commit; the durable review receipt
// provides single-use commit consent.
func (s *Store) Resolve(token string) (string, error) {
	return s.resolve(token, "", false)
}

// ResolveFor requires the scope recorded by IssueFor. An unscoped token cannot
// be upgraded into a workspace-scoped folder grant.
func (s *Store) ResolveFor(token, scope string) (string, error) {
	if strings.TrimSpace(scope) == "" {
		return "", ErrUnavailable
	}
	return s.resolve(token, strings.TrimSpace(scope), false)
}

func (s *Store) ResolveForCreation(token, opID string) (string, error) {
	return s.resolve(token, opID, true)
}

func (s *Store) resolve(token, scope string, creation bool) (string, error) {
	if s == nil {
		return "", ErrUnavailable
	}
	token = strings.TrimSpace(token)
	s.mu.Lock()
	candidate, ok := s.records[token]
	if !ok || !candidate.expiresAt.After(s.now()) {
		delete(s.records, token)
		s.mu.Unlock()
		return "", ErrUnavailable
	}
	s.mu.Unlock()
	if (candidate.folder != nil) != creation || candidate.scope != scope {
		return "", ErrUnavailable
	}
	if creation {
		info, err := os.Stat(candidate.path) // #nosec G304 G703 -- revalidate the retained directory, do not enumerate it
		resolved, resolveErr := filepath.EvalSymlinks(candidate.path)
		if err != nil || resolveErr != nil || resolved != candidate.path || !os.SameFile(info, candidate.folder) {
			return "", ErrUnavailable
		}
	}
	return candidate.path, nil
}
