package workspace

import (
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// HomeSetupProgress is what a Base made by one press of Set up Base keeps
// about that set-up (base-setup-one-press): the folder it was for, by name
// only, and the song folder it connected. It is never a folder grant: the
// folder's path lives only in the library's connected root. The Base's Map
// shows what is left of the set-up until EndedAt. Bases set up any other way
// have none.
type HomeSetupProgress struct {
	Folder string `json:"folder"`
	RootID string `json:"root_id,omitempty"`
	// Tools is the reviewed integration (by its registry key) the set-up's
	// card showed the press installing for the songs (base-hires-assistant);
	// empty when it showed none.
	Tools string `json:"tools,omitempty"`
	// Assistant is the shared assistant the card showed the press hiring,
	// with the team its approval was for; nil when it showed none or the
	// owner switched it off. It grants nothing on its own: the Map's press
	// asks the Base's own hire, which checks the team again.
	Assistant *HomeSetupAssistant `json:"assistant,omitempty"`
	StartedAt time.Time           `json:"started_at"`
	EndedAt   *time.Time          `json:"ended_at,omitempty"`
}

// HomeSetupAssistant is the shared assistant a set-up's card approved.
type HomeSetupAssistant struct {
	Label      string `json:"label"`
	Name       string `json:"name"`
	TeamDigest string `json:"team_digest"`
}

func (a *HomeSetupAssistant) valid() bool {
	text := func(value string) bool {
		return value != "" && value == strings.TrimSpace(value) && utf8.RuneCountInString(value) <= 120 && !strings.ContainsAny(value, "/\\\x00\n")
	}
	return a == nil || (text(a.Label) && text(a.Name) && len(a.TeamDigest) == 64 && strings.Trim(a.TeamDigest, "0123456789abcdef") == "")
}

// ErrHomeSetupUnchanged means the write asked for what the record already says.
var ErrHomeSetupUnchanged = errors.New("the Base set-up record already says this")

// ErrHomeSetupMissing means the Base has no open set-up record.
var ErrHomeSetupMissing = errors.New("this Base has no set-up to finish")

// NewHomeSetupProgress starts the record for the folder named folder.
func NewHomeSetupProgress(folder string, at time.Time) *HomeSetupProgress {
	return &HomeSetupProgress{Folder: strings.TrimSpace(folder), StartedAt: at.UTC()}
}

func (p *HomeSetupProgress) Clone() *HomeSetupProgress {
	if p == nil {
		return nil
	}
	clone := *p
	if p.EndedAt != nil {
		value := *p.EndedAt
		clone.EndedAt = &value
	}
	if p.Assistant != nil {
		assistant := *p.Assistant
		clone.Assistant = &assistant
	}
	return &clone
}

// homeSetupToolsKey is a reviewed registry key's shape.
var homeSetupToolsKey = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Valid says the record is one the set-up could have written.
func (p *HomeSetupProgress) Valid() bool {
	return p != nil && p.Folder != "" && utf8.RuneCountInString(p.Folder) <= 240 && !strings.ContainsAny(p.Folder, "/\\\x00") &&
		len(p.RootID) <= 160 && !p.StartedAt.IsZero() && (p.EndedAt == nil || !p.EndedAt.Before(p.StartedAt)) &&
		(p.Tools == "" || homeSetupToolsKey.MatchString(p.Tools)) && p.Assistant.valid()
}

// Open says the set-up still has something to show on the Map.
func (p *HomeSetupProgress) Open() bool { return p.Valid() && p.EndedAt == nil }

// GetHomeSetup is the Base's set-up record, or nil when it has none.
func (state *AssistantProgramState) GetHomeSetup() *HomeSetupProgress {
	if state == nil {
		return nil
	}
	return state.HomeSetup
}

// RecordHomeSetupRoot notes the song folder an open set-up connected. It
// grants nothing: the root was connected by the library's own reviewed
// commit. The state revision is left alone so no library review goes stale.
func RecordHomeSetupRoot(store Store, homeID, rootID string) error {
	rootID = strings.TrimSpace(rootID)
	if store == nil || rootID == "" || len(rootID) > 160 {
		return ErrHomeSetupMissing
	}
	return updateHomeSetup(store, homeID, func(p *HomeSetupProgress) error {
		if p.RootID == rootID {
			return ErrHomeSetupUnchanged
		}
		p.RootID = rootID
		return nil
	})
}

// EndHomeSetup ends an open set-up for good: the Map shows it no more.
func EndHomeSetup(store Store, homeID string, at time.Time) error {
	if store == nil {
		return ErrHomeSetupMissing
	}
	return updateHomeSetup(store, homeID, func(p *HomeSetupProgress) error {
		ended := at.UTC()
		if ended.Before(p.StartedAt) {
			ended = p.StartedAt
		}
		p.EndedAt = &ended
		return nil
	})
}

func updateHomeSetup(store Store, homeID string, change func(*HomeSetupProgress) error) error {
	err := store.Update(strings.TrimSpace(homeID), func(home *Workspace) error {
		state := home.GetAssistantProgramState()
		if state == nil || home.GetAssistantProjectLink() != nil || !state.HomeSetup.Open() {
			return ErrHomeSetupMissing
		}
		next := state.HomeSetup.Clone()
		if err := change(next); err != nil {
			return err
		}
		state.HomeSetup = next
		home.SetAssistantProgramState(state)
		return nil
	})
	if errors.Is(err, ErrHomeSetupUnchanged) {
		return nil
	}
	return err
}
