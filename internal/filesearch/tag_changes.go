package filesearch

import (
	"context"
	"maps"
	"slices"
)

// From is the displayed tag for accept, dismiss, remove or rename. The
// browser never supplies evidence, saved state, or an identity for a write.
type TagEdit struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Action  string `json:"action"`
	From    string `json:"from,omitempty"`
	Name    string `json:"name,omitempty"`
}
type TagReceipt struct {
	Edits []TagEdit `json:"edits"`
	Count int       `json:"count"`
}
type tagUndo struct {
	Departed []departedMember
	Receipt  TagReceipt
	Before   map[string]map[string]Tag
	After    map[string]string
}

func (r *tagRecord) change(e TagEdit) error {
	key := folded(e.From)
	original, exists := r.Tags[key]
	if e.Action != "add" && (!exists || original.Name != e.From || original.State == "dismissed") {
		return ErrChoice
	}
	switch e.Action {
	case "accept":
		if original.State != "pending" || e.Name != "" {
			return ErrChoice
		}
		original.State = "saved"
		r.Tags[key] = original
	case "dismiss", "remove":
		if e.Name != "" || (e.Action == "dismiss") != (original.State == "pending") {
			return ErrChoice
		}
		r.Tags[key] = Tag{Name: e.From, State: "dismissed"}
	case "rename", "add":
		if !validTag(e.Name) || (e.Action == "add") != (e.From == "") || e.From == e.Name {
			return ErrRequest
		}
		dest := folded(e.Name)
		if e.Action == "rename" && key != dest {
			r.Tags[key] = Tag{Name: e.From, State: "dismissed"}
		}
		// Merging into a saved tag never overwrites its reason.
		if r.Tags[dest].State == "saved" && dest != key {
			if e.Action == "add" {
				return ErrChoice
			}
			break
		}
		r.Tags[dest] = Tag{Name: e.Name, State: "saved"}
	default:
		return ErrRequest
	}
	if len(r.Tags) > 128 {
		return ErrLimit
	}
	return nil
}

func (t *tagSession) edit(ctx context.Context, q TagRequest) error {
	if q.Action == "undo" {
		return t.undo(ctx)
	}
	edits := q.Edits
	if q.Action == "apply" {
		if !slices.Equal(edits, t.Draft) {
			return ErrRequest
		}
		edits = t.Draft
	}
	if len(edits) > tagScanLimit*32 || len(edits) == 0 && q.Action != "draft" {
		return ErrRequest
	}
	pending := tagUndo{Before: map[string]map[string]Tag{}, After: map[string]string{}}
	working := map[string]*tagRecord{}
	for _, e := range edits {
		r := working[e.Path]
		if r == nil {
			f, ok := t.scope.Root.tagFile(ctx, e.Path)
			if !ok || tagDigest(f) != e.Version || len(working) >= tagScanLimit {
				return ErrChoice
			}
			id := f.ObjectID()
			if _, seen := pending.Before[id]; seen {
				return ErrChoice
			}
			current := t.observe(f)
			pending.Before[id] = current.Tags
			r = &tagRecord{File: f, Tags: maps.Clone(current.Tags)}
			working[e.Path] = r
		}
		if from := r.Tags[folded(e.From)]; from.State == "pending" && contentReason(from) && t.scope.ReadBinding == "" {
			return ErrLink
		}
		if tagDigest(r.File) != e.Version || r.change(e) != nil {
			return ErrChoice
		}
	}
	for _, r := range working {
		t.writes = append(t.writes, r.File)
		if !t.scope.Root.Current(ctx, r.File) {
			return ErrChoice
		}
	}
	if q.Action == "draft" {
		t.Draft = edits
		return nil
	}
	if q.Action == "apply" {
		t.Draft = nil
	} else {
		// Files can decide an item while First look is paused. Retain unrelated
		// selections and retire only the choices already resolved in Files.
		t.Draft = slices.DeleteFunc(t.Draft, func(e TagEdit) bool {
			r := working[e.Path]
			if r == nil {
				return false
			}
			copy := tagRecord{File: r.File, Tags: maps.Clone(r.Tags)}
			return copy.change(e) != nil
		})
	}
	for _, r := range working {
		id := r.File.ObjectID()
		pending.After[id] = tagDigest(r)
		t.Records[id] = r
	}
	pending.Receipt = TagReceipt{Edits: edits, Count: len(working)}
	t.updateCollections(&pending, false)
	t.History = append(t.History, pending)
	if len(t.History) > 10 {
		t.History = t.History[len(t.History)-10:]
	}
	return nil
}

func (t *tagSession) undo(ctx context.Context) error {
	if len(t.History) == 0 {
		return ErrChoice
	}
	last := t.History[len(t.History)-1]
	// Check every affected original and the entire post-image before changing
	// any decision. A replaced file cannot cause a partial undo.
	for id, after := range last.After {
		r := t.Records[id]
		if r == nil || tagDigest(r) != after || !t.scope.Root.Current(ctx, r.File) {
			return ErrChoice
		}
	}
	for id, before := range last.Before {
		t.writes = append(t.writes, t.Records[id].File)
		t.Records[id].Tags = before
	}
	t.updateCollections(&last, true)
	t.History = t.History[:len(t.History)-1]
	return nil
}

func (t *tagSession) reviewState(ctx context.Context, v *TagView) {
	versions := map[string]string{}
	visible := map[string]map[string]bool{}
	for _, f := range v.Files {
		versions[f.Path] = f.Version
		visible[f.Path] = map[string]bool{}
		for _, tag := range f.Tags {
			visible[f.Path][tag.Name] = true
		}
	}
	current := func(e TagEdit) bool { return versions[e.Path] == e.Version }
	for _, e := range t.Draft {
		if current(e) && (e.From == "" || visible[e.Path][e.From]) {
			v.Draft = append(v.Draft, e)
		} else {
			v.StaleDraft = true
		}
	}
	if len(t.History) == 0 {
		return
	}
	last := t.History[len(t.History)-1]
	for _, edit := range last.Receipt.Edits {
		// Files can edit an original outside the latest First look. Recheck
		// the receipt independently, without widening the review or draft.
		if _, seen := versions[edit.Path]; !seen {
			if f, ok := t.scope.Root.tagFile(ctx, edit.Path); ok {
				versions[edit.Path] = tagDigest(f)
			}
		}
		if !current(edit) {
			v.StaleUndo = true
			return
		}
	}
	for id, after := range last.After {
		if tagDigest(t.Records[id]) != after {
			v.StaleUndo = true
			return
		}
	}
	v.Receipt = &last.Receipt
}
