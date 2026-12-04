package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// FieldsPatch is a user-authored, explicitly sparse update. Nil means leave
// the existing value alone; a pointer to an empty slice clears that list.
// Priority zero is a real choice; ClearPriority is the separate unset action.
type FieldsPatch struct {
	DisplayName        *string      `json:"display_name,omitempty"`
	Purpose            *string      `json:"purpose,omitempty"`
	Stage              *string      `json:"stage,omitempty"`
	Status             *string      `json:"status,omitempty"`
	NextAction         *string      `json:"next_action,omitempty"`
	Priority           *int         `json:"priority,omitempty"`
	ClearPriority      bool         `json:"clear_priority,omitempty"`
	SessionDate        *string      `json:"session_date,omitempty"`
	ReleaseDate        *string      `json:"release_date,omitempty"`
	Milestones         *[]Milestone `json:"milestones,omitempty"`
	Blockers           *[]string    `json:"blockers,omitempty"`
	Deliverables       *[]string    `json:"deliverables,omitempty"`
	ArchiveReviewState *string      `json:"archive_review_state,omitempty"`
	// Extra replaces the whole plugin-field map when set; an empty map clears
	// it. Ids are checked against the declaration by the caller.
	Extra *map[string][]string `json:"extra,omitempty"`
	// Tags adds or removes tags of the one plugin field of kind tags, or sets
	// them (Undo), and leaves every other plugin field as the song has it
	// (home-songs-style). It cannot be combined with Extra. The caller checks
	// that the id is the Home's tags field.
	Tags *TagsPatch `json:"tags,omitempty"`
}

// TagsPatch is the owner's tags edit. Add names tags in stored form, added
// after the song's own unless it already holds the same tag; Remove names
// tags to take away, matched by sameness (TagKey). Set replaces the song's
// tags (Undo puts back each song's own) and cannot be combined with either.
type TagsPatch struct {
	ID     string    `json:"id"`
	Add    []string  `json:"add,omitempty"`
	Remove []string  `json:"remove,omitempty"`
	Set    *[]string `json:"set,omitempty"`
}

// ErrTooManyTags is one song's refusal of an edit that would leave it more
// than MaxTags tags; a bulk edit skips that song and updates the others.
var ErrTooManyTags = errors.New("projectlibrary: a song holds at most eight tags")

// valid checks the patch's shape without any song: an id, Set alone or some
// Add or Remove, each named tag in stored form, at most MaxTags added or set
// and no tag named twice in one list.
func (t *TagsPatch) valid() bool {
	if t == nil || !extraFieldIDPattern.MatchString(t.ID) {
		return false
	}
	if t.Set != nil {
		return len(t.Add) == 0 && len(t.Remove) == 0 && len(*t.Set) <= MaxTags && (len(*t.Set) == 0 || storedTags(*t.Set))
	}
	if len(t.Add)+len(t.Remove) == 0 || len(t.Add) > MaxTags || len(t.Remove) > MaxExtraFieldLines {
		return false
	}
	for _, list := range [][]string{t.Add, t.Remove} {
		seen := map[string]bool{}
		for _, tag := range list {
			if normalized, ok := NormalizeTag(tag); !ok || normalized != tag || seen[TagKey(tag)] {
				return false
			}
			seen[TagKey(tag)] = true
		}
	}
	return true
}

// applyTo is the song's tags after the patch, nil for none.
func (t *TagsPatch) applyTo(current []string) ([]string, error) {
	if t.Set != nil {
		if len(*t.Set) == 0 {
			return nil, nil
		}
		return append([]string(nil), (*t.Set)...), nil
	}
	removed := make(map[string]bool, len(t.Remove))
	for _, tag := range t.Remove {
		removed[TagKey(tag)] = true
	}
	held := map[string]bool{}
	var next []string
	for _, tag := range current {
		if removed[TagKey(tag)] || held[TagKey(tag)] {
			continue
		}
		held[TagKey(tag)] = true
		next = append(next, tag)
	}
	for _, tag := range t.Add {
		if held[TagKey(tag)] {
			continue
		}
		held[TagKey(tag)] = true
		next = append(next, tag)
	}
	if len(next) > MaxTags {
		return nil, ErrTooManyTags
	}
	return next, nil
}

