package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Bulk field edits (library-upkeep FR16-FR21): one owner action sets stage,
// status or priority for up to MaxBulkEntries songs. Each song succeeds or is
// skipped on its own, inside one fenced Home update; there is no review step,
// because the patch is the owner's explicit choice and every song is still
// checked against the fields revision the shelf showed.
const (
	MaxBulkEntries       = 100 // The shelf's selection cap.
	maxBulkFieldReceipts = 16
)

// Skip reasons a bulk edit reports per song.
const (
	BulkSkipRevisionChanged = "revision_changed"
	BulkSkipNotFound        = "not_found"
	// BulkSkipTooManyTags: adding the tag would leave the song more than
	// MaxTags (home-songs-style).
	BulkSkipTooManyTags = "too_many_tags"
)

type BulkFieldsEntry struct {
	EntryID          string `json:"entry_id"`
	IfFieldsRevision int64  `json:"if_fields_revision"`
	// Tags is this song's own tags patch, and Pass passes it in a tagging round
	// (true) or takes that back (false): a tagging round's one press saves a
	// batch whose songs get different tags, and its Undo puts each back
	// (home-songs-tagging). A request whose songs carry these has no shared
	// patch, and every one of its songs carries one or both.
	Tags *TagsPatch `json:"tags,omitempty"`
	Pass *bool      `json:"pass,omitempty"`
	// UndoPass accompanies pass:false to undo only this particular pass.
	UndoPass *PassUndo `json:"undo_pass,omitempty"`
}

// PassUndo is returned to the owner for the short-lived Undo button. Neither
// the sitting nor this before-image is persisted in a second record.
type PassUndo struct {
	At       time.Time  `json:"at"`
	Previous *time.Time `json:"previous,omitempty"`
}

// A pass doesn't bump the fields revision. Undo must also check the stamp
// so it cannot roll back a more recent pass from another sitting.
func (r BulkFieldsEntry) matches(entry *Entry) bool {
	return entry.Fields.Revision == r.IfFieldsRevision && (r.UndoPass == nil ||
		(entry.TagsPassedAt != nil && r.UndoPass.At.Equal(*entry.TagsPassedAt)))
}

type BulkFieldsUpdated struct {
	EntryID string `json:"entry_id"`
	Fields  Fields `json:"fields"`
	// TagsPassed is whether the song is passed after the write.
	TagsPassed bool      `json:"tags_passed,omitempty"`
	UndoPass   *PassUndo `json:"undo_pass,omitempty"`
}

// BulkPerSong reports whether a bulk request's songs carry their own tags
// patch or pass (a tagging round's save or its Undo) rather than sharing one
// patch.
func BulkPerSong(entries []BulkFieldsEntry) bool {
	for _, entry := range entries {
		if entry.Tags != nil || entry.Pass != nil {
			return true
		}
	}
	return false
}

// empty reports a patch that names nothing.
func (p FieldsPatch) empty() bool {
	return p.DisplayName == nil && p.Purpose == nil && p.Stage == nil && p.Status == nil && p.NextAction == nil &&
		p.Priority == nil && !p.ClearPriority && p.SessionDate == nil && p.ReleaseDate == nil &&
		p.Milestones == nil && p.Blockers == nil && p.Deliverables == nil && p.ArchiveReviewState == nil &&
		p.Extra == nil && p.Tags == nil
}

type BulkFieldsSkipped struct {
	EntryID string `json:"entry_id"`
	Reason  string `json:"reason"`
}

type BulkFieldsResult struct {
	Updated []BulkFieldsUpdated `json:"updated"`
	Skipped []BulkFieldsSkipped `json:"skipped"`
	Replay  bool                `json:"replay"`
}

// BulkFieldReceipt is the persisted outcome of one bulk edit, IDs only.
type BulkFieldReceipt struct {
	Key     string              `json:"key"`
	Updated []string            `json:"updated,omitempty"`
	Skipped []BulkFieldsSkipped `json:"skipped,omitempty"`
}

func validBulkFieldReceipts(receipts []BulkFieldReceipt) bool {
	if len(receipts) > maxBulkFieldReceipts {
		return false
	}
	keys := map[string]bool{}
	for _, receipt := range receipts {
		if receipt.Key == "" || !validText(receipt.Key, 160) || keys[receipt.Key] ||
			len(receipt.Updated)+len(receipt.Skipped) == 0 || len(receipt.Updated)+len(receipt.Skipped) > MaxBulkEntries {
			return false
		}
		keys[receipt.Key] = true
		for _, id := range receipt.Updated {
			if id == "" || !validText(id, 160) {
				return false
			}
		}
		for _, skipped := range receipt.Skipped {
			if skipped.EntryID == "" || !validText(skipped.EntryID, 160) ||
				(skipped.Reason != BulkSkipRevisionChanged && skipped.Reason != BulkSkipNotFound &&
					skipped.Reason != BulkSkipTooManyTags) {
				return false
			}
		}
	}
	return true
}

