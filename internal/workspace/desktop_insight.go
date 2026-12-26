package workspace

import (
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// DesktopInsight names a possible working set, never an instruction or a
// cleanup selection. The first-look ticket and the live desk use the same test.
type DesktopInsight struct {
	Observation string   `json:"observation"`
	Name        string   `json:"name,omitempty"`
	Members     []string `json:"members,omitempty"`
}

var desktopSuffix = regexp.MustCompile(`(?i)[ _.-]+(?:v(?:er(?:sion)?)?[ _.-]*[0-9]+|[0-9]+|notes?|draft|final|mix|copy)$`)

// SuggestDesktop uses only the supplied top-level names and modification
// times. Don't infer a project from a common first word or capture timestamps.
func SuggestDesktop(entries []DirectoryEntry, now time.Time) DesktopInsight {
	type family struct {
		label  string
		latest time.Time
		names  []string
	}
	families := map[string]*family{}
	var latest DirectoryEntry
	var best *family
	captures := 0
	for _, e := range entries {
		if e.Kind != "file" || e.ModTime.After(now) || e.Version.Placeholder {
			continue
		}
		if folderdigest.IsScreenshotName(e.Name) {
			captures++
			continue
		}
		if e.ModTime.After(latest.ModTime) {
			latest = e
		}
		if e.ModTime.Before(now.Add(-7 * 24 * time.Hour)) {
			continue
		}
		stem := strings.TrimSuffix(e.Name, filepath.Ext(e.Name))
		stem = strings.Join(strings.Fields(strings.TrimRight(desktopSuffix.ReplaceAllString(stem, ""), " -_.")), " ")
		key := strings.ToLower(stem)
		if len([]rune(key)) < 3 || !strings.ContainsFunc(key, unicode.IsLetter) || slices.Contains([]string{"new", "untitled", "export", "document", "screenshot", "copy"}, key) {
			continue
		}
		f := families[key]
		if f == nil {
			f = &family{label: stem}
			families[key] = f
		}
		f.names = append(f.names, e.Name)
		if e.ModTime.After(f.latest) {
			f.latest = e.ModTime
		}
		if len(f.names) >= 2 && len(f.names) <= maxLinkedMoveItems && (best == nil || f.latest.After(best.latest)) {
			best = f
		}
	}
	if best != nil && len(best.names) <= maxLinkedMoveItems {
		slices.Sort(best.names)
		return DesktopInsight{Name: best.label, Members: best.names, Observation: fmt.Sprintf("%d files share “%s” and changed in the past week. Are you working on them together?", len(best.names), best.label)}
	}
	if captures > 0 {
		return DesktopInsight{Observation: fmt.Sprintf("I found %d possible screen captures by name. Review them by date before clearing space.", captures)}
	}
	if latest.Name != "" {
		return DesktopInsight{Observation: fmt.Sprintf("“%s” changed on %s. I couldn’t find a clear group from recent names alone.", latest.Name, latest.ModTime.Format("2 Jan 2006"))}
	}
	return DesktopInsight{Observation: "No eligible loose files to suggest here. Folders and anything I couldn’t check stay separate."}
}
