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

func folderID(scope, identity string) string {
	if identity == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(scope+"\x00"+identity)))
}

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
	HomeLocations      []HomeLocation `json:"home_locations,omitempty"`
	Shared             Sharing        `json:"shared"`
	Revision           string         `json:"revision"`
	CanUndo            bool           `json:"can_undo"`
	Roots              []string       `json:"roots"`
	Folders            []Folder       `json:"folders"`
	Categories         []string       `json:"categories"`
	Warnings           []string       `json:"warnings,omitempty"`
	Skipped            []ScanIssue    `json:"skipped,omitempty"`
	LastRefinementSize int            `json:"last_refinement_size,omitempty"`
}

// ScanIssue belongs to the local review only. Neither sharing nor refinement
// projects these paths into the Assistant's input.
type ScanIssue struct {
	Reason string   `json:"reason"`
	Detail string   `json:"detail"`
	Paths  []string `json:"paths"`
	More   bool     `json:"more,omitempty"`
}

func scanIssues(s folderdigest.Survey) []ScanIssue {
	var issues []ScanIssue
	add := func(kind folderdigest.SurveyState, reason, detail string) {
		if gap := s.Gaps[kind]; gap != nil {
			issues = append(issues, ScanIssue{reason, detail, gap.Paths, gap.More})
		}
	}
	add(folderdigest.SurveyRefused, "Access denied", "The system blocked access to these folders.")
	add(folderdigest.SurveyUnanswered, "No response", "These folders didn’t respond in time.")
	add(folderdigest.SurveyMissing, "Unavailable", "Ori couldn’t find or reach these folders.")
	add(folderdigest.SurveyChanged, "Folder changed", "These locations changed during the scan. Check them before scanning again.")
	add(folderdigest.SurveyPassedOver, "Protected folders", "Ori excludes its own folders from scanning.")
	add(folderdigest.SurveyPartial, "Incomplete listing", "Ori couldn’t finish reading these folder listings.")
	add(folderdigest.SurveyInCloud, "Cloud-only items", "Ori skipped cloud-only folders or items here to avoid downloading them.")
	add(folderdigest.SurveyOtherDrive, "Other drives", "Ori stopped at these folders on another drive.")
	add(folderdigest.SurveyEntryLimit, "Entry limit", fmt.Sprintf("Ori stopped here after checking %d entries in a folder tree.", folderdigest.SurveyMaxEntries))
	add(folderdigest.SurveyDepthLimit, "Depth limit", fmt.Sprintf("Ori checks up to %d folder levels inside each location. It stopped before entering these deeper folders.", folderdigest.SurveyLevels))
	return issues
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
	out := Review{Roots: roots, Folders: []Folder{}, Categories: []string{}, Skipped: scanIssues(survey)}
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
			if p.Path == "" && !homeChild && p.Key != "" {
				out.Warnings = append(out.Warnings, "Couldn’t check the "+strings.ToUpper(p.Key[:1])+p.Key[1:]+" folder. This location is unavailable.")
			} else if p.Identity == "" && p.State == folderdigest.SurveyRead {
				out.Warnings = append(out.Warnings, "Couldn’t verify the identity of "+p.Path+".")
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
		id := folderID(scope, p.Identity)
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
	case partial && len(out.Skipped) == 0:
		if len(out.Warnings) == 0 {
			out.Warnings = append(out.Warnings, "Some folders could not be listed.")
		}
		out.Warnings[0] = "Partial results. " + out.Warnings[0]
	}
	return out
}
