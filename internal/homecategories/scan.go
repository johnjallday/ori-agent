// Package homecategories keeps a private, virtual index of the user's folders.
// It has no workspace, file-content, model or tool access.
package homecategories

import (
	"crypto/sha256"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

type Folder struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Category string `json:"category"`
}

// HomeLocation names a selectable top-level directory. The browser can only
// return the opaque key, never the path to enumerate.
type HomeLocation struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

type Review struct {
	HomeLocations []HomeLocation `json:"home_locations,omitempty"`
	Shared        Sharing        `json:"shared"`
	Revision      string         `json:"revision"`
	CanUndo       bool           `json:"can_undo"`
	Roots         []string       `json:"roots"`
	Folders       []Folder       `json:"folders"`
	Categories    []string       `json:"categories"`
	Warnings      []string       `json:"warnings,omitempty"`
}

func label(p folderdigest.SurveyPlace, child bool) string {
	// Never use the name of a standard location alone as evidence. A
	// Documents folder full of music projects isn't itself a project.
	if child {
		for _, word := range strings.FieldsFunc(strings.ToLower(p.Name), func(r rune) bool { return !unicode.IsLetter(r) }) {
			switch word {
			case "tax", "taxes", "taxation":
				return "Tax"
			case "music", "songs", "albums", "audio", "recordings", "mixes", "beats":
				return "Music"
			case "software", "code", "repos", "repositories", "programming":
				return "Software"
			case "pictures", "photos", "photography":
				return "Photos"
			case "movies", "videos", "films":
				return "Video"
			case "receipts", "invoices", "finance", "banking":
				return "Finance"
			case "writing", "manuscripts", "drafts":
				return "Writing"
			case "notes":
				return "Notes"
			}
		}
	}
	counts := map[string]int{}
	holds := p.Holds
	if p.Key != "" {
		holds = p.Direct
	}
	for _, h := range holds {
		switch h.Shape {
		case folderdigest.ShapeCode:
			counts["Software"] += h.Count
		case folderdigest.ShapeAudio:
			counts["Music"] += h.Count
		case folderdigest.ShapeManuscript:
			counts["Writing"] += h.Count
		case folderdigest.ShapeNotes:
			counts["Notes"] += h.Count
		}
	}
	for ext, n := range p.FileTypes {
		switch ext {
		case ".mp3", ".flac", ".aiff", ".aif", ".m4a", ".wav", ".mid", ".midi", ".ogg":
			counts["Music"] += n
		case ".go", ".rs", ".py", ".js", ".ts", ".java", ".cpp", ".swift", ".rb":
			counts["Software"] += n
		case ".heic", ".jpg", ".jpeg", ".png", ".raw", ".dng":
			counts["Photos"] += n
		case ".mov", ".mp4", ".mkv", ".avi":
			counts["Video"] += n
		}
	}
	best, total, result := 0, 0, ""
	for kind, n := range counts {
		total += n
		if n > best {
			best, result = n, kind
		}
	}
	if best*2 <= total {
		return ""
	}
	return result
}

// FromSurvey works before WorkspaceHints. Every listed child is eligible,
// including an empty Tax Returns folder without a single project marker.
func FromSurvey(scope string, roots []string, survey folderdigest.Survey) Review {
	out := Review{Roots: roots, Folders: []Folder{}, Categories: []string{}}
	seen, groups := map[string]bool{}, map[string]bool{}
	selected := map[string]bool{}
	for _, p := range survey.Places {
		if p.Key != "" && p.Path != "" {
			selected[p.Path] = true
		}
	}
	partial := survey.LeftOut.Unfinished > 0 || survey.LeftOut.Refused > 0 || survey.LeftOut.Cloud || survey.LeftOut.Drives || survey.LeftOut.Deeper
	for _, p := range survey.Places {
		homeChild := strings.HasPrefix(p.Key, "home:")
		if p.State != folderdigest.SurveyRead {
			partial = true
		}
		if p.Unlisted || p.Identity == "" || (p.State != folderdigest.SurveyRead && p.State != folderdigest.SurveyPartial) {
			if homeChild {
				out.Warnings = append(out.Warnings, "Couldn’t check a selected Home folder.")
			} else if p.Key != "" {
				out.Warnings = append(out.Warnings, "Couldn’t check the "+strings.ToUpper(p.Key[:1])+p.Key[1:]+" folder.")
			}
			partial = true
			continue
		}
		if seen[p.Identity] {
			continue
		}
		// The survey reserves selected roots before walking children. A
		// nested root must still appear once as a child of its parent.
		child := homeChild || p.Key == "" || selected[filepath.Dir(p.Path)]
		kind := label(p, child)
		if !child && kind == "" {
			continue
		}
		seen[p.Identity] = true
		if kind != "" {
			groups[kind] = true
		}
		id := fmt.Sprintf("%x", sha256.Sum256([]byte(scope+"\x00"+p.Identity)))
		out.Folders = append(out.Folders, Folder{ID: id, Path: p.Path, Category: kind})
	}
	for kind := range groups {
		out.Categories = append(out.Categories, kind)
	}
	sort.Strings(out.Categories)
	switch {
	case survey.End == folderdigest.SurveyStopped:
		out.Warnings = append(out.Warnings, "Scan stopped. Results may be incomplete.")
	case survey.End == folderdigest.SurveyTimedOut:
		out.Warnings = append(out.Warnings, "Time ran out. These results are incomplete.")
	case partial:
		out.Warnings = append(out.Warnings, "Partial results. Some folders or files couldn’t be checked.")
	}
	return out
}
