package filesearch

import (
	"context"
	"crypto/rand"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// Rules and decisions live inside the owner/root tag book. This gives a tag
// edit and its effects on every shelf one commit and one conflict boundary.
// Object IDs stay private and never grant access, even on undo.
type tagCollection struct {
	Joined     map[string]int64
	Pins       map[string]bool
	ID, Name   string
	Tags       []string
	Any        bool
	Exceptions map[string]string
}

type CollectionRequest struct {
	Term     string   `json:"term,omitempty"`
	Action   string   `json:"action"`
	Revision string   `json:"revision"`
	ID       string   `json:"id,omitempty"`
	Name     string   `json:"name,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	Any      bool     `json:"any,omitempty"`
	Version  string   `json:"version,omitempty"`
}

type CollectionFile struct {
	FileStamp string   `json:"file_stamp"`
	Path      string   `json:"path"`
	Version   string   `json:"version"`
	Modified  int64    `json:"modified"`
	Tags      []string `json:"tags"`
}

type CollectionSummary struct {
	Joined     map[string]int64  `json:"joined"`
	Pins       []string          `json:"pins"`
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Tags       []string          `json:"tags"`
	Any        bool              `json:"any"`
	Members    []string          `json:"members"`
	Exceptions map[string]string `json:"exceptions"`
}
type CollectionView struct {
	Reference   string              `json:"reference"`
	Manager     string              `json:"manager"`
	Search      *CollectionSearch   `json:"search,omitempty"`
	Revision    string              `json:"revision"`
	Files       []CollectionFile    `json:"files"`
	Collections []CollectionSummary `json:"collections"`
	Unavailable int                 `json:"unavailable"`
	Dismissed   []string            `json:"dismissed,omitempty"`
	Partial     bool                `json:"partial"`
	Selected    string              `json:"selected,omitempty"`
}

func (c *tagCollection) matches(id string, r *tagRecord) bool {
	if choice := c.Exceptions[id]; choice != "" {
		return choice == "include"
	}
	for _, name := range c.Tags {
		if (r.Tags[folded(name)].State == "saved") == c.Any {
			return c.Any
		}
	}
	return !c.Any && len(c.Tags) > 0
}

func (b *tagBook) keepsOriginal(id string) bool {
	return slices.ContainsFunc(b.Collections, func(c tagCollection) bool { return c.Exceptions[id] != "" })
}

type collectionSession struct {
	*tagBook
	scope TagScope
	// Only current originals in this projection can be selected.
	live map[string]string // version to private object ID
	tags map[string]string // folded to display name
	view CollectionView
}

func (s *collectionSession) collect(ctx context.Context) {
	s.live = make(map[string]string)
	s.tags = make(map[string]string)
	s.view.Reference, s.view.Manager = s.scope.Reference, s.scope.Manager
	s.view.Files = []CollectionFile{}
	s.view.Partial = s.Coverage.Limited || s.ScanSkipped > 0
	// Last is the latest First look selection, not the membership universe.
	// Never walk for a missing original. Files can re-establish a move.
	for id, r := range s.Records {
		f, ok := s.scope.Root.tagFile(ctx, r.File.Path)
		if !ok || f.ObjectID() != id {
			s.view.Unavailable++
			continue
		}
		row := CollectionFile{Path: f.Path, Version: tagDigest(f), Modified: time.Unix(0, f.Modified).UnixMilli(), Tags: []string{}}
		row.FileStamp = directoryid.FileListingStamp(s.scope.Workspace, s.scope.Reference, f.Path, f.Witness, f.Modified, f.Changed)
		s.live[row.Version] = id
		for key, tag := range r.Tags {
			if tag.State != "saved" {
				continue
			}
			if previous := s.tags[key]; previous == "" || tag.Name < previous {
				s.tags[key] = tag.Name
			}
			row.Tags = append(row.Tags, key)
		}
		s.view.Files = append(s.view.Files, row)
	}
	for _, f := range s.view.Files {
		for i, key := range f.Tags {
			f.Tags[i] = s.tags[key]
		}
		slices.Sort(f.Tags)
	}
	slices.SortFunc(s.view.Files, func(a, b CollectionFile) int { return strings.Compare(a.Path, b.Path) })
}

func (s *collectionSession) project(revision string) CollectionView {
	v := s.view
	v.Revision = tagDigest([]any{revision, s.scope, v.Files})
	for key := range s.DismissedCollections {
		if name := s.tags[key]; name != "" {
			v.Dismissed = append(v.Dismissed, name)
		}
	}
	slices.Sort(v.Dismissed)
	v.Collections = []CollectionSummary{}
	for _, c := range s.Collections {
		item := CollectionSummary{Joined: map[string]int64{}, Pins: []string{}, ID: c.ID, Name: c.Name, Tags: slices.Clone(c.Tags), Any: c.Any, Members: []string{}, Exceptions: map[string]string{}}
		for i, tag := range item.Tags {
			if name := s.tags[folded(tag)]; name != "" {
				item.Tags[i] = name
			}
		}
		for _, f := range v.Files {
			id := s.live[f.Version]
			if c.matches(id, s.Records[id]) {
				item.Members = append(item.Members, f.Version)
				if joined := c.Joined[id]; joined != 0 {
					item.Joined[f.Version] = joined
				}
				if c.Pins[id] {
					item.Pins = append(item.Pins, f.Version)
				}
			}
			if choice := c.Exceptions[id]; choice != "" {
				item.Exceptions[f.Version] = choice
			}
		}
		v.Collections = append(v.Collections, item)
	}
	return v
}

func (s *collectionSession) create(q CollectionRequest) error {
	if q.ID != "" || !validTag(q.Name) || len(q.Tags) == 0 || len(q.Tags) > 32 || len(s.Collections) >= 64 {
		return ErrRequest
	}
	for _, c := range s.Collections {
		if folded(c.Name) == folded(q.Name) {
			return ErrChoice
		}
	}
	c := tagCollection{ID: rand.Text(), Name: q.Name, Any: q.Any, Exceptions: map[string]string{}}
	seen := map[string]bool{}
	for _, name := range q.Tags {
		key := folded(name)
		if s.tags[key] == "" || seen[key] {
			return ErrChoice
		}
		seen[key] = true
		c.Tags = append(c.Tags, s.tags[key])
	}
	c.updateMembers(s.tagBook)
	s.Collections = append(s.Collections, c)
	s.view.Selected = c.ID
	return nil
}

func (s *collectionSession) change(q CollectionRequest) error {
	switch q.Action {
	case "dismiss", "restore":
		key := folded(q.Name)
		if s.tags[key] == "" || s.DismissedCollections[key] == (q.Action == "dismiss") {
			return ErrChoice
		}
		if q.Action == "restore" {
			delete(s.DismissedCollections, key)
		} else {
			if s.DismissedCollections == nil {
				s.DismissedCollections = map[string]bool{}
			}
			s.DismissedCollections[key] = true
		}
		return nil
	case "save":
		return s.create(q)
	case "include", "exclude", "reset", "pin", "unpin":
		id := s.live[q.Version]
		i := slices.IndexFunc(s.Collections, func(c tagCollection) bool { return c.ID == q.ID })
		if i < 0 || id == "" {
			return ErrChoice
		}
		c := &s.Collections[i]
		switch q.Action {
		case "pin", "unpin":
			if !c.matches(id, s.Records[id]) || c.Pins[id] == (q.Action == "pin") {
				return ErrChoice
			}
			if q.Action == "unpin" {
				delete(c.Pins, id)
			} else {
				if c.Pins == nil {
					c.Pins = map[string]bool{}
				}
				c.Pins[id] = true
			}
		case "reset":
			delete(c.Exceptions, id)
		default:
			c.Exceptions[id] = q.Action
		}
		c.updateMember(id, s.Records[id], time.Now().UnixMilli())
		s.view.Selected = c.ID
		return nil
	}
	return ErrRequest
}

func (s *Service) DocumentCollections(ctx context.Context, owner string, resolve func() (TagScope, error), q CollectionRequest) (CollectionView, error) {
	var no CollectionView
	release, err := s.Gate.Enter()
	if err != nil {
		return no, ErrUnavailable
	}
	defer release()
	scope, err := resolve()
	if err != nil || owner == "" || scope.Root.Witness == "" || scope.Reference == "" || scope.Manager == "" || scope.Instance == "" || scope.Workspace == "" {
		return no, ErrLink
	}
	book, rev, err := s.loadTags(ctx, owner, scope.Root.Witness)
	if err != nil {
		return no, err
	}
	t := collectionSession{tagBook: book, scope: scope}
	t.collect(ctx)
	v := t.project(rev)
	write := q.Action != "list" && q.Action != "passages"
	if q.Action == "passages" {
		v.Search, err = s.searchCollection(ctx, owner, scope, v, q)
		if err != nil {
			return no, err
		}
	}
	if write {
		if q.Revision != v.Revision {
			return no, ErrChoice
		}
		if err := t.change(q); err != nil {
			return no, err
		}
		// A changed file or permission invalidates a reviewed choice even
		// when no tag record has changed since the review.
		for _, row := range v.Files {
			if f, ok := scope.Root.tagFile(ctx, row.Path); !ok || tagDigest(f) != row.Version {
				return no, ErrChoice
			}
		}
	}
	now, err := resolve()
	if err != nil || ctx.Err() != nil || tagDigest(now) != tagDigest(scope) {
		return no, ErrLink
	}
	if write {
		rev, err = s.saveTags(ctx, owner, scope.Root.Witness, rev, book)
		if err != nil {
			return no, err
		}
		v = t.project(rev)
	}
	return v, nil
}
