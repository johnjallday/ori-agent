package homecategories

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	ErrChanged = errors.New("categories changed")
	ErrEdit    = errors.New("invalid category edit")
)

func Scope(owner, hq, assistant string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+hq+"\x00"+assistant)))
}

// A document is private to this installation and Assistant. Corrections are
// separate from current observations so a retry after an inaccessible root
// can recover an assignment without displaying an obsolete path.
type Document struct {
	Away        map[string]Ticket          `json:",omitempty"`
	Looks       map[string]SavedLook       `json:",omitempty"`
	Dismissals  map[string]map[string]bool `json:",omitempty"`
	Review      Review
	Corrections map[string]string
	Created     []string
	Undo        []undoEdit
}

// Undo restores only grouping. No scan results or permissions are replayed.
type undoEdit struct {
	RenamedFrom        string `json:",omitempty"`
	RenamedTo          string `json:",omitempty"`
	LastRefinementSize int
	Categories         []string
	Created            []string
	Previous           map[string]string
	Automatic          []string
}

type Store struct{ DB *sql.DB }

func (s Store) Read(ctx context.Context, scope string) (Document, error) {
	return ReadFrom(ctx, s.DB, scope)
}

// ReadFrom and SaveTo also accept the transaction that owns the Away
// session. No filesystem or policy calls run under that transaction.
func ReadFrom(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, scope string) (Document, error) {
	var d Document
	var data, revision string
	err := db.QueryRowContext(ctx, "SELECT revision,document FROM home_categories WHERE scope=?", scope).Scan(&revision, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{Corrections: map[string]string{}}, nil
	}
	if err != nil {
		return d, err
	}
	if json.Unmarshal([]byte(data), &d) != nil || revision == "" || d.Review.Revision != revision || d.Corrections == nil {
		return Document{}, errors.New("unreadable categories")
	}
	return d, nil
}

// Save replaces the entire state in one compare-and-swap. A slow scan or
// stale tab cannot overwrite a later decision, including a revocation.
func (s Store) Save(ctx context.Context, scope string, d Document) (Review, error) {
	return SaveTo(ctx, s.DB, scope, d)
}

func SaveTo(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, scope string, d Document) (Review, error) {
	d.reconcileLooks()
	d.reconcileTickets()
	d.Review.Shared = d.Review.currentSharing()
	previous := d.Review.Revision
	d.Review.Revision = rand.Text()
	d.Review.CanUndo = len(d.Undo) > 0
	data, err := json.Marshal(d)
	if err != nil {
		return Review{}, err
	}
	var result sql.Result
	if previous == "" {
		result, err = db.ExecContext(ctx, "INSERT INTO home_categories(scope,revision,document) VALUES(?,?,?) ON CONFLICT(scope) DO NOTHING", scope, d.Review.Revision, string(data))
	} else {
		result, err = db.ExecContext(ctx, "UPDATE home_categories SET revision=?,document=? WHERE scope=? AND revision=?", d.Review.Revision, string(data), scope, previous)
	}
	if err != nil {
		return Review{}, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return Review{}, err
	}
	if n != 1 {
		return Review{}, ErrChanged
	}
	return d.Review, nil
}

func (d *Document) Scanned(r Review) {
	r.Shared = d.Review.Shared
	r.Revision = d.Review.Revision
	r.Categories = slices.Clone(d.Created)
	// Reserve the user's spelling first, even when a matching automatic
	// suggestion appears earlier in the listing.
	add := func(name string) string {
		if name == "" {
			return ""
		}
		for _, existing := range r.Categories {
			if strings.EqualFold(name, existing) {
				return existing
			}
		}
		r.Categories = append(r.Categories, name)
		return name
	}
	for i, f := range r.Folders {
		if name, ok := d.Corrections[f.ID]; ok {
			r.Folders[i].Category = add(name)
		}
	}
	for i, f := range r.Folders {
		r.Folders[i].Category = add(f.Category)
	}
	if r.Categories == nil {
		r.Categories = []string{}
	}
	slices.Sort(r.Categories)
	d.Review = r
	d.Undo = nil
}