func (p FieldsPatch) apply(previous Fields, author string, at time.Time) (Fields, error) {
	if p.Priority != nil && p.ClearPriority ||
		p.DisplayName == nil && p.Purpose == nil && p.Stage == nil && p.Status == nil &&
			p.NextAction == nil && p.Priority == nil && !p.ClearPriority && p.SessionDate == nil &&
			p.ReleaseDate == nil && p.Milestones == nil && p.Blockers == nil && p.Deliverables == nil &&
			p.ArchiveReviewState == nil && p.Extra == nil && p.Tags == nil || !validText(author, 160) || author == "" {
		return Fields{}, ErrConflict
	}
	if p.Tags != nil && (p.Extra != nil || !p.Tags.valid()) {
		return Fields{}, ErrConflict
	}
	result := previous
	result.Extra = cloneExtraFields(previous.Extra)
	if p.Extra != nil {
		result.Extra = cloneExtraFields(*p.Extra)
	}
	if p.Tags != nil {
		tags, err := p.Tags.applyTo(result.Extra[p.Tags.ID])
		if err != nil {
			return Fields{}, err
		}
		if len(tags) == 0 {
			delete(result.Extra, p.Tags.ID)
			if len(result.Extra) == 0 {
				result.Extra = nil
			}
		} else {
			if result.Extra == nil {
				result.Extra = map[string][]string{}
			}
			result.Extra[p.Tags.ID] = tags
		}
	}
	if p.DisplayName != nil {
		result.DisplayName = *p.DisplayName
	}
	if p.Purpose != nil {
		result.Purpose = *p.Purpose
	}
	if p.Stage != nil {
		result.Stage = *p.Stage
	}
	if p.Status != nil {
		result.Status = *p.Status
	}
	if p.NextAction != nil {
		result.NextAction = *p.NextAction
	}
	if p.Priority != nil {
		value := *p.Priority
		result.Priority = &value
	}
	if p.ClearPriority {
		result.Priority = nil
	}
	if p.SessionDate != nil {
		result.SessionDate = *p.SessionDate
	}
	if p.ReleaseDate != nil {
		result.ReleaseDate = *p.ReleaseDate
	}
	if p.Milestones != nil {
		result.Milestones = append([]Milestone(nil), (*p.Milestones)...)
	}
	if p.Blockers != nil {
		result.Blockers = append([]string(nil), (*p.Blockers)...)
	}
	if p.Deliverables != nil {
		result.Deliverables = append([]string(nil), (*p.Deliverables)...)
	}
	if p.ArchiveReviewState != nil {
		result.ArchiveReviewState = *p.ArchiveReviewState
	}
	result.Revision++
	result.Source, result.Author, result.UpdatedAt = "reviewed_user", author, at
	if !result.valid() {
		return Fields{}, ErrConflict
	}
	return result, nil
}

func fieldDigest(scope Scope, entryID string, revision int64, patch FieldsPatch, author string) (string, error) {
	encoded, err := json.Marshal(struct {
		Scope    Scope       `json:"scope"`
		EntryID  string      `json:"entry_id"`
		Revision int64       `json:"revision"`
		Patch    FieldsPatch `json:"patch"`
		Author   string      `json:"author"`
	}{scope, entryID, revision, patch, author})
	if err != nil {
		return "", ErrCorrupt
	}
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:]), nil
}