// BulkPatchAllowed reports whether a patch names only the fields a bulk edit
// may set (stage, status, priority or clearing it, and the Home's tags) and
// at least one of them. Of the plugin fields only tags are set this way; the
// caller checks that the tags field's id is the Home's.
func BulkPatchAllowed(p FieldsPatch) bool {
	if p.DisplayName != nil || p.Purpose != nil || p.NextAction != nil || p.SessionDate != nil ||
		p.ReleaseDate != nil || p.Milestones != nil || p.Blockers != nil || p.Deliverables != nil ||
		p.ArchiveReviewState != nil || p.Extra != nil {
		return false
	}
	return (p.Stage != nil || p.Status != nil || p.Priority != nil || p.ClearPriority || p.Tags != nil) &&
		(p.Priority == nil || !p.ClearPriority)
}

// normalizedTagList puts each tag in stored form and drops a repeat of one
// already listed; ok is false for a value that cannot be a tag.
func normalizedTagList(tags []string) ([]string, bool) {
	if tags == nil {
		return nil, true
	}
	out := make([]string, 0, len(tags))
	seen := make(map[string]bool, len(tags))
	for _, tag := range tags {
		normalized, ok := NormalizeTag(tag)
		if !ok {
			return nil, false
		}
		if seen[TagKey(normalized)] {
			continue
		}
		seen[TagKey(normalized)] = true
		out = append(out, normalized)
	}
	return out, true
}

// normalizedBulkTags puts a tags patch's values in stored form; ok is false
// for a value that cannot be a tag.
func normalizedBulkTags(p FieldsPatch) (FieldsPatch, bool) {
	if p.Tags == nil {
		return p, true
	}
	tags := *p.Tags
	var ok bool
	if tags.Add, ok = normalizedTagList(tags.Add); !ok {
		return p, false
	}
	if tags.Remove, ok = normalizedTagList(tags.Remove); !ok {
		return p, false
	}
	if tags.Set != nil {
		set, ok := normalizedTagList(*tags.Set)
		if !ok {
			return p, false
		}
		tags.Set = &set
	}
	p.Tags = &tags
	return p, true
}

func bulkFieldsDigest(scope Scope, entries []BulkFieldsEntry, patch FieldsPatch, author string, listAdds []TagListAdd) (string, error) {
	// A write with no typed words digests exactly as before kinds existed.
	encoded, err := json.Marshal(struct {
		Scope    Scope             `json:"scope"`
		Entries  []BulkFieldsEntry `json:"entries"`
		Patch    FieldsPatch       `json:"patch"`
		Author   string            `json:"author"`
		ListAdds []TagListAdd      `json:"list_adds,omitempty"`
	}{scope, entries, patch, author, listAdds})
	if err != nil {
		return "", ErrCorrupt
	}
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:]), nil
}

// CommitBulkFields applies one stage/status/priority/tags patch to each
// listed song whose fields are still at the revision the owner saw. A song
// edited since, or no longer in the library, is skipped with its reason, and
// so is a song that would hold more than MaxTags tags; the others are updated
// with the same author, source and time a single edit records, so suggestions
// based on their old revision go stale the same way. A retry with the same
// key returns the first outcome (with each song's current fields). It is also
// the selected song's one-press tag edit: one entry. A tag is written in the
// spelling the Home's other songs already hold for it (tagSpeller),
// decided inside the fenced write.
//
// A request whose songs each carry their own tags patch or pass (BulkPerSong)
// is a tagging round's one press (home-songs-tagging): every song gets its own
// tags under the same rules, checks, skips, receipt and replay, in the same
// one write, and a tag new to the Home is kept in the first spelling the
// request gives it. A pass changes neither revision.
func (s *Store) CommitBulkFields(scope Scope, entries []BulkFieldsEntry, patch FieldsPatch, key, author string) (BulkFieldsResult, error) {
	return s.CommitBulkFieldsByKind(scope, entries, patch, nil, nil, key, author)
}

