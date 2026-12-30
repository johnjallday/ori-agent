package folderagent

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

const maxInsideNames = 40

const insideInstructions = `
Use context_by_folder to understand an ambiguous parent folder. Each entry is a sample from that parent only. The child names in subfolders and filenames are clues. If a clue relates to another folder, suggest grouping the PARENT with that folder. Never put a child name in a group or infer file contents.
Before replying, check each group. Copy at least two different names exactly from folder_names. Omit any group with fewer than two matches. Start each reason with its first folder name. Mention a name from folder_names in the observation.`

// An expansion is transient. Snapshot detects a change to the names, types or
// original entries shown in the chooser. It never authorizes a read or a send.
type DocumentsInsideSelection struct {
	Folder   string   `json:"folder"`
	Snapshot string   `json:"snapshot"`
	Names    []string `json:"names"`
}

type DocumentsInsidePreview struct {
	Names    []DocumentsChild `json:"names"`
	Partial  bool             `json:"partial"`
	Snapshot string           `json:"snapshot"`
}

type DocumentsChild struct {
	Name   string `json:"name"`
	Folder bool   `json:"folder,omitempty"`
}

// Use the same one-level exclusions and bound for More options and the
// request editor. Only More options saves the dated listing to the report.
func (r *Record) listDocumentsFolder(a EverydayLook, name string) (DocumentsListing, string, error) {
	f, ok := r.Map.Folder(name)
	if !ok || f.Depth() != 1 || !safeLookName(name) {
		return DocumentsListing{}, "", ErrWrongState
	}
	page, err := workspace.ListWitnessedPage(a.Root, name, a.Identity, f.BranchWitness)
	if err != nil {
		return DocumentsListing{}, "", ErrWrongState
	}
	row := DocumentsListing{Partial: page.Incomplete || page.Truncated}
	var versions []workspace.SourceVersion
	for _, e := range page.Entries {
		if len(row.Names) >= maxInsideNames {
			row.Partial = true
			break
		}
		if !keepObserved(e) {
			row.Partial = true
			continue
		}
		row.Names = append(row.Names, ObservedName{Folder: e.Kind == "folder", Name: e.Name, Modified: e.ModTime.UTC()})
		versions = append(versions, e.Version)
	}
	return row, scopeHash([]any{a, name, f.BranchWitness, row, versions}), nil
}

// DocumentsInside lists just the requested top-level folder. No report write,
// model call, file read, or implicit inclusion of earlier listings.
func (s *Service) DocumentsInside(ctx context.Context, owner, id, revision, name string) (DocumentsInsidePreview, error) {
	var no DocumentsInsidePreview
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil || ctx.Err() != nil {
		return no, ErrWrongState
	}
	view := r.documentsSummary()
	if view.Revision != revision || !slices.Contains(view.ReviewNames, name) || !slices.Contains(view.Folders, name) {
		return no, ErrWrongState
	}
	row, snapshot, err := r.listDocumentsFolder(a, name)
	if err != nil || ctx.Err() != nil {
		return no, ErrWrongState
	}
	live, now, err := s.documentsSnapshot(owner, id)
	if err != nil || now != a || live.Revision != r.Revision || !live.currentDocumentsFolder(now, name) {
		return no, ErrWrongState
	}
	result := DocumentsInsidePreview{Partial: row.Partial, Snapshot: snapshot, Names: make([]DocumentsChild, 0, len(row.Names))}
	for _, entry := range row.Names {
		result.Names = append(result.Names, DocumentsChild{Name: entry.Name, Folder: entry.Folder})
	}
	return result, nil
}

type documentsFolderContext struct {
	Folder     string   `json:"folder"`
	Subfolders []string `json:"subfolders,omitempty"`
	Filenames  []string `json:"filenames,omitempty"`
	Partial    bool     `json:"partial,omitempty"`
}

// Rebuild the model input from witnessed names on preview, send and return.
// Keep the top-level batch as the sole authority for coverage and membership.
func (r *Record) namesPayload(ctx context.Context, a EverydayLook, batch documentsNamesInput, selection DocumentsSelection) (string, bool) {
	if len(selection.Inside) > len(batch.Folders) || !r.currentDocumentsBatch(a, batch) {
		return "", false
	}
	count, remaining := len(selection.Names), maxReviewBytes
	for _, name := range selection.Names {
		remaining -= len(name)
	}
	var groups []documentsFolderContext
	seen := make(map[string]bool)
	for _, pick := range selection.Inside {
		count += len(pick.Names)
		if ctx.Err() != nil || count > maxReviewNames || len(pick.Names) == 0 || len(pick.Names) > maxInsideNames ||
			seen[pick.Folder] || !slices.Contains(batch.Folders, pick.Folder) {
			return "", false
		}
		seen[pick.Folder] = true
		row, snapshot, err := r.listDocumentsFolder(a, pick.Folder)
		if err != nil || snapshot != pick.Snapshot {
			return "", false
		}
		wanted := make(map[string]bool, len(pick.Names))
		for _, name := range pick.Names {
			remaining -= len(name)
			if remaining < 0 || wanted[name] {
				return "", false
			}
			wanted[name] = true
		}
		group := documentsFolderContext{Folder: pick.Folder, Partial: row.Partial || len(pick.Names) < len(row.Names)}
		for _, item := range row.Names {
			if !wanted[item.Name] {
				continue
			}
			delete(wanted, item.Name)
			if item.Folder {
				group.Subfolders = append(group.Subfolders, item.Name)
			} else {
				group.Filenames = append(group.Filenames, item.Name)
			}
		}
		if len(wanted) != 0 {
			return "", false
		}
		groups = append(groups, group)
	}
	body, err := json.Marshal(struct {
		Folders []string                 `json:"folder_names"`
		Context []documentsFolderContext `json:"context_by_folder,omitempty"`
		Files   []string                 `json:"loose_files"`
		Partial bool                     `json:"partial"`
	}{batch.Folders, groups, batch.Files, batch.Partial})
	return string(body), err == nil && ctx.Err() == nil
}