type Edit struct {
	Kind string   `json:"kind"`
	From string   `json:"from"`
	To   string   `json:"to"`
	IDs  []string `json:"ids"`
}

func validName(names []string, name string) bool {
	if name == "" || utf8.RuneCountInString(name) > 60 || strings.ContainsFunc(name, unicode.IsControl) || strings.EqualFold(name, "Ungrouped") {
		return false
	}
	return !slices.ContainsFunc(names, func(n string) bool { return strings.EqualFold(n, name) })
}

func (d *Document) Edit(e Edit) error {
	r := &d.Review
	if r.Revision == "" {
		return ErrEdit
	}
	if e.Kind == "undo" {
		last := len(d.Undo) - 1
		if last < 0 {
			return ErrEdit
		}
		u := d.Undo[last]
		d.Undo = d.Undo[:last]
		d.carryDismissals(u.RenamedTo, u.RenamedFrom)
		r.Categories, d.Created = u.Categories, u.Created
		r.LastRefinementSize = u.LastRefinementSize
		for id, name := range u.Previous {
			d.Corrections[id] = name
		}
		for _, id := range u.Automatic {
			delete(d.Corrections, id)
		}
		for i, f := range r.Folders {
			if name, ok := u.Previous[f.ID]; ok {
				r.Folders[i].Category = name
			}
		}
		return nil
	}
	e.To = strings.TrimSpace(e.To)
	ids := map[string]bool{}
	for _, id := range e.IDs {
		ids[id] = true
	}
	if len(ids) != len(e.IDs) {
		return ErrEdit
	}
	source := slices.Contains(r.Categories, e.From)
	target := slices.Contains(r.Categories, e.To)
	newName := validName(r.Categories, e.To)
	found, total := 0, 0
	for _, f := range r.Folders {
		if f.Category == e.From {
			total++
		}
		if ids[f.ID] && (e.Kind == "assign" || f.Category == e.From) {
			found++
		}
	}
	if found != len(ids) {
		return ErrEdit
	}
	switch e.Kind {
	case "assign":
		if found == 0 || (!target && e.To != "") {
			return ErrEdit
		}
	case "create":
		if !newName || found != 0 {
			return ErrEdit
		}
	case "split":
		if !source || !newName || found == 0 || found >= total {
			return ErrEdit
		}
	case "rename", "merge":
		if !source || e.From == e.To || found != 0 || (e.Kind == "rename" && !newName) || (e.Kind == "merge" && !target) {
			return ErrEdit
		}
	default:
		return ErrEdit
	}
	u := undoEdit{Categories: slices.Clone(r.Categories), Created: slices.Clone(d.Created), Previous: map[string]string{}, LastRefinementSize: r.LastRefinementSize}
	if e.Kind == "rename" || e.Kind == "merge" {
		r.Categories = slices.DeleteFunc(r.Categories, func(n string) bool { return n == e.From })
		d.Created = slices.DeleteFunc(d.Created, func(n string) bool { return n == e.From })
		for id, name := range d.Corrections {
			if name == e.From {
				ids[id] = true
			}
		}
		for _, f := range r.Folders {
			if f.Category == e.From {
				ids[f.ID] = true
			}
		}
	}
	if newName {
		r.Categories = append(r.Categories, e.To)
		d.Created = append(d.Created, e.To)
		slices.Sort(r.Categories)
	}
	for id := range ids {
		if name, ok := d.Corrections[id]; ok {
			u.Previous[id] = name
		} else {
			u.Automatic = append(u.Automatic, id)
		}
		d.Corrections[id] = e.To
	}
	for i, f := range r.Folders {
		if ids[f.ID] {
			u.Previous[f.ID] = f.Category
			r.Folders[i].Category = e.To
		}
	}
	if e.Kind == "rename" {
		u.RenamedFrom, u.RenamedTo = e.From, e.To
		d.carryDismissals(e.From, e.To)
	}
	d.recordUndo(u)
	return nil
}

func (d *Document) recordUndo(u undoEdit) {
	d.Undo = append(d.Undo, u)
	if len(d.Undo) > 20 {
		d.Undo = d.Undo[1:]
	}
}
