package projectlibrary

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/foldermap"
)

// FolderSection is owner-only display metadata. Its ID is not a scan scope,
// collection or workspace ID and no mutation accepts it.
type FolderSection struct {
	ID         string `json:"id"`
	RootLabel  string `json:"root_label"`
	Label      string `json:"label"`
	Breadcrumb string `json:"breadcrumb,omitempty"`
	// rootID and folder are the group's folder on disk: the root it is in and
	// its path below it, in slash form. Server-only: Files turns them into a
	// place it may drop a song on (home-songs-move C16), never shown.
	rootID string
	folder string
}

func uniqueFolderSource(entry Entry, roots map[string]Root, inactive map[string]bool, inRoot string) *Observation {
	var source *Observation
	for i := range entry.Observations {
		o := &entry.Observations[i]
		root, ok := roots[o.RootID]
		if !ok || (inRoot != "" && inRoot != o.RootID) || inactive[o.RootID] || root.RevokedAt != nil || (o.Availability != "available" && o.Availability != "ambiguous") {
			continue
		}
		if source != nil {
			return nil
		}
		source = o
	}
	return source
}

func observedSection(entry Entry, roots map[string]Root, inactive map[string]bool, inRoot string, index readingIndex) *FolderSection {
	return sourceSection(uniqueFolderSource(entry, roots, inactive, inRoot), roots, index)
}

// readingGroup is the folder a confirmed reading marks as the source's group.
// ruled says a reading names groups here; group is then "" for a source that is
// itself at or above the group level.
func readingGroup(source *Observation, index readingIndex) (group string, ruled bool) {
	if source == nil || index.roots == nil {
		return "", false
	}
	reading, ok := index.roots[source.RootID]
	if !ok {
		return "", false
	}
	return reading.group(filepath.ToSlash(source.RelativeFolder))
}

// sourceSection is the reading's group where a confirmed reading names one, and
// otherwise the first folder above the source below the fed folder.
func sourceSection(source *Observation, roots map[string]Root, index readingIndex) *FolderSection {
	if source == nil {
		return nil
	}
	if group, ruled := readingGroup(source, index); ruled {
		if group == "" {
			return nil
		}
		relative := filepath.ToSlash(source.RelativeFolder)
		name, crumb := group, ""
		if cut := strings.LastIndexByte(group, '/'); cut >= 0 {
			name = group[cut+1:]
		}
		if below := strings.TrimPrefix(relative, group+"/"); below != relative {
			if cut := strings.LastIndexByte(below, '/'); cut >= 0 {
				crumb = below[:cut]
			}
		}
		id := sha256.Sum256([]byte(source.RootID + "\x00" + group))
		return &FolderSection{ID: hex.EncodeToString(id[:]), RootLabel: folderRootLabel(roots[source.RootID]), Label: name, Breadcrumb: strings.ReplaceAll(crumb, "/", " / "),
			rootID: source.RootID, folder: group}
	}
	label, crumb := foldermap.ProjectSection(filepath.ToSlash(source.RelativeFolder))
	if label == "" {
		return nil
	}
	id := sha256.Sum256([]byte(source.RootID + "\x00" + label))
	return &FolderSection{ID: hex.EncodeToString(id[:]), RootLabel: folderRootLabel(roots[source.RootID]), Label: label, Breadcrumb: strings.ReplaceAll(crumb, "/", " / "),
		rootID: source.RootID, folder: label}
}

// placementSection uses the same confirmed reading as the shelf. Its ID is a
// display correlation, not authority to create a group or read a folder.
func (d Document) placementSection(o Observation, root Root) *FolderSection {
	return sourceSection(&o, map[string]Root{root.ID: root}, d.readingIndex())
}

func folderRootLabel(root Root) string {
	rootName := filepath.Base(root.Path)
	if !validText(rootName, 255) || rootName == "." || rootName == string(filepath.Separator) {
		rootName = "Folder"
	}
	return rootName
}
