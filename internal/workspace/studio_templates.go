package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// Preferences store opaque references and the owner's words, never a copied
// listing. A withdrawn source cannot leak its old names through a draft.
type StudioTemplates struct {
	Mode  string       `json:"mode"`
	Picks []StudioPick `json:"picks,omitempty"`
}

type StudioPick struct {
	Key string `json:"key"`
	Use string `json:"use"`
}

// DescribesStart requires an explicit use for each pick, not just template
// interest or usage. Callers must also check the current listing and DAWs.
func (t *StudioTemplates) DescribesStart() bool {
	return t != nil && t.Mode == "preferred" && t.validate() == nil
}

func (t *StudioTemplates) validate() error {
	if t == nil {
		return nil
	}
	switch t.Mode {
	case "scratch", "none", "uses_templates", "wants_to_try_templates":
		// Usage and interest are preferences, independent of listing access.
		// Only a preferred answer can refer to specific approved entries.
		if len(t.Picks) != 0 {
			return invalidHomeProfile("unexpected template picks")
		}
	case "preferred":
		if len(t.Picks) < 1 || len(t.Picks) > 8 {
			return invalidHomeProfile("template picks")
		}
		seen := map[string]bool{}
		for _, p := range t.Picks {
			if !homeProfileIDPattern.MatchString(p.Key) || seen[p.Key] || !homeProfileLine(p.Use, 120, false) {
				return invalidHomeProfile("template use")
			}
			seen[p.Key] = true
		}
	default:
		return invalidHomeProfile("template choice")
	}
	return nil
}

// StudioListing is an ephemeral projection for the owner only. The key binds
// the original source identity, grant and observed version, not a display name.
type StudioListing struct {
	Source      string         `json:"source"`
	Partial     bool           `json:"partial,omitempty"`
	Unavailable bool           `json:"unavailable,omitempty"`
	Projects    []StudioOption `json:"projects,omitempty"`
	Tracks      []string       `json:"tracks,omitempty"`
}

type StudioOption struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

func StudioTemplateKey(source string, identity ...any) string {
	data, _ := json.Marshal(identity)
	hash := sha256.Sum256(data)
	return source + "-" + hex.EncodeToString(hash[:16])
}

func (l StudioListing) Matches(picks []StudioPick) bool {
	for _, p := range picks {
		matches := 0
		for _, item := range l.Projects {
			if item.Key == p.Key {
				matches++
			}
		}
		if matches != 1 || l.Unavailable {
			return false
		}
	}
	return true
}
