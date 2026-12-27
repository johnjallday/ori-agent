package projectlibrary

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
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
	scanCtx, cancel := context.WithTimeout(ctx, r.budget())
	defer cancel()
	// parentHeld is what the folder a queued folder sits in directly holds,
	// for the backup-folder rule.
	type dir struct {
		rel, id    string
		depth      int
		parentHeld map[string]bool
	}
	queue := []dir{{id: root.FileIdentity}}
	backups := map[string]bool{}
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
		held := heldFormats(rows)
		// An app's own backup folder is listed only to tell: it is no song, and
		// nothing inside it is looked at (IsBackupFolder). The folder the scan
		// starts in is never one.
		if next.rel != "" && folderdigest.IsBackupFolder(filepath.Base(next.rel), held, next.parentHeld) {
			backups[next.rel] = true
			d.SkippedOther++
			continue
		}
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
				queue = append(queue, dir{rel, row.Identity, next.depth + 1, held})
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return Discovery{}, err
	}
	// A backup folder is no folder to scan on its own either.
	if len(backups) > 0 {
		d.KnownScopes = slices.DeleteFunc(d.KnownScopes, func(known ObservedScope) bool { return backups[known.RelativeFolder] })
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

// TreeCheck is the scope the owner confirmed when asking for changes. This
// check returns only whether the ordinary scan review is needed. It grants
// neither a scan receipt nor authority to apply a split.
type TreeCheck struct {
	Confirm      bool   `json:"confirm"`
	RootRevision int64  `json:"root_revision"`
	Scope        string `json:"scope"`
	MaxEntries   int    `json:"max_entries"`
}

// TreeUnchanged avoids spending a permanent scan and triggering the manager
// when a check sees exactly the same listing. It uses only file metadata.
func (r *Roots) TreeUnchanged(ctx context.Context, scope Scope, id string, expected int64, check TreeCheck) (bool, error) {
	doc, state, err := r.library.readSnapshot(scope)
	if err != nil {
		return false, err
	}
	disclosure, limit := TreeScanDisclosure(state.GetSongDetailsConsent())
	if !check.Confirm || doc.Revision != expected || check.Scope != disclosure || check.MaxEntries != limit {
		return false, ErrConflict
	}
	root, err := r.VerifyConnectedRoot(scope, id)
	if err != nil {
		return false, err
	}
	if root.Revision != check.RootRevision {
		return false, ErrConflict
	}
	// A first listing, a shallow scan or a partial result needs an actual
	// tree listing, even if it would find no songs at all.
	var prior *Scan
	for i := len(doc.Scans) - 1; i >= 0; i-- {
		scan := &doc.Scans[i]
		if scan.RootID != id {
			continue
		}
		// The overview may still show a cut-off scan from a prior process.
		// Never let a new live scan be interrupted under that old disclosure.
		if scan.Status == "running" && !scan.CutOff(r.library.now().UTC()) {
			return false, ErrConflict
		}
		if prior == nil {
			prior = scan
		}
	}
	if prior == nil || prior.RootRevision != root.Revision || prior.Status != "complete" || !prior.IncludeSubfolders {
		return false, nil
	}
	found, err := r.discoverTree(ctx, scope, root)
	if err != nil || found.PartialReason != "" {
		return false, err
	}
	seen := map[string]Observation{}
	for _, entry := range doc.Entries {
		for _, o := range entry.Observations {
			if o.RootID == id && (o.Availability == "available" || o.Availability == "ambiguous") && prior.covers(o.RelativeFolder) {
				seen[o.placeKey()] = o
			}
		}
	}
	for _, c := range songCandidates(doc, root, found.Candidates) {
		o := c.observation(root, *prior, found)
		before, ok := seen[o.placeKey()]
		if !ok || observationChanged(before, o) || !before.FileModifiedAt.Equal(o.FileModifiedAt) || !sameFactsSources(before, c) {
			return false, nil
		}
		delete(seen, o.placeKey())
	}
	if len(seen) != 0 {
		return false, nil
	}
	// A comparison can take several seconds. A different revision or
	// permission while it ran cannot be acknowledged as unchanged.
	fresh, current, err := r.library.readSnapshot(scope)
	if err != nil {
		return false, err
	}
	now, _ := TreeScanDisclosure(current.GetSongDetailsConsent())
	if fresh.Revision != expected || now != disclosure {
		return false, ErrConflict
	}
	if _, err := r.VerifyConnectedRoot(scope, id); err != nil {
		return false, err
	}
	return true, nil
}

// sameFactsSources checks exactly the saved files keepFacts would reuse.
// A folder and its newest save time can both survive a file replacement.
func sameFactsSources(before Observation, candidate Candidate) bool {
	if before.Facts != nil && (candidate.DatedFile == nil || !before.Facts.ReadFrom.sameFile(*candidate.DatedFile)) {
		return false
	}
	for _, other := range before.OtherFacts {
		if candidate.DatedFile != nil && other.ReadFrom.File == candidate.DatedFile.File {
			return false
		}
		if !slices.ContainsFunc(candidate.Files, other.ReadFrom.sameFile) {
			return false
		}
	}
	return true
}
