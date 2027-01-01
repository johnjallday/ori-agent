package homecategories

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/folderpath"
)

// Confirmed requires an explicit edit or an accepted assignment that's still
// present. A scanner label, First Look, or memory grant is not an interest.
func (d Document) Confirmed(name string) bool {
	if name == "" || !slices.Contains(d.Review.Categories, name) {
		return false
	}
	if slices.Contains(d.Created, name) {
		return true
	}
	for _, f := range d.Review.Folders {
		if f.Category == name && d.Corrections[f.ID] == name {
			return true
		}
	}
	return false
}

// Project is a visible First Look result, never a new search. Linked contains
// only checkouts whose two-way proof still matches the selected repository.
type Project struct {
	Folder     Location
	Marker     folderdigest.Marker
	Linked     []Location
	Restricted bool
}

func (d *Document) SoftwareProjects(ctx context.Context, b Boundary) (projects []Project, uncertain []string, partial, changed bool) {
	if categoryKind(b.Category) != "software" {
		return
	}
	saved, ok := d.Looks[b.Category]
	if !ok {
		return
	}
	b.Excluded = saved.Excluded
	changed = d.Recheck(ctx, b)
	look := d.VisibleLook(b.Category)
	partial = look.Omitted > 0
	links := map[string][]Location{}
	for _, row := range look.Rows {
		if row.Main != "" {
			links[row.Main] = append(links[row.Main], row.Location)
		} else if row.Git == "pointer" {
			uncertain = append(uncertain, filepath.Base(row.Path))
		}
	}
	for _, row := range look.Rows {
		if ctx.Err() != nil {
			return nil, nil, true, false
		}
		if row.Git == "pointer" {
			continue
		}
		marker, found := b.projectMarker(row)
		if !found {
			continue
		}
		restricted := slices.ContainsFunc(b.Excluded, func(skip Location) bool { return folderpath.RootsOverlap(skip.Path, row.Path) })
		projects = append(projects, Project{row.Location, marker, links[row.ID], restricted})
	}
	return
}

// CurrentInfo returns metadata for the directory pinned by First Look.
// Never grant a new identity to whatever currently occupies the old path.
func (b Boundary) CurrentInfo(loc Location) (os.FileInfo, error) {
	dir, err := b.open(loc)
	if err != nil {
		return nil, err
	}
	defer func() { _ = dir.Close() }()
	return dir.Stat(".")
}

// Replay fixed, already reported marker names with lstat only. Never infer a
// project from a name, source extension, glob, or an unverified .git file.
func (b Boundary) projectMarker(row Finding) (folderdigest.Marker, bool) {
	if row.Git == "directory" {
		return folderdigest.MatchMarker(".git", true)
	}
	if len(row.Reasons) == 0 {
		return folderdigest.Marker{}, false
	}
	dir, err := b.open(row.Location)
	if err != nil {
		return folderdigest.Marker{}, false
	}
	defer func() { _ = dir.Close() }()
	if _, err := dir.Lstat(".git"); !errors.Is(err, os.ErrNotExist) {
		return folderdigest.Marker{}, false
	}
	for _, marker := range folderdigest.Markers {
		if marker.Shape != folderdigest.ShapeCode || marker.Kind != folderdigest.MarkerFile ||
			!slices.Contains(row.Reasons, marker.Label+" ("+marker.Name+")") {
			continue
		}
		info, err := dir.Lstat(marker.Name)
		if err == nil && info.Mode().IsRegular() && !folderdigest.IsCloudEntry(info) {
			return marker, true
		}
	}
	return folderdigest.Marker{}, false
}
