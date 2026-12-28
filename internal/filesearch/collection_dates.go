package filesearch

import "time"

// Membership dates describe decisions, never observations or file mtimes.
// Keeping them with the tag edit makes a departure and rejoin visible even
// if nobody opened the collection between edits.
type departedMember struct {
	Collection, Original, Rule string
	Joined                     int64
}

func (c *tagCollection) criterion(id string) string {
	return tagDigest([]any{c.Tags, c.Any, c.Exceptions[id]})
}

func (c *tagCollection) updateMember(id string, r *tagRecord, now int64) {
	if r == nil || !c.matches(id, r) {
		delete(c.Joined, id)
		return
	}
	if c.Joined == nil {
		c.Joined = map[string]int64{}
	}
	if c.Joined[id] == 0 {
		c.Joined[id] = now
	}
}

func (c *tagCollection) updateMembers(b *tagBook) {
	now := time.Now().UnixMilli()
	for id, r := range b.Records {
		c.updateMember(id, r, now)
	}
}

// Only retain the dates a batch actually removed. A subsequent edit to the
// collection must not be undone when reverting a tag decision.
func (b *tagBook) updateCollections(change *tagUndo, undo bool) {
	if len(b.Collections) == 0 {
		return
	}
	now := time.Now().UnixMilli()
	byID := map[string]*tagCollection{}
	for i := range b.Collections {
		c := &b.Collections[i]
		byID[c.ID] = c
		for id := range change.Before {
			before := c.Joined[id]
			c.updateMember(id, b.Records[id], now)
			if !undo && before != 0 && c.Joined[id] == 0 {
				change.Departed = append(change.Departed, departedMember{c.ID, id, c.criterion(id), before})
			}
		}
	}
	if undo {
		for _, d := range change.Departed {
			if c := byID[d.Collection]; c != nil && c.Joined[d.Original] != 0 && c.criterion(d.Original) == d.Rule {
				c.Joined[d.Original] = d.Joined
			}
		}
	}
}
