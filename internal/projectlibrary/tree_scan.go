package projectlibrary

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// A separately reviewed library listing, not an expansion of a root/scope token.
// One entry/time budget covers the entire tree. Only server-observed names
// and identities enter the pinned, no-follow walker. Never descend into DAW
// packages, backup trees or hidden/ignored folders to infer extra projects.
const treeDepthLimit = 12

func treeExcluded(name string) bool {
	marker, ok := folderdigest.MatchMarker(name, true)
	return strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".icloud") || ignoredFolders[name] || strings.EqualFold(name, "Backups") || (ok && marker.ProjectFormat != "")
}

func (r *Roots) discoverTree(ctx context.Context, scope Scope, root Root) (Discovery, error) {
	d := Discovery{RootID: root.ID, RootRevision: root.Revision, StartedAt: r.library.now().UTC()}
	scanCtx, cancel := context.WithTimeout(ctx, folderdigest.DefaultBudget)
	defer cancel()
	type dir struct {
		rel, id string
		depth   int
	}
	queue := []dir{{id: root.FileIdentity}}
	for len(queue) > 0 {
		next := queue[0]
		queue = queue[1:]
		remaining := scanEntryLimit - d.EntriesSeen
		if remaining <= 0 {
			d.PartialReason = "entries"
			break
		}
		rows, partial, err := r.readDirectoryWithIdentity(scanCtx, scope, root.ID, next.rel, next.id, remaining)
		if ctx.Err() != nil {
			return Discovery{}, ctx.Err()
		}
		if errors.Is(scanCtx.Err(), context.DeadlineExceeded) {
			d.PartialReason = "time"
			break
		}
		if err != nil {
			if next.rel == "" {
				return Discovery{}, err
			}
			d.PartialReason = "unreadable_or_unavailable"
			d.SkippedOther++
			continue
		}
		if partial {
			d.PartialReason = "entries_or_unreadable"
		}
		d.EntriesSeen += len(rows)
		if candidate, ok := recognizedProject(next.rel, next.id, rows); ok {
			d.Candidates = append(d.Candidates, candidate)
		}
		for _, row := range rows {
			switch {
			case row.IsLink:
				d.SkippedLinks++
			case row.Unreadable, strings.HasPrefix(row.Name, "."), strings.HasSuffix(row.Name, ".icloud"):
				d.SkippedOther++
			case !row.IsDir:
				continue
			case treeExcluded(row.Name):
				d.SkippedOther++
			default:
				rel := filepath.Join(next.rel, row.Name)
				if !validRelative(rel) || row.Identity == "" {
					d.PartialReason = "invalid_folder"
					d.SkippedOther++
					continue
				}
				d.KnownScopes = append(d.KnownScopes, ObservedScope{RelativeFolder: rel, FileIdentity: row.Identity})
				if next.depth >= treeDepthLimit {
					d.PartialReason = "depth"
					d.SkippedOther++
					continue
				}
				queue = append(queue, dir{rel, row.Identity, next.depth + 1})
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return Discovery{}, err
	}
	if live, err := r.VerifyConnectedRoot(scope, root.ID); err != nil || live.Revision != root.Revision {
		return Discovery{}, ErrUnavailable
	}
	return d, nil
}

// A complete tree result can mark an old project missing inside its coverage,
// never inside an excluded folder. A partial scan never marks unseen rows.
func (s Scan) covers(relative string) bool {
	if !s.IncludeSubfolders {
		return scanCoversFolder(s.Scope, relative)
	}
	for _, part := range strings.Split(filepath.ToSlash(relative), "/") {
		if treeExcluded(part) {
			return false
		}
	}
	return true
}
