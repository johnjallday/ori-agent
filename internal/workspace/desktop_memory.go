package workspace

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Each choice is found by the mark on its Memory line, for one linked Desktop.
const (
	desktopStylePrefix = "desktop-style:"
	desktopWaitPrefix  = "desktop-review:"
)

// Only an exact, owner-confirmed Memory line is a preference. Never turn
// arbitrary Memory text, a folder report or a past choice into a filing rule.
type desktopPreference struct {
	Minutes     int    `json:"minutes,omitempty"`
	Wait        string `json:"wait,omitempty"` // Minutes in words, for every surface that states it
	Saved       bool   `json:"saved"`
	Unavailable bool   `json:"unavailable,omitempty"`
	// The style is a second line, verified by itself.
	Style            string `json:"style,omitempty"`
	StyleSaved       bool   `json:"style_saved"`
	StyleUnavailable bool   `json:"style_unavailable,omitempty"`
	// Unreadable means Memory itself could not be read, so no save can put it
	// right. A damaged or repeated line can be replaced by a new choice.
	Unreadable bool `json:"unreadable,omitempty"`
	fileHash   string
}

type desktopWait struct {
	minutes int
	label   string
}

// The first one is where a person who never chose starts.
var desktopWaits = []desktopWait{{30, "30 minutes"}, {60, "1 hour"}, {24 * 60, "1 day"}, {7 * 24 * 60, "7 days"}, {30 * 24 * 60, "30 days"}}

func desktopWaitLabel(minutes int) string {
	for _, w := range desktopWaits {
		if w.minutes == minutes {
			return w.label
		}
	}
	return ""
}

// The 7 and 30 day lines are byte for byte what Ori saved before the shorter
// waits existed. Changing this sentence would orphan every saved choice.
func desktopPreferenceText(minutes int) string {
	return "Suggest Desktop screenshots for review after " + desktopWaitLabel(minutes) + " without changes. Never move them automatically."
}

func (p desktopPreference) screenshotCutoff(now time.Time) time.Time {
	return now.Add(-time.Duration(p.Minutes) * time.Minute)
}

var errDesktopChoice = refuse(http.StatusConflict, "Memory or Desktop changed while this was open, so nothing was saved.")

func (h *HTTPHandler) deskPreference(id, scope string) desktopPreference {
	snap, err := NewMemoryStore(h.folderResolver).SnapshotExact(id)
	if err != nil {
		return desktopPreference{Unavailable: true, StyleUnavailable: true, Unreadable: true}
	}
	pref := desktopPreference{fileHash: snap.FileHash, Minutes: desktopWaits[0].minutes, Style: desktopStyles[0].id}
	if lines := managedLines(snap, desktopStylePrefix+scope); len(lines) > 0 {
		i := slices.IndexFunc(desktopStyles, func(s desktopStyle) bool { return exactChoice(lines, s.line) })
		if i < 0 {
			pref.StyleUnavailable, pref.Style = true, ""
		} else {
			pref.StyleSaved, pref.Style = true, desktopStyles[i].id
		}
	}
	if lines := managedLines(snap, desktopWaitPrefix+scope); len(lines) > 0 {
		i := slices.IndexFunc(desktopWaits, func(w desktopWait) bool { return exactChoice(lines, desktopPreferenceText(w.minutes)) })
		if i < 0 {
			pref.Unavailable, pref.Minutes = true, 0
		} else {
			pref.Saved, pref.Minutes = true, desktopWaits[i].minutes
		}
	}
	pref.Wait = desktopWaitLabel(pref.Minutes)
	return pref
}

func managedLines(snap MemoryExactSnapshot, provenance string) []MemoryEntry {
	var lines []MemoryEntry
	for _, entry := range snap.Entries {
		if entry.Entry.Provenance == provenance {
			lines = append(lines, entry.Entry)
		}
	}
	return lines
}

func exactChoice(lines []MemoryEntry, text string) bool {
	return len(lines) == 1 && lines[0].Type == MemoryTypeFeedback && lines[0].Text == text
}

// DesktopWait says how old a screenshot must be on this linked Desktop, or ""
// when that cannot be verified. It never lists the folder.
func (h *HTTPHandler) DesktopWait(ctx context.Context, id, link string) string {
	if h == nil {
		return ""
	}
	owner := h.desktopOwner(ctx, id)
	ref, witness, err := h.desktopSource(id, link)
	if owner == "" || err != nil {
		return ""
	}
	return h.deskPreference(id, deskScope(owner, ref, witness)).Wait
}

// Both choices go to Memory in one write, so a Save never lands by halves. A
// choice left out of the request is left alone, even one that is damaged.
func (h *HTTPHandler) saveDeskPreference(id string, v desktopView, q desktopRequest) (string, error) {
	p := v.Preference
	if p.Unreadable {
		return "", refuse(http.StatusConflict, "This workspace’s Memory could not be read, so nothing was saved.")
	}
	var entries []MemoryEntry
	var said []string
	add := func(text, provenance, words string) {
		entries = append(entries, MemoryEntry{Type: MemoryTypeFeedback, Date: time.Now().UTC().Format("2006-01-02"), Text: text, Provenance: provenance})
		said = append(said, words)
	}
	if q.Style != "" && (!p.StyleSaved || p.Style != q.Style) {
		style := desktopStyleOf(q.Style)
		add(style.line, desktopStylePrefix+v.scope, style.said)
	}
	if q.Minutes != 0 && (!p.Saved || p.Minutes != q.Minutes) {
		add(desktopPreferenceText(q.Minutes), desktopWaitPrefix+v.scope, "done with a screenshot after "+desktopWaitLabel(q.Minutes))
	}
	if len(entries) == 0 {
		return "That is already saved in Memory.", nil
	}
	if err := NewMemoryStore(h.folderResolver).ReplaceManagedExact(id, p.fileHash, entries); err != nil {
		return "", errDesktopChoice
	}
	message := "Saved in Memory: " + strings.Join(said, " · ") + "."
	if h.linkedMoves.recordDesk(v, message, nil) != nil {
		message += " Decision history could not be saved."
	}
	return message, nil
}
