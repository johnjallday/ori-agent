package projectlibrary

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// ErrSongDetailsNotGranted means the Home never agreed to song details (it was
// set up before them, or step by step): it has no switch to turn on.
var ErrSongDetailsNotGranted = errors.New("this Base never agreed to read song details")

// ErrSongDetailsSwitchedOff means the owner turned the Home's switch off: only
// that switch turns it on again, never the offer.
var ErrSongDetailsSwitchedOff = errors.New("this Base's song details are switched off")

var errSongDetailsUnchanged = errors.New("song details unchanged")

// songDetailsHomeOffer is the offer a consent given on the Home's own page
// records, beside "switch" and a folder agent's.
const songDetailsHomeOffer = "home"

// GrantSongDetails records the owner's first answer to the Home's own offer to
// learn its songs, in one fenced Home write. It is the folder agent's offer asked
// in another place: the same words, the same source and the same scope (numbers,
// track names, markers and regions), and it reads nothing itself. Only a Home that
// was never asked takes it: one whose details are on is left as it is, so a repeat
// is a no-op, and one that was switched off is refused.
func (s *Store) GrantSongDetails(scope Scope) (string, error) {
	if s == nil || s.workspaces == nil || !scope.valid() {
		return "", ErrUnavailable
	}
	err := s.workspaces.Update(scope.HomeID, func(home *workspace.Workspace) error {
		state, err := s.home(scope, home)
		if err != nil {
			return err
		}
		switch state.GetSongDetailsConsent().State() {
		case workspace.SongDetailsOn:
			return errSongDetailsUnchanged
		case workspace.SongDetailsOff:
			return ErrSongDetailsSwitchedOff
		}
		if len(state.ProjectLibrary) == 0 || !s.providerWritable(scope, home) {
			return ErrUnavailable
		}
		now := s.now().UTC()
		consent := &workspace.SongDetailsConsent{GrantedAt: now, Source: workspace.SongDetailsConsentLearnSongs,
			Scope: workspace.SongDetailsScopeNames, OfferID: songDetailsHomeOffer, ReaderNoticeAt: &now}
		if err := consent.Validate(); err != nil {
			return err
		}
		state.SongDetailsConsent = consent
		home.SetAssistantProgramState(state)
		return nil
	})
	if err == nil || errors.Is(err, errSongDetailsUnchanged) {
		return workspace.SongDetailsOn, nil
	}
	return "", songDetailsError(err)
}

// songDetailsError is a refusal as it is, or that the Home write did not land.
func songDetailsError(err error) error {
	for _, known := range []error{ErrSongDetailsNotGranted, ErrSongDetailsSwitchedOff, ErrUnavailable, ErrCorrupt, ErrLimit, ErrMirrorDiverged,
		workspace.ErrSongDetailsConsentInvalid} {
		if errors.Is(err, known) {
			return err
		}
	}
	if errors.Is(err, workspace.ErrStaleWorkspaceVersion) {
		return fmt.Errorf("%w: %w", ErrConflict, err)
	}
	return fmt.Errorf("persist song details: %w", err)
}

// SongDetailsState is the Home's switch: workspace.SongDetailsNone, On or Off.
// It reads the Home only; the library need not be initialized.
func (s *Store) SongDetailsState(scope Scope) (string, error) {
	if s == nil || s.workspaces == nil || !scope.valid() {
		return "", ErrUnavailable
	}
	home, err := s.workspaces.Get(scope.HomeID)
	if err != nil {
		return "", unavailable(ReasonHomeUnavailable)
	}
	state, err := s.home(scope, home)
	if err != nil {
		return "", err
	}
	return state.GetSongDetailsConsent().State(), nil
}

