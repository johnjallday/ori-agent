package projectlibrary

import (
	"context"
	"path/filepath"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
)

// ProjectChoice is an owner-only preview. No selection token, folder grant,
// activation receipt or model request is issued by reading it.
type ProjectChoice struct {
	Name                           string
	Files                          []string
	Folder, Blueprint, WorkspaceID string
	Version, ScanDigest            string
	Revision                       int64
}

// ChooseProject refuses an ambiguous source even if the usual quick Open
// could pick one for us. A connected row has exactly one possible outcome.
func (a *ActivationInspector) ChooseProject(ctx context.Context, scope Scope, id string) (ProjectChoice, error) {
	e, err := a.Eligibility(ctx, scope, id)
	if err != nil {
		return ProjectChoice{}, err
	}
	doc, state, err := a.library.readSnapshot(scope)
	if err != nil {
		return ProjectChoice{}, err
	}
	entry, row, ok := a.library.currentEntry(scope, doc, state, id)
	if !ok {
		return ProjectChoice{}, ErrNotCurrent
	}
	if entry.Link != nil {
		if e.State != "connected" || e.WorkspaceID == "" || row.Connection != "connected" || e.WorkspaceID != entry.Link.WorkspaceID || !a.reciprocalLink(scope, *entry.Link) {
			return ProjectChoice{}, ErrConflict
		}
		for _, other := range doc.Entries {
			if other.ID != id && other.Link != nil && other.Link.WorkspaceID == e.WorkspaceID {
				return ProjectChoice{}, ErrConflict
			}
		}
		return ProjectChoice{Name: row.Name, WorkspaceID: e.WorkspaceID}, nil
	}
	if (e.State != "review_available" && e.State != "file_choice_required") || len(e.ProjectFiles) == 0 {
		return ProjectChoice{}, ErrUnavailable
	}
	roots, _, inactive := libraryPlaces(doc, state)
	source := uniqueFolderSource(*entry, roots, inactive, "")
	if source == nil || source.RootID != e.RootID || source.RelativeFolder != e.RelativeFolder {
		return ProjectChoice{}, ErrConflict
	}
	gate := rootAccessGate(scope)
	gate.RLock()
	defer gate.RUnlock()
	root, err := a.roots.verifyConnectedRootNoGate(scope, e.RootID)
	if err != nil || root.Revision != roots[e.RootID].Revision {
		return ProjectChoice{}, ErrConflict
	}
	folder := filepath.Join(root.Path, source.songPath())
	// Attaching a folder containing another listed song or approved root
	// would also expose that song. Never promote a collection into a project.
	for _, other := range doc.Entries {
		if other.ID == id {
			continue
		}
		for _, obs := range other.Observations {
			if r, ok := roots[obs.RootID]; ok && insideProject(folder, filepath.Join(r.Path, obs.songPath())) {
				return ProjectChoice{}, ErrConflict
			}
		}
	}
	for _, r := range roots {
		if r.ID != root.ID && insideProject(folder, r.Path) {
			return ProjectChoice{}, ErrConflict
		}
	}
	template, provider, err := a.providerFor(scope, e.BlueprintID, e.ProjectFiles[0])
	if err != nil {
		return ProjectChoice{}, err
	}
	scan := projectconnection.ScanExistingProject
	if source.Project != nil {
		scan = projectconnection.ScanProjectFolder
	}
	observed, err := scan(folder, template.ProjectConnection.AttachExisting)
	if err != nil || slices.ContainsFunc(e.ProjectFiles, func(f string) bool { return !slices.Contains(observed.Candidates, f) }) {
		return ProjectChoice{}, ErrConflict
	}
	binding := ActivationBinding{EntryID: id, EntryRevision: entry.Revision, RootID: root.ID, RootRevision: root.Revision,
		RelativeFolder: source.RelativeFolder, FolderIdentity: source.FileIdentity, BlueprintID: e.BlueprintID,
		ProviderFingerprint: provider.ComponentFingerprint, ProviderGeneration: provider.EvidenceGeneration(),
		ProviderInstalledAt: provider.InstalledAt, CreatorOwnerDigest: observed.Digest}
	star := ""
	if entry.StarredAt != nil {
		star = entry.StarredAt.UTC().String()
	}
	version, err := activationDigest(scope, star, binding)
	if err != nil {
		return ProjectChoice{}, err
	}
	return ProjectChoice{Name: row.Name, Files: e.ProjectFiles, Folder: folder, Blueprint: e.BlueprintID,
		Version: version, ScanDigest: observed.Digest, Revision: doc.Revision}, nil
}

func insideProject(folder, path string) bool {
	rel, err := filepath.Rel(folder, path)
	return err != nil || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
