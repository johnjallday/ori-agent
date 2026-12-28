package filesearch

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// TagScope comes from the live Documents seat. Neither a path nor a browser
// token grants access. Different Files surfaces share the physical root.
type TagScope struct {
	Root                                                 AwayRoot
	Reference, Instance, Manager, Workspace, ReadBinding string
}

type Tag struct {
	Name   string `json:"name"`
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
}
type TaggedFile struct {
	FileStamp string `json:"file_stamp"`
	Path      string `json:"path"`
	Version   string `json:"version"`
	Tags      []Tag  `json:"tags"`
}
type TagOption struct {
	Name     string `json:"name"`
	Folder   bool   `json:"folder"`
	Token    string `json:"token"`
	identity string
}

type TagView struct {
	TagAliases  map[string]string `json:"tag_aliases,omitempty"`
	CanRead     bool              `json:"can_read"`
	Draft       []TagEdit         `json:"draft,omitempty"`
	Receipt     *TagReceipt       `json:"receipt,omitempty"`
	StaleDraft  bool              `json:"stale_draft,omitempty"`
	StaleUndo   bool              `json:"stale_undo,omitempty"`
	Coverage    TagCoverage       `json:"coverage"`
	Approval    string            `json:"approval,omitempty"`
	Preview     *LibraryPreview   `json:"preview,omitempty"`
	Selected    []string          `json:"selected,omitempty"`
	Options     []TagOption       `json:"options,omitempty"`
	Limited     bool              `json:"limited,omitempty"`
	Reference   string            `json:"reference"`
	Revision    string            `json:"revision"`
	Files       []TaggedFile      `json:"files"`
	Unavailable int               `json:"unavailable"`
}
type TagRequest struct {
	Edits     []TagEdit     `json:"edits,omitempty"`
	Selection *TagSelection `json:"selection,omitempty"`
	Approval  string        `json:"approval,omitempty"`
	Action    string        `json:"action"`
	Reference string        `json:"reference"`
	Revision  string        `json:"revision"`
	Paths     []string      `json:"paths"`
}

type tagRecord struct {
	File AwayFile
	Tags map[string]Tag
}

type tagBook struct {
	CollectionHistory    []collectionUndo
	Collections          []tagCollection
	DismissedCollections map[string]bool
	Draft                []TagEdit
	History              []tagUndo
	Last                 []AwayFile
	ScanSkipped          int
	Coverage             TagCoverage
	Records              map[string]*tagRecord
}

