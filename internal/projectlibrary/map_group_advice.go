package projectlibrary

import (
	"sort"
	"strings"
)

// MapGroupAdvice is an inert suggestion to group the owner's eventual picks
// from a shared shelf section. It does not select songs, files or a parent.
type MapGroupAdvice struct {
	Section string `json:"section"`
	Reason  string `json:"reason"`
}

// The manager sees only bounded sets of opaque peer IDs from this exact scan,
// not paths, workspace IDs or an invented story about an album.
func scanGroupPeers(doc Document, scanID string) map[string][]string {
	groups := map[string][]string{}
	if doc.Digest == nil || scanID == "" || scanID != doc.Digest.ScanID {
		return groups
	}
	rootID := doc.Digest.RootID
	var root Root
	for _, r := range doc.Roots {
		if r.ID == rootID && r.RevokedAt == nil {
			root = r
			break
		}
	}
	if root.ID == "" {
		return groups
	}
	roots := map[string]Root{rootID: root}
	index := doc.readingIndex()
	n := 0
	for _, e := range doc.KeptEntries() {
		o := observationFor(e, rootID)
		if e.Link != nil || o == nil || o.ScanID != scanID {
			continue
		}
		n++
		if section := sourceSection(o, roots, index); section != nil {
			groups[section.ID] = append(groups[section.ID], e.ID)
		}
		if n == 12 {
			break
		}
	}
	for id, peers := range groups {
		if len(peers) < 2 {
			delete(groups, id)
		}
	}
	return groups
}

func scanGroupingPrompt(doc Document, scanID string) string {
	var lines []string
	for _, ids := range scanGroupPeers(doc, scanID) {
		lines = append(lines, strings.Join(ids, ", "))
	}
	if len(lines) == 0 {
		return ""
	}
	sort.Strings(lines)
	return " These sets of entry IDs share a source folder: [" + strings.Join(lines, "]; [") + "]. If grouping selected songs from a set would help the owner navigate the Map, add an optional group_reason to a project review for one member. Explain why in one short sentence; do not infer a release or choose a destination."
}