// CommitBulkFieldsByKind is CommitBulkFields on a Base whose tags field may
// declare kinds (tags-by-kind). listAdds are the words the owner typed at a
// kind's "+" and used in this write (R16): each one the write saves on a song
// is recorded under its kind in the same fenced write, unless the list holds
// it already (R17); a removed starter word comes back (R18). Each must be a
// tag the write adds, under a declared kind, or the request is refused.
func (s *Store) CommitBulkFieldsByKind(scope Scope, entries []BulkFieldsEntry, patch FieldsPatch, listAdds []TagListAdd,
	kinds *projecttemplates.ProjectCardTagKinds, key, author string) (BulkFieldsResult, error) {
	perSong := BulkPerSong(entries)
	if s == nil || key == "" || !validText(key, 160) || len(entries) == 0 || len(entries) > MaxBulkEntries ||
		(perSong && !patch.empty()) || (!perSong && !BulkPatchAllowed(patch)) {
		return BulkFieldsResult{}, ErrConflict
	}
	patch, ok := normalizedBulkTags(patch)
	if !ok {
		return BulkFieldsResult{}, ErrConflict
	}
	entries = append([]BulkFieldsEntry(nil), entries...)
	seen := make(map[string]bool, len(entries))
	fieldID := ""
	for i, entry := range entries {
		if entry.EntryID == "" || !validText(entry.EntryID, 160) || entry.IfFieldsRevision < 0 || seen[entry.EntryID] ||
			(perSong && entry.Tags == nil && entry.Pass == nil) {
			return BulkFieldsResult{}, ErrConflict
		}
		if undo := entry.UndoPass; undo != nil && (entry.Pass == nil || *entry.Pass || entry.Tags != nil || undo.At.IsZero() ||
			(undo.Previous != nil && (undo.Previous.IsZero() || undo.Previous.After(undo.At)))) {
			return BulkFieldsResult{}, ErrConflict
		}
		seen[entry.EntryID] = true
		if entry.Tags == nil {
			continue
		}
		// One Home has one tags field: every song's patch names the same one.
		if fieldID != "" && entry.Tags.ID != fieldID {
			return BulkFieldsResult{}, ErrConflict
		}
		fieldID = entry.Tags.ID
		own, ok := normalizedBulkTags(FieldsPatch{Tags: entry.Tags})
		if !ok {
			return BulkFieldsResult{}, ErrConflict
		}
		entries[i].Tags = own.Tags
		if _, err := own.apply(Fields{}, author, s.now().UTC()); err != nil {
			return BulkFieldsResult{}, err
		}
	}
	// An invalid value (an unknown stage, a priority out of range) refuses the
	// whole request before anything is written.
	if !perSong {
		if _, err := patch.apply(Fields{}, author, s.now().UTC()); err != nil {
			return BulkFieldsResult{}, err
		}
	}
	if len(listAdds) > 0 {
		written := map[string]bool{}
		mark := func(tags *TagsPatch) {
			if tags == nil {
				return
			}
			for _, tag := range tags.Add {
				written[TagKey(tag)] = true
			}
			if tags.Set != nil {
				for _, tag := range *tags.Set {
					written[TagKey(tag)] = true
				}
			}
		}
		mark(patch.Tags)
		for _, entry := range entries {
			mark(entry.Tags)
		}
		if fieldID == "" && patch.Tags != nil {
			fieldID = patch.Tags.ID
		}
		if fieldID == "" || !validListAdds(listAdds, kinds, written) {
			return BulkFieldsResult{}, ErrConflict
		}
	}
	digest, err := bulkFieldsDigest(scope, entries, patch, author, listAdds)
	if err != nil {
		return BulkFieldsResult{}, err
	}
	doc, err := s.Read(scope)
	if err != nil {
		return BulkFieldsResult{}, err
	}
	var result BulkFieldsResult
	_, replay, err := s.mutateWithPolicy(scope, doc.Revision,
		operation{key: key, action: "bulk_edit_fields", digest: digest},
		func(state *workspace.AssistantProgramState) bool { return state.PluginAvailable },
		func(current *Document) (string, error) {
			result = BulkFieldsResult{Updated: []BulkFieldsUpdated{}, Skipped: []BulkFieldsSkipped{}}
			receipt := BulkFieldReceipt{Key: key}
			now := s.now().UTC()
			// The list as it stood before this write decides where a typed word
			// already lives (R17).
			var before []TagUse
			if len(listAdds) > 0 {
				before = current.TagUses(fieldID)
			}
			patch := patch
			// Each song's own patch, in a per-song request.
			own := make([]*TagsPatch, len(entries))
			for i := range entries {
				own[i] = entries[i].Tags
			}
			if writesTags(patch.Tags) || perSong {
				// Only the songs this write really changes are left out of the
				// count; a skipped song, or one only passed, keeps its tags and
				// its say.
				changing := make(map[string]bool, len(entries))
				kept := current.KeptEntries()
				for i, requested := range entries {
					if perSong && !writesTags(own[i]) {
						continue
					}
					for _, entry := range kept {
						if entry.ID == requested.EntryID && entry.Fields.Revision == requested.IfFieldsRevision {
							changing[entry.ID] = true
							break
						}
					}
				}
				if perSong {
					speller := newTagSpeller(*current, fieldID, changing)
					for i, tags := range own {
						if tags != nil {
							own[i] = speller.patch(*tags)
						}
					}
				} else {
					patch.Tags = newTagSpeller(*current, patch.Tags.ID, changing).patch(*patch.Tags)
				}
			}
			for i, requested := range entries {
				index := -1
				for i := range current.Entries {
					if current.Entries[i].ID == requested.EntryID && !current.LeftOut(current.Entries[i]) {
						index = i
						break
					}
				}
				reason := ""
				switch {
				case index < 0:
					reason = BulkSkipNotFound
				case !requested.matches(&current.Entries[index]):
					reason = BulkSkipRevisionChanged
				}
				if reason != "" {
					skipped := BulkFieldsSkipped{EntryID: requested.EntryID, Reason: reason}
					result.Skipped = append(result.Skipped, skipped)
					receipt.Skipped = append(receipt.Skipped, skipped)
					continue
				}
				entry := &current.Entries[index]
				songPatch := patch
				if perSong {
					songPatch = FieldsPatch{Tags: own[i]}
				}
				if !songPatch.empty() {
					fields, applyErr := songPatch.apply(entry.Fields, author, now)
					if errors.Is(applyErr, ErrTooManyTags) {
						skipped := BulkFieldsSkipped{EntryID: requested.EntryID, Reason: BulkSkipTooManyTags}
						result.Skipped = append(result.Skipped, skipped)
						receipt.Skipped = append(receipt.Skipped, skipped)
						continue
					}
					if applyErr != nil {
						return "", applyErr
					}
					entry.Fields, entry.Revision = fields, entry.Revision+1
				}
				// A pass is kept with the song and changes nothing else about it.
				var undo *PassUndo
				if requested.Pass != nil {
					switch {
					case *requested.Pass:
						undo = &PassUndo{At: now, Previous: entry.TagsPassedAt}
						entry.TagsPassedAt = &now
					case requested.UndoPass != nil:
						entry.TagsPassedAt = requested.UndoPass.Previous
					default:
						entry.TagsPassedAt = nil
					}
				}
				result.Updated = append(result.Updated, BulkFieldsUpdated{EntryID: entry.ID, Fields: entry.Fields,
					TagsPassed: entry.TagsPassedAt != nil, UndoPass: undo})
				receipt.Updated = append(receipt.Updated, entry.ID)
			}
			current.BulkFieldReceipts = append(current.BulkFieldReceipts, receipt)
			if len(current.BulkFieldReceipts) > maxBulkFieldReceipts {
				current.BulkFieldReceipts = current.BulkFieldReceipts[len(current.BulkFieldReceipts)-maxBulkFieldReceipts:]
			}
			if len(listAdds) > 0 {
				// Each typed word in the spelling the write stored it in, on a
				// song it was saved on.
				saved := map[string]string{}
				for _, updated := range result.Updated {
					for _, tag := range storedTagValues(Entry{Fields: updated.Fields}, fieldID) {
						saved[TagKey(tag)] = tag
					}
				}
				applyListAdds(current, fieldID, kinds, listAdds, saved, before)
			}
			return "bulk-fields:" + digest[:40], nil
		})
	if err != nil {
		return BulkFieldsResult{}, err
	}
	if !replay {
		return result, nil
	}
	return s.replayBulkFields(scope, key)
}

// replayBulkFields rebuilds a retried bulk edit's first outcome from its
// receipt. A receipt that has aged out cannot be rebuilt honestly: conflict.
func (s *Store) replayBulkFields(scope Scope, key string) (BulkFieldsResult, error) {
	doc, err := s.Read(scope)
	if err != nil {
		return BulkFieldsResult{}, err
	}
	for _, receipt := range doc.BulkFieldReceipts {
		if receipt.Key != key {
			continue
		}
		result := BulkFieldsResult{Updated: []BulkFieldsUpdated{}, Skipped: append([]BulkFieldsSkipped{}, receipt.Skipped...),
			Replay: true}
		for _, id := range receipt.Updated {
			for _, entry := range doc.Entries {
				if entry.ID == id {
					result.Updated = append(result.Updated, BulkFieldsUpdated{EntryID: id, Fields: entry.Fields,
						TagsPassed: entry.TagsPassedAt != nil})
					break
				}
			}
		}
		return result, nil
	}
	return BulkFieldsResult{}, ErrConflict
}
