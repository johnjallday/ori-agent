package filesearch

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderagent"
)

// A collection reuses the Manager's saved group. Unlike a Filing review, its
// members are opaque references across separate folder grants. Neither paths
// nor text are saved with a view or handed to another workspace.
type LibraryView struct {
	folderagent.DocumentGroup
	Revision string `json:"revision,omitempty"`
	Target   string `json:"target,omitempty"`
}
type LibraryDestination struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}
type LibraryReference struct {
	Name string `json:"name"`
	Slug string `json:"slug"`
}
type savedView struct {
	LibraryView
	Library string
}
type LibraryEdit struct {
	ID       string   `json:"id,omitempty"`
	Revision string   `json:"revision,omitempty"`
	Title    string   `json:"title"`
	Members  []string `json:"members"`
	Target   string   `json:"target,omitempty"`
}

var versionWord = regexp.MustCompile(`(?i)\b(unsigned|signed|draft|final|revised|revision|rev|v[0-9]+)\b`)
var documentCategory = regexp.MustCompile(`(?i)\b(invoice|receipt|agreement|contract|statement|letter|report)s?\b`)

// A filename or the beginning of a permitted passage can support a suggestion.
// A word in a filename is not proof of a signature or of chronology.
func describeLibraryFile(d libraryFile, preference string) (category, edition, related string) {
	name := strings.TrimSuffix(filepath.Base(d.Path), filepath.Ext(d.Path))
	text := name
	if len(d.Text) > 0 {
		text += " " + d.Text[0].Text
	}
	if match := documentCategory.FindStringSubmatch(text); len(match) > 1 {
		category = strings.ToLower(match[1])
		if strings.Contains(folded(preference), category) {
			category += " · mentioned in your preference"
		}
	}
	if word := versionWord.FindString(name); word != "" {
		edition = "Filename says “" + word + "”"
	}
	stem := strings.NewReplacer("_", " ", "-", " ").Replace(name)
	stem = strings.Join(strings.Fields(versionWord.ReplaceAllString(stem, "")), " ")
	if len(strings.Fields(stem)) >= 2 && len(stem) <= 80 {
		related = stem
	}
	return
}
func (s *Service) savedViews(ctx context.Context, owner string) ([]savedView, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT saved FROM library_views WHERE owner=? ORDER BY rowid`, owner)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer func() { _ = rows.Close() }()
	var views []savedView
	for rows.Next() {
		var data string
		var v savedView
		if rows.Scan(&data) != nil || json.Unmarshal([]byte(data), &v) != nil {
			return nil, ErrUnavailable
		}
		views = append(views, v)
	}
	if rows.Err() != nil {
		return nil, ErrUnavailable
	}
	return views, nil
}
func (s *Service) libraryShelves(ctx context.Context, owner, lead string, r LibraryRequest) (LibraryResult, error) {
	var out LibraryResult
	// Workspace navigation checks for shortcuts. A workspace without one
	// should not cause us to load all the other workspaces or any index.
	var refs []savedView
	if r.Action == "references" {
		views, err := s.savedViews(ctx, owner)
		if err != nil {
			return out, err
		}
		for _, v := range views {
			if v.Target == r.Workspace {
				refs = append(refs, v)
			}
		}
		if len(refs) == 0 {
			return out, nil
		}
	}
	if s.LibraryDestinations != nil {
		out.Destinations = s.LibraryDestinations(owner)
	}
	eligible := func(id string) bool {
		return slices.ContainsFunc(out.Destinations, func(d LibraryDestination) bool { return d.ID == id })
	}
	if r.Action == "references" {
		if !eligible(r.Workspace) {
			return LibraryResult{}, ErrMissing
		}
		var result LibraryResult
		for _, v := range refs {
			if s.Librarian(ctx, owner, v.Library) == "" {
				continue
			}
			for _, place := range out.Destinations {
				if place.ID == v.Library {
					result.References = append(result.References, LibraryReference{v.Title, place.Slug})
				}
			}
		}
		return result, nil
	}
	if s.LibraryPreference != nil {
		out.Preference = s.LibraryPreference(ctx, owner, r.Workspace, lead)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, err := s.visibleSourcesLocked(ctx, owner)
	if err != nil {
		return LibraryResult{}, err
	}
	live := map[string]bool{}
	for _, v := range ss {
		if v.State == "unavailable" {
			continue
		}
		f, idx, err := s.libraryFolderLocked(ctx, v)
		if err != nil {
			return LibraryResult{}, err
		}
		if f.Epoch == "" {
			continue
		}
		for _, d := range idx.Files {
			if excludedPath(d.Path, f.Exclude) {
				continue
			}
			if _, _, err := libraryRead(v, d, false); err != nil {
				continue
			}
			d.Category, d.Edition, d.Related = describeLibraryFile(d, out.Preference)
			f.Documents = append(f.Documents, d.LibraryDocument)
			live[d.ID] = true
		}
		out.Folders = append(out.Folders, f)
	}
	views, err := s.savedViews(ctx, owner)
	if err != nil {
		return LibraryResult{}, err
	}
	if r.Action == "collect" {
		c := r.View
		if c == nil || len(c.Members) < 1 || len(c.Members) > 64 || !goodName(c.Title) || utf8.RuneCountInString(c.Title) > 80 || strings.TrimSpace(c.Title) == "" || c.Target != "" && (!eligible(c.Target) || c.Target == r.Workspace) {
			return LibraryResult{}, ErrRequest
		}
		for _, id := range c.Members {
			if !live[id] {
				return LibraryResult{}, ErrMissing
			}
			delete(live, id)
		}
		i := slices.IndexFunc(views, func(v savedView) bool { return v.ID == c.ID && v.Library == r.Workspace })
		if c.ID != "" && (i < 0 || views[i].Revision != c.Revision) {
			return LibraryResult{}, ErrMissing
		}
		if c.ID == "" {
			if len(views) >= 128 {
				return LibraryResult{}, ErrLimit
			}
			c.ID = rand.Text()
		}
		v := savedView{Library: r.Workspace, LibraryView: LibraryView{DocumentGroup: folderagent.DocumentGroup{ID: c.ID, Title: strings.TrimSpace(c.Title), Kept: true, Members: slices.Clone(c.Members)}, Revision: rand.Text(), Target: c.Target}}
		data, e := json.Marshal(v)
		if e != nil {
			return LibraryResult{}, ErrRequest
		}
		res, e := s.DB.ExecContext(ctx, `INSERT INTO library_views(owner,id,revision,saved)VALUES(?,?,?,?)
 ON CONFLICT(owner,id) DO UPDATE SET revision=excluded.revision,saved=excluded.saved WHERE library_views.revision=?`, owner, v.ID, v.Revision, string(data), c.Revision)
		if e != nil {
			return LibraryResult{}, ErrUnavailable
		}
		if n, e := res.RowsAffected(); e != nil || n != 1 {
			return LibraryResult{}, ErrMissing
		}
		if i < 0 {
			views = append(views, v)
		} else {
			views[i] = v
		}
	}
	for _, v := range views {
		if v.Library == r.Workspace {
			out.Views = append(out.Views, v.LibraryView)
		}
	}
	return out, nil
}