func tagDigest(value any) string {
	data, _ := json.Marshal(value)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func validTag(name string) bool {
	return goodName(name) && utf8.RuneCountInString(name) <= 60 && strings.Join(strings.Fields(name), " ") == name &&
		!strings.ContainsAny(name, "/\\") && strings.IndexFunc(name, func(r rune) bool { return unicode.Is(unicode.Bidi_Control, r) }) < 0 && !sensitive.ContainsSecretLikeText(name)
}

// Inspect only a named file, without opening its contents or walking siblings.
func (a AwayRoot) tagFile(ctx context.Context, path string) (AwayFile, bool) {
	if excludedPath(path, a.Exclude) || sensitive.ContainsSecretLikeText(path) {
		return AwayFile{}, false
	}
	entry, ok := inspect(a.source(), path)
	if !ok {
		return AwayFile{}, false
	}
	f := AwayFile{Path: path, Witness: entry.witness, Chain: entry.chain, Modified: entry.modified}
	_, f.Changed, _ = libraryReadContext(ctx, a.source(), f.document(), false)
	return f, f.Changed != 0 && f.ObjectID() != ""
}

// A rename changes ctime. Keep explicit decisions on the same physical
// original, but never attach a stale reason or suggestion to a new version.
func (b *tagBook) observe(f AwayFile) *tagRecord {
	id := f.ObjectID()
	rec := b.Records[id]
	if rec == nil {
		rec = &tagRecord{File: f, Tags: map[string]Tag{}}
		b.Records[id] = rec
	} else if rec.File != f {
		for key, t := range rec.Tags {
			if t.State == "pending" {
				delete(rec.Tags, key)
				continue
			}
			t.Reason = ""
			rec.Tags[key] = t
		}
		rec.File = f
	}
	return rec
}

func (r *tagRecord) view(scope TagScope) TaggedFile {
	row := TaggedFile{Path: r.File.Path, Version: tagDigest(r.File), Tags: []Tag{}}
	row.FileStamp = directoryid.FileListingStamp(scope.Workspace, scope.Reference, r.File.Path, r.File.Witness, r.File.Modified, r.File.Changed)
	for _, t := range r.Tags {
		if scope.ReadBinding == "" && contentReason(t) {
			if t.State == "pending" {
				continue
			}
			t.Reason = ""
		}
		if t.State != "dismissed" {
			row.Tags = append(row.Tags, t)
		}
	}
	slices.SortFunc(row.Tags, func(a, b Tag) int { return strings.Compare(a.Name, b.Name) })
	return row
}

func contentReason(t Tag) bool {
	return strings.HasPrefix(t.Reason, "Local text") || strings.HasPrefix(t.Reason, "AI suggestion")
}

func (s *Service) loadTags(ctx context.Context, owner, root string) (*tagBook, string, error) {
	var rev, raw string
	b := &tagBook{Records: map[string]*tagRecord{}}
	err := s.DB.QueryRowContext(ctx, `SELECT revision,review FROM document_tags WHERE owner=? AND root=?`, owner, root).Scan(&rev, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return b, "", nil
	}
	if err != nil || json.Unmarshal([]byte(raw), b) != nil || b.Records == nil {
		return nil, "", ErrUnavailable
	}
	return b, rev, nil
}

// One compare-and-swap per batch, including draft, receipt and undo state.
// A stale client must never re-create a deleted review.
func (s *Service) saveTags(ctx context.Context, owner, root, rev string, b *tagBook) (string, error) {
	data, err := json.Marshal(b)
	if err != nil || len(data) > 32<<20 {
		return "", ErrLimit
	}
	next := rand.Text()
	var result sql.Result
	if rev == "" {
		result, err = s.DB.ExecContext(ctx, `INSERT INTO document_tags(owner,root,revision,review) VALUES(?,?,?,?) ON CONFLICT DO NOTHING`, owner, root, next, string(data))
	} else {
		result, err = s.DB.ExecContext(ctx, `UPDATE document_tags SET revision=?,review=? WHERE owner=? AND root=? AND revision=?`, next, string(data), owner, root, rev)
	}
	if err != nil {
		return "", ErrUnavailable
	}
	if n, e := result.RowsAffected(); e != nil || n != 1 {
		return "", ErrChoice
	}
	return next, nil
}

type tagSession struct {
	*tagBook
	scope    TagScope
	revision string
	current  func() bool
	writes   []AwayFile
}

// Return only freshly verified rows. Explicit Files rows may rediscover a
// move. Never attach the old record to a replacement at its previous path.
func (t *tagSession) view(ctx context.Context, paths []string, selection bool) (TagView, bool) {
	v := TagView{CanRead: t.scope.ReadBinding != "", Coverage: t.Coverage, Reference: t.scope.Reference, Revision: t.revision, Files: []TaggedFile{}}
	root := t.scope.Root
	all := paths == nil
	var selected map[string]string
	if all && selection && t.Coverage.Scanned {
		// Show only the latest confirmed scope in First look. Browsing the
		// whole collection and explicit Files rows are separate actions.
		selected = make(map[string]string, len(t.Last))
		for _, f := range t.Last {
			selected[f.Path] = f.ObjectID()
			paths = append(paths, f.Path)
		}
	} else if all {
		for _, r := range t.Records {
			paths = append(paths, r.File.Path)
		}
	}
	seen := map[string]bool{}
	moved := false
	for _, p := range paths {
		if seen[p] {
			continue
		}
		seen[p] = true
		f, ok := root.tagFile(ctx, p)
		if !ok || selected != nil && selected[p] != f.ObjectID() {
			v.Unavailable++
			continue
		}
		rec := t.Records[f.ObjectID()]
		if rec == nil {
			if all {
				v.Unavailable++
				continue
			}
			rec = &tagRecord{File: f}
		} else if rec.File != f {
			rec = t.observe(f)
			moved = true
		}
		v.Files = append(v.Files, rec.view(t.scope))
	}
	slices.SortFunc(v.Files, func(a, b TaggedFile) int { return strings.Compare(a.Path, b.Path) })
	return v, moved
}

func (s *Service) DocumentTags(ctx context.Context, owner string, resolve func() (TagScope, error), q TagRequest) (TagView, error) {
	var no TagView
	release, err := s.Gate.Enter()
	if err != nil {
		return no, ErrUnavailable
	}
	defer release()
	scope, err := resolve()
	if err != nil || owner == "" || scope.Root.Witness == "" || scope.Reference == "" || (q.Reference != "" && q.Reference != scope.Reference) {
		return no, ErrLink
	}
	current := func() bool {
		now, e := resolve()
		return ctx.Err() == nil && e == nil && tagDigest(now) == tagDigest(scope)
	}
	book, rev, err := s.loadTags(ctx, owner, scope.Root.Witness)
	if err != nil {
		return no, err
	}
	t := tagSession{tagBook: book, scope: scope, revision: rev, current: current}
	var paths []string
	changed := false
	if q.Action != "rows" && q.Action != "review" && q.Action != "browse" && q.Action != "options" && q.Revision != rev {
		return no, ErrChoice
	}
	switch q.Action {
	case "rows":
		if len(q.Paths) == 0 || len(q.Paths) > 1000 || q.Reference == "" {
			return no, ErrRequest
		}
		paths = q.Paths
	case "options":
		options, limited, err := scope.Root.tagOptions(ctx)
		if err != nil || !current() {
			return no, ErrLink
		}
		return TagView{Revision: rev, Reference: scope.Reference, Options: options, Limited: limited}, nil
	case "draft", "apply", "change", "undo":
		if q.Action == "change" && q.Reference == "" {
			return no, ErrRequest
		}
		if err = t.edit(ctx, q); err != nil {
			return no, err
		}
		changed = true
	case "names":
		if err = t.scanNames(ctx, q.Selection); err != nil {
			return no, err
		}
		changed = true
	case "offer-text", "text", "offer-ai", "ai":
		offer, e := s.tagAssistance(ctx, owner, &t, q)
		if e != nil || !current() {
			return no, ErrChoice
		}
		if offer != nil {
			return *offer, nil
		}
		changed = true
	case "review":
		if len(q.Paths) != 0 {
			return no, ErrRequest
		}
	case "browse":
		if len(q.Paths) > 1000 || len(q.Paths) > 0 && q.Reference == "" {
			return no, ErrRequest
		}
	default:
		return no, ErrRequest
	}
	if q.Action == "change" {
		// Files already has a listing. Only refresh the affected rows.
		for _, e := range q.Edits {
			paths = append(paths, e.Path)
		}
	}
	view, moved := t.view(ctx, paths, q.Action != "browse")
	if paths == nil {
		if len(q.Paths) > 0 {
			rows, relocated := t.view(ctx, q.Paths, false)
			moved = moved || relocated
			seen := map[string]bool{}
			for _, f := range view.Files {
				seen[f.Path] = true
			}
			for _, f := range rows.Files {
				if !seen[f.Path] {
					view.Files = append(view.Files, f)
				}
			}
		}
		t.reviewState(ctx, &view)
		if q.Action == "browse" {
			view.canonicalizeBrowseTags()
		}
	}
	// A changed bystander can retire its own evidence without invalidating
	// an unrelated write. Only the files in this edit must still match.
	for _, f := range t.writes {
		if !scope.Root.Current(ctx, f) {
			return no, ErrChoice
		}
	}
	if !current() {
		return no, ErrLink
	}
	if changed || moved {
		view.Revision, err = s.saveTags(ctx, owner, scope.Root.Witness, rev, t.tagBook)
		if err != nil {
			return no, err
		}
	}
	return view, nil
}