// SetSongDetails turns the Home's song-details switch off or on (D6) in one
// fenced Home write. Off records revoked_at and clears every stored song fact
// (the numbers, the track names, markers and regions), and the collection brief
// written from them, in that same write, so nothing read under the consent
// outlives it; the next scan opens no file. The consent's scope is left as it
// was, only its switch moves.
//
// On starts no scan: facts return on the next one. It is the owner's new answer,
// so it resumes exactly what they have just agreed to and no more: names true is
// the full wording (numbers, track names, markers and regions) and makes the
// consent cover names, a new and broader grant when it did not before; names
// false resumes the numbers only (tempo, length, track count). A consent that is
// already on at that scope changes nothing. On needs a Home that consented at
// setup (ErrSongDetailsNotGranted otherwise). Off is reductive and stays possible
// on a read-only Home; on needs a writable one.
func (s *Store) SetSongDetails(scope Scope, enabled, names bool) (string, error) {
	if s == nil || s.workspaces == nil || !scope.valid() {
		return "", ErrUnavailable
	}
	result := ""
	err := s.workspaces.Update(scope.HomeID, func(home *workspace.Workspace) error {
		state, err := s.home(scope, home)
		if err != nil {
			return err
		}
		consent := state.GetSongDetailsConsent()
		if consent.State() == workspace.SongDetailsNone {
			return ErrSongDetailsNotGranted
		}
		if enabled {
			if !s.providerWritable(scope, home) {
				return ErrUnavailable
			}
			if consent.RevokedAt == nil && (!names || consent.CoversNames()) {
				result = workspace.SongDetailsOn
				return errSongDetailsUnchanged
			}
			now, err := s.nextGrantTime(scope, state, consent)
			if err != nil {
				return err
			}
			// The owner's answer to the switch's own question, written as a grant
			// at the scope they agreed to; an older record's source and time never
			// stand for a wider one.
			next := &workspace.SongDetailsConsent{GrantedAt: now, Source: consent.Source, Scope: workspace.SongDetailsScopeNumbers, OfferID: consent.OfferID, ReaderNoticeAt: consent.ReaderNoticeAt}
			if names {
				next.Source, next.Scope, next.OfferID = workspace.SongDetailsConsentLearnSongs, workspace.SongDetailsScopeNames, "switch"
				// The full question names the plugin that reads and says Ori keeps
				// only the listed facts, so this owner was told in the answer itself.
				next.ReaderNoticeAt = &now
			}
			consent = next
		} else {
			cleared := 0
			if len(state.ProjectLibrary) != 0 {
				library, count, err := s.clearedFacts(scope, state)
				if err != nil {
					return err
				}
				state.ProjectLibrary, cleared = library, count
			}
			if consent.RevokedAt != nil && cleared == 0 {
				result = workspace.SongDetailsOff
				return errSongDetailsUnchanged
			}
			if consent.RevokedAt == nil {
				now := s.now().UTC()
				if now.Before(consent.GrantedAt) {
					now = consent.GrantedAt
				}
				consent.RevokedAt = &now
			}
		}
		if err := consent.Validate(); err != nil {
			return err
		}
		state.SongDetailsConsent = consent
		home.SetAssistantProgramState(state)
		result = consent.State()
		return nil
	})
	if err == nil || errors.Is(err, errSongDetailsUnchanged) {
		return result, nil
	}
	return "", songDetailsError(err)
}

// nextGrantTime places the new grant strictly after the previous grant and its
// receipts, even if the clock repeated or went backwards. This keeps CreatedAt
// a consent boundary for existing receipts without changing their stored shape.
func (s *Store) nextGrantTime(scope Scope, state *workspace.AssistantProgramState, previous *workspace.SongDetailsConsent) (time.Time, error) {
	floor := previous.GrantedAt
	if previous.RevokedAt != nil && previous.RevokedAt.After(floor) {
		floor = *previous.RevokedAt
	}
	if len(state.ProjectLibrary) != 0 {
		doc, err := decodeDocument(state.ProjectLibrary, scope)
		if err != nil {
			return time.Time{}, err
		}
		if latest, ok := latestFill(doc); ok && latest.CreatedAt.After(floor) {
			floor = latest.CreatedAt
		}
	}
	if now := s.now().UTC(); now.After(floor) {
		return now, nil
	}
	return floor.Add(time.Nanosecond), nil
}

// clearedFacts is the Home's library document with every observation's facts
// removed and its revision moved on, revalidated before it is stored, and how
// many it removed. With none to remove the document is returned unchanged.
func (s *Store) clearedFacts(scope Scope, state *workspace.AssistantProgramState) (json.RawMessage, int, error) {
	doc, err := decodeDocument(state.ProjectLibrary, scope)
	if err != nil || !inactiveRootsValid(state, doc) {
		return nil, 0, ErrCorrupt
	}
	cleared := 0
	for i := range doc.Entries {
		for j := range doc.Entries[i].Observations {
			if observed := &doc.Entries[i].Observations[j]; observed.Facts != nil || len(observed.OtherFacts) > 0 {
				observed.Facts, observed.OtherFacts = nil, nil
				cleared++
			}
		}
	}
	// The collection brief was written from those facts: it goes with them.
	if doc.CollectionBrief != nil {
		doc.CollectionBrief = nil
		cleared++
	}
	if cleared == 0 {
		return state.ProjectLibrary, 0, nil
	}
	doc.Revision++
	if !doc.valid(scope) {
		return nil, 0, ErrCorrupt
	}
	encoded, err := json.Marshal(doc)
	if err != nil || len(encoded) > maxDocumentBytes {
		return nil, 0, ErrLimit
	}
	return encoded, cleared, nil
}
