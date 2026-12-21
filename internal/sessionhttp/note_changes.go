package sessionhttp

import (
	"strings"

	"github.com/johnjallday/ori-agent/internal/session"
)

// Send changed passages, not a second full document or the clipped preview.
// Pointers distinguish a deleted blank line from a pure insertion.
type noteChange struct {
	Name    bool    `json:"name,omitempty"`
	Removed *string `json:"removed,omitempty"`
	Added   *string `json:"added,omitempty"`
}

func noteChanges(before, after session.NoteVersion) []noteChange {
	var changes []noteChange
	if before.Name != after.Name {
		changes = append(changes, noteChange{Name: true, Removed: &before.Name, Added: &after.Name})
	}
	if before.Content == after.Content {
		return changes
	}
	a, b := strings.Split(before.Content, "\n"), strings.Split(after.Content, "\n")
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && a[len(a)-1] == b[len(b)-1] {
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	block := func(lines []string) *string {
		if len(lines) == 0 {
			return nil
		}
		s := strings.Join(lines, "\n")
		return &s
	}
	// Bound the longest-common-subsequence table on very large rewrites.
	// Fall back to one complete replacement, never drop the tail of a note.
	width := len(b) + 1
	if len(a) == 0 || len(b) == 0 || len(a)+1 > 250000/width {
		return append(changes, noteChange{Removed: block(a), Added: block(b)})
	}
	lcs := make([]int, (len(a)+1)*width)
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			k := i*width + j
			if a[i] == b[j] {
				lcs[k] = 1 + lcs[k+width+1]
			} else {
				lcs[k] = max(lcs[k+1], lcs[k+width])
			}
		}
	}
	for i, j := 0, 0; i < len(a) || j < len(b); {
		if i < len(a) && j < len(b) && a[i] == b[j] {
			i++
			j++
			continue
		}
		startA, startB := i, j
		for i < len(a) || j < len(b) {
			k := i*width + j
			if i < len(a) && j < len(b) && a[i] == b[j] {
				break
			}
			if j == len(b) || (i < len(a) && lcs[k+width] >= lcs[k+1]) {
				i++
			} else {
				j++
			}
		}
		changes = append(changes, noteChange{Removed: block(a[startA:i]), Added: block(b[startB:j])})
	}
	return changes
}