// FieldReview has no edit effect; it can be displayed for explicit approval.
type FieldReview struct {
	Token     string    `json:"token"`
	EntryID   string    `json:"entry_id"`
	Before    Fields    `json:"before"`
	After     Fields    `json:"after"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (s *Store) ReviewFields(scope Scope, entryID string, expectedFieldsRevision int64,
	patch FieldsPatch, author string) (FieldReview, error) {
	if s == nil || entryID == "" || expectedFieldsRevision < 0 {
		return FieldReview{}, ErrConflict
	}
	doc, err := s.Read(scope)
	if err != nil {
		return FieldReview{}, err
	}
	var before Fields
	found := false
	if entry := sessionEntry(doc, entryID); entry != nil {
		before, found = entry.Fields, true
	}
	if !found || before.Revision != expectedFieldsRevision {
		return FieldReview{}, ErrConflict
	}
	now := s.now().UTC()
	after, err := patch.apply(before, author, now)
	if err != nil {
		return FieldReview{}, err
	}
	digest, err := fieldDigest(scope, entryID, expectedFieldsRevision, patch, author)
	if err != nil {
		return FieldReview{}, err
	}
	review := ReviewReceipt{Token: newID(), Action: "edit_fields", Digest: digest,
		Revision: doc.Revision + 1, TargetID: entryID, FieldsRevision: expectedFieldsRevision,
		ExpiresAt: now.Add(10 * time.Minute)}
	_, _, err = s.mutateWithPolicy(scope, doc.Revision,
		operation{key: review.Token, action: "review_fields", digest: digest},
		func(state *workspace.AssistantProgramState) bool { return state.PluginAvailable },
		func(current *Document) (string, error) {
			if len(current.Reviews) >= maxReviews {
				return "", ErrLimit
			}
			current.Reviews = append(current.Reviews, review)
			return review.Token, nil
		})
	if err != nil {
		return FieldReview{}, err
	}
	return FieldReview{Token: review.Token, EntryID: entryID, Before: before, After: after,
		ExpiresAt: review.ExpiresAt}, nil
}

// CommitFields changes only reviewed user fields. It never reads a root or
// reassigns machine observations, and retains the source/author and receipt.
func (s *Store) CommitFields(scope Scope, entryID, token, key string,
	expectedFieldsRevision int64, patch FieldsPatch, author string) (Entry, bool, error) {
	return s.commitFields(scope, entryID, token, key, expectedFieldsRevision, patch, author, nil)
}

func (s *Store) commitFields(scope Scope, entryID, token, key string,
	expectedFieldsRevision int64, patch FieldsPatch, author string,
	livePolicy func(*workspace.AssistantProgramState, *workspace.Workspace) bool) (Entry, bool, error) {
	if s == nil || entryID == "" || token == "" || key == "" || expectedFieldsRevision < 0 ||
		!validText(key, 160) || !validText(token, 160) {
		return Entry{}, false, ErrConflict
	}
	digest, err := fieldDigest(scope, entryID, expectedFieldsRevision, patch, author)
	if err != nil {
		return Entry{}, false, err
	}
	doc, err := s.Read(scope)
	if err != nil {
		return Entry{}, false, err
	}
	var review *ReviewReceipt
	for i := range doc.Reviews {
		if doc.Reviews[i].Token == token && doc.Reviews[i].Action == "edit_fields" &&
			doc.Reviews[i].Digest == digest && doc.Reviews[i].TargetID == entryID &&
			doc.Reviews[i].FieldsRevision == expectedFieldsRevision {
			review = &doc.Reviews[i]
			break
		}
	}
	if review == nil {
		return Entry{}, false, ErrConflict
	}
	for _, prior := range doc.Operations {
		if prior.Key == key {
			if prior.Action != "edit_fields" || prior.Digest != digest || prior.ConsequenceID != entryID {
				return Entry{}, false, ErrConflict
			}
			for _, entry := range doc.Entries {
				if entry.ID == entryID {
					return entry, true, nil
				}
			}
			return Entry{}, false, ErrCorrupt
		}
	}
	if review.ConsumedAt != nil || !review.ExpiresAt.After(s.now().UTC()) || doc.Revision != review.Revision {
		return Entry{}, false, ErrConflict
	}
	var changed Entry
	var linkStale bool
	_, replay, err := s.mutateWithHomePolicy(scope, doc.Revision,
		operation{key: key, action: "edit_fields", digest: digest},
		func(state *workspace.AssistantProgramState, home *workspace.Workspace) bool {
			if !state.PluginAvailable {
				return false
			}
			if livePolicy != nil && !livePolicy(state, home) {
				linkStale = true
				return false
			}
			return true
		},
		func(current *Document) (string, error) {
			for i := range current.Reviews {
				receipt := &current.Reviews[i]
				if receipt.Token != token || receipt.Action != "edit_fields" || receipt.Digest != digest ||
					receipt.TargetID != entryID || receipt.FieldsRevision != expectedFieldsRevision ||
					receipt.ConsumedAt != nil || !receipt.ExpiresAt.After(s.now().UTC()) ||
					receipt.Revision != current.Revision {
					continue
				}
				for j := range current.Entries {
					entry := &current.Entries[j]
					if entry.ID != entryID || entry.Fields.Revision != expectedFieldsRevision || current.LeftOut(*entry) {
						continue
					}
					now := s.now().UTC()
					fields, applyErr := patch.apply(entry.Fields, author, now)
					if applyErr != nil {
						return "", applyErr
					}
					entry.Fields, entry.Revision = fields, entry.Revision+1
					receipt.ConsumedAt = &now
					changed = *entry
					return entryID, nil
				}
			}
			return "", ErrConflict
		})
	if err != nil {
		if linkStale && errors.Is(err, ErrUnavailable) {
			return Entry{}, false, ErrConflict
		}
		return Entry{}, false, err
	}
	return changed, replay, nil
}
