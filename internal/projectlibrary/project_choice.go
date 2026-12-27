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
	Version, ScanDigest, Star      string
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
	if overlapsOtherProject(folder, id, root.ID, doc.Entries, roots, inactive) {
		return ProjectChoice{}, ErrConflict
	}
	template, provider, err := a.providerFor(scope, e.BlueprintID, e.ProjectFiles[0])
	if err != nil {
		return ProjectChoice{}, err
	}
	if template.HasInvalidRuntimeRequirements() || template.HasInvalidSetupWizard() {
		return ProjectChoice{}, ErrUnavailable
	}
	if template.RuntimeRequirements != nil {
		mode, ok := template.RuntimeRequirements.Mode("file_only")
		if !ok || len(mode.Requires) != 0 || !template.HasSetupWizard() {
			return ProjectChoice{}, ErrUnavailable
		}
	}
	scan := projectconnection.ScanExistingProject
	if source.Project != nil {
		scan = projectconnection.ScanProjectFolder
	}
	observed, err := scan(folder, template.ProjectConnection.AttachExisting)
	if err != nil || !matchesProjectScan(folder, e.ProjectFiles, observed) {
		return ProjectChoice{}, ErrConflict
	}
	binding := ActivationBinding{EntryID: id, EntryRevision: entry.Revision, RootID: root.ID, RootRevision: root.Revision,
		RelativeFolder: source.RelativeFolder, FolderIdentity: source.FileIdentity, BlueprintID: e.BlueprintID,
		ProviderFingerprint: provider.ComponentFingerprint, ProviderGeneration: provider.EvidenceGeneration(),
		ProviderInstalledAt: provider.InstalledAt, CreatorOwnerDigest: observed.Digest}
	star := projectStar(entry)
	version, err := activationDigest(scope, star, binding)
	if err != nil {
		return ProjectChoice{}, err
	}
	return ProjectChoice{Name: row.Name, Files: e.ProjectFiles, Folder: folder, Blueprint: e.BlueprintID,
		Version: version, Star: star, ScanDigest: observed.Digest, Revision: doc.Revision}, nil
}

// A scanner may normalize a path before looking it up. Require exact
// equality and a complete candidate set, otherwise a new listing is needed.
func matchesProjectScan(folder string, files []string, scan projectconnection.ExistingProjectScan) bool {
	return folder == scan.Root && len(files) == len(scan.Candidates) && !slices.ContainsFunc(files, func(f string) bool { return !slices.Contains(scan.Candidates, f) })
}

func overlapsOtherProject(folder, id, rootID string, entries []Entry, roots map[string]Root, inactive map[string]bool) bool {
	// Attaching a folder containing another listed song or approved root
	// would also expose that song. Never promote a collection into a project.
	for _, other := range entries {
		if other.ID == id {
			continue
		}
		for _, obs := range other.Observations {
			if r, ok := roots[obs.RootID]; ok && r.RevokedAt == nil && !inactive[r.ID] && insideProject(folder, filepath.Join(r.Path, obs.songPath())) {
				return true
			}
		}
	}
	for _, r := range roots {
		if r.ID != rootID && r.RevokedAt == nil && !inactive[r.ID] && insideProject(folder, r.Path) {
			return true
		}
	}
	return false
}

func insideProject(folder, path string) bool {
	rel, err := filepath.Rel(folder, path)
	return err != nil || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func projectStar(e *Entry) string {
	if e.StarredAt == nil {
		return ""
	}
	return e.StarredAt.UTC().String()
}

// ProjectReview binds the downstream staffing and copy choices to this
// activation. Ordinary Open and queue activation cannot consume its token.
type ProjectReview struct {
	Choice ProjectChoice
	Digest string
}

func (s *ActivationService) ReviewProject(ctx context.Context, scope Scope, id, file, name, goal string, project ProjectReview) (ActivationReview, error) {
	if !validDigest(project.Digest) || file == "" || !slices.Contains(project.Choice.Files, file) {
		return ActivationReview{}, ErrConflict
	}
	return s.reviewPlacement(ctx, scope, id, project.Choice.Revision, file, name, goal, "home", &project)
}

func (s *ActivationService) CommitProject(ctx context.Context, scope Scope, id, token, key, digest string) (ActivationResult, error) {
	if !validDigest(digest) {
		return ActivationResult{}, ErrConflict
	}
	return s.commit(ctx, scope, id, token, key, "", digest)
}

func (a *ActivationInspector) checkProjectScan(scope Scope, root Root, b ActivationBinding) error {
	template, p, err := a.providerFor(scope, b.BlueprintID, b.ProjectFile)
	if err != nil || p.ComponentFingerprint != b.ProviderFingerprint || p.EvidenceGeneration() != b.ProviderGeneration || !p.InstalledAt.Equal(b.ProviderInstalledAt) {
		return ErrUnavailable
	}
	path := filepath.Join(root.Path, b.RelativeFolder)
	scan := projectconnection.ScanExistingProject
	if b.ProjectFolder {
		path = filepath.Join(path, b.ProjectFile)
		scan = projectconnection.ScanProjectFolder
	}
	observed, err := scan(path, template.ProjectConnection.AttachExisting)
	if err != nil || observed.Root != path || observed.Digest != b.ScanDigest {
		return ErrConflict
	}
	return nil
}

// Before resuming missing downstream writes, prove the consumed receipt,
// current source and reciprocal link still describe this run's own child.
func (a *ActivationInspector) CheckProject(scope Scope, id, token, digest, child string) error {
	gate := rootAccessGate(scope)
	gate.RLock()
	defer gate.RUnlock()
	doc, err := a.library.Read(scope)
	if err != nil {
		return err
	}
	r, ok := findReview(doc, token, "activate_project")
	e := sessionEntry(doc, id)
	if !ok || r.ConsumedAt == nil || r.Activation == nil || r.Activation.ProjectReview != digest || digest == "" ||
		r.Activation.EntryID != id || child != projectconnection.ProjectWorkspaceIDForRun(r.TargetID) ||
		e == nil || e.Link == nil || e.Link.WorkspaceID != child || !a.reciprocalLink(scope, *e.Link) ||
		e.Revision != r.EntryRevision+1 || projectStar(e) != r.Activation.StarWitness {
		return ErrConflict
	}
	b := *r.Activation
	root, err := a.roots.verifyConnectedRootNoGate(scope, b.RootID)
	if err != nil || root.Revision != b.RootRevision {
		return ErrConflict
	}
	return a.checkProjectScan(scope, root, b)
}
