package workspace

import (
	"fmt"
	"time"
)

// Only an exact, owner-confirmed Memory line is a preference. Never turn
// arbitrary Memory text, a folder report or a past choice into a filing rule.
type desktopPreference struct {
	Days        int  `json:"days"`
	Saved       bool `json:"saved"`
	Unavailable bool `json:"unavailable,omitempty"`
	target      MemoryExactTarget
}

func desktopPreferenceText(days int) string {
	return fmt.Sprintf("Suggest Desktop screenshots for review after %d days without changes. Never move them automatically.", days)
}

func (h *HTTPHandler) deskPreference(id, scope string) desktopPreference {
	unavailable := desktopPreference{Unavailable: true}
	snap, err := NewMemoryStore(h.folderResolver).SnapshotExact(id)
	if err != nil {
		return unavailable
	}
	pref := desktopPreference{Days: 7, target: MemoryExactTarget{FileHash: snap.FileHash, Provenance: "desktop-review:" + scope}}
	for _, entry := range snap.Entries {
		if entry.Entry.Provenance != pref.target.Provenance {
			continue
		}
		if pref.Saved || entry.Entry.Type != MemoryTypeFeedback {
			return unavailable
		}
		switch entry.Entry.Text {
		case desktopPreferenceText(7):
			pref.Days = 7
		case desktopPreferenceText(30):
			pref.Days = 30
		default:
			return unavailable
		}
		pref.Saved, pref.target = true, entry.Target
	}
	return pref
}

func (h *HTTPHandler) saveDeskPreference(id string, v desktopView, days int) (string, error) {
	p := v.Preference
	if p.Unavailable || (days != 0 && days != 7 && days != 30) || (days == 0 && !p.Saved) {
		return "", errDesktopChanged
	}
	memory := NewMemoryStore(h.folderResolver)
	var err error
	message := "Saved the screenshot preference in Memory."
	if days == 0 {
		message = "Forgot the screenshot preference. Reviews use the seven-day default."
		err = memory.EditExact(id, p.target, nil)
	} else {
		entry := MemoryEntry{Type: MemoryTypeFeedback, Date: time.Now().UTC().Format("2006-01-02"), Text: desktopPreferenceText(days), Provenance: p.target.Provenance}
		if p.Saved {
			err = memory.EditExact(id, p.target, &entry)
		} else {
			_, err = memory.AppendExact(id, p.target.FileHash, entry)
		}
	}
	if err != nil {
		return "", errDesktopChanged
	}
	if h.linkedMoves.recordDesk(v, message, nil) != nil {
		message += " Decision history could not be saved."
	}
	return message, nil
}
