package filesearch

import (
	"crypto/rand"
	"maps"
	"slices"
	"time"
)

// A collection undo reverses one choice. It must never restore a previous
// tag book, path, permission, or another collection's decisions.
type collectionUndo struct {
	ID, Name, Action string
	Position         int
	Before           *tagCollection
}

func (b *tagBook) rememberCollection(q CollectionRequest) collectionUndo {
	u := collectionUndo{ID: q.ID, Action: q.Action, Name: q.Name, Position: len(b.Collections)}
	for i, c := range b.Collections {
		if c.ID != q.ID {
			continue
		}
		u.Position, u.Name = i, c.Name
		c.Joined = maps.Clone(c.Joined)
		c.Pins = maps.Clone(c.Pins)
		c.Exceptions = maps.Clone(c.Exceptions)
		u.Before = &c
		break
	}
	return u
}

func (s *collectionSession) undoCollection(q CollectionRequest) error {
	last := len(s.CollectionHistory) - 1
	if last < 0 {
		return ErrChoice
	}
	u := s.CollectionHistory[last]
	if q.ID != u.ID {
		return ErrChoice
	}
	i := slices.IndexFunc(s.Collections, func(c tagCollection) bool { return c.ID == u.ID })
	switch {
	case u.Before == nil:
		if i < 0 {
			return ErrChoice
		}
		s.Collections = slices.Delete(s.Collections, i, i+1)
	case u.Action == "remove":
		if i >= 0 || u.Position > len(s.Collections) {
			return ErrChoice
		}
		u.Before.updateMembers(s.tagBook)
		s.Collections = slices.Insert(s.Collections, u.Position, *u.Before)
		s.view.Selected = u.ID
	default:
		if i < 0 {
			return ErrChoice
		}
		// Preserve arrivals and rejoins after this decision. Only a member
		// lost to the decision needs its old date back.
		if u.Before.Joined == nil {
			u.Before.Joined = map[string]int64{}
		}
		maps.Copy(u.Before.Joined, s.Collections[i].Joined)
		u.Before.updateMembers(s.tagBook)
		s.Collections[i] = *u.Before
		s.view.Selected = u.ID
	}
	s.CollectionHistory = s.CollectionHistory[:last]
	return nil
}

func (s *collectionSession) saveRule(q CollectionRequest, i int) error {
	if !validTag(q.Name) || len(q.Tags) == 0 || len(q.Tags) > 32 || (q.ID == "" && len(s.Collections) >= 64) {
		return ErrRequest
	}
	for _, c := range s.Collections {
		if c.ID != q.ID && folded(c.Name) == folded(q.Name) {
			return ErrChoice
		}
	}
	c := tagCollection{ID: rand.Text(), Exceptions: map[string]string{}}
	available := maps.Clone(s.tags)
	if i >= 0 {
		c = s.Collections[i]
		// An empty collection may still be renamed without losing its rule.
		for _, name := range c.Tags {
			if available[folded(name)] == "" {
				available[folded(name)] = name
			}
		}
	}
	c.Name, c.Any, c.Tags = q.Name, q.Any, nil
	for _, name := range q.Tags {
		key := folded(name)
		if available[key] == "" {
			return ErrChoice
		}
		c.Tags = append(c.Tags, available[key])
		delete(available, key)
	}
	c.updateMembers(s.tagBook)
	if i < 0 {
		s.Collections = append(s.Collections, c)
	} else {
		s.Collections[i] = c
	}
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
	case "undo":
		return s.undoCollection(q)
	}
	i := slices.IndexFunc(s.Collections, func(c tagCollection) bool { return c.ID == q.ID })
	if i < 0 && (q.ID != "" || q.Action != "save") {
		return ErrChoice
	}
	undo := s.rememberCollection(q)
	switch q.Action {
	case "save":
		if err := s.saveRule(q, i); err != nil {
			return err
		}
		undo.ID = s.view.Selected
	case "remove":
		s.Collections = slices.Delete(s.Collections, i, i+1)
	case "include", "exclude", "reset", "pin", "unpin":
		id := s.live[q.Version]
		if id == "" {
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
			if c.Exceptions[id] == "" {
				return ErrChoice
			}
			delete(c.Exceptions, id)
		default:
			if c.Exceptions[id] == q.Action {
				return ErrChoice
			}
			c.Exceptions[id] = q.Action
		}
		c.updateMember(id, s.Records[id], time.Now().UnixMilli())
		s.view.Selected = c.ID
	default:
		return ErrRequest
	}
	s.CollectionHistory = append(s.CollectionHistory, undo)
	if len(s.CollectionHistory) > 10 {
		s.CollectionHistory = s.CollectionHistory[1:]
	}
	return nil
}
