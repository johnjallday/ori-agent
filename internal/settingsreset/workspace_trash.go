package settingsreset

import (
	"context"
	"os"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/workspace"
	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

// The inventory is compact so a group with many members needs only one
// rename and one identity. Its digest also binds every child and linked path.
type workspaceTrashEvidence struct {
	Root      string          `json:"root"`
	RootID    archiveIdentity `json:"root_id"`
	Trash     string          `json:"trash"`
	Inventory string          `json:"inventory"`
	Folders   []trashFolder   `json:"folders"`
}

type trashFolder struct {
	Slug     string          `json:"slug"`
	Identity archiveIdentity `json:"identity"`
	Contents string          `json:"contents"`
}

func reviewWorkspaceFolders(ctx context.Context, owners Owners, plan *resolvedPlan, trash bool) {
	review := &WorkspaceFolderReview{Trash: trash, Folders: []string{}}
	plan.Preview.WorkspaceFolders = review
	root, err := configuredArchiveWorkspaceRoot(owners.Config)
	if err != nil || owners.Workspaces == nil || owners.Database == nil || owners.Vaults == nil {
		review.Notice = "There is no confirmed Workspace Directory available to clear. Workspace folders will stay in place."
		return
	}
	review.Root = root
	live := owners.Workspaces.RegisteredFolderPaths()
	review.Kept = len(live)
	if !trash {
		return
	}
	actual, err := resolvePath(owners.Workspaces.BasePath())
	if err != nil || actual != root || !slices.Contains(plan.Evidence.ProtectedPaths, root) {
		review.Notice = "Ori could not verify the Workspace Directory. All workspace folders will stay in place."
		return
	}
	inventory, err := database.InspectResetWorkspaces(ctx, owners.Database.DB)
	if err != nil {
		review.Notice = "Ori could not verify the registered workspaces. All workspace folders will stay in place."
		return
	}
	if len(inventory.Records) == 0 {
		return
	}
	target, err := systemTrashPaths()
	if err != nil || !trashDisjoint(target, *plan) || !target.available(root) {
		review.Notice = "System Trash is unavailable here. Workspace folders will stay in place."
		return
	}
	evidence := &workspaceTrashEvidence{Root: root, Trash: target.files, Inventory: archiveHash(inventory)}
	entry, err := archiveEntryPath(root)
	if err != nil || !entry.Directory || !entry.Identity.valid() {
		review.Notice = "The Workspace Directory could not be verified. Workspace folders will stay in place."
		return
	}
	evidence.RootID = entry.Identity
	for _, record := range inventory.Records {
		if record.Parent != "" || !record.Native || !workspace.IsCanonicalWorkspaceSlug(record.Slug) || workspace.IsReservedTopLevelSlug(record.Slug) {
			continue
		}
		members, ok := trashMembers(inventory, record.Slug)
		if !ok {
			continue
		}
		source := filepath.Join(root, record.Slug)
		if !liveMembersMatch(ctx, source, live, members) || !safeTrashSource(ctx, source, root, *plan, inventory.Linked, members) {
			continue
		}
		item, err := archiveEntryPath(source)
		if err != nil || !item.Directory || !item.Identity.valid() || item.Owner != archiveOwner() || item.Mount != entry.Mount || item.Identity.Device != entry.Identity.Device {
			continue
		}
		if !target.unoccupied(trashName(plan.Preview.OperationID, record.Slug)) {
			continue
		}
		digest, err := managedTreeDigest(ctx, source, item, members)
		if err != nil {
			continue
		}
		evidence.Folders = append(evidence.Folders, trashFolder{record.Slug, item.Identity, digest})
		review.Kept -= len(members)
		review.Folders = append(review.Folders, record.Slug)
	}
	if len(evidence.Folders) == 0 {
		return
	}
	plan.Evidence.WorkspaceTrash = evidence
	// Keep the review and receipt consistent with the exception to the protected root.
	for i := range plan.Preview.Categories {
		category := &plan.Preview.Categories[i]
		if category.ID == CategoryAppRecords {
			category.Description = "Clear local conversations, profiles, notes, plans, jobs, reviews, search and workspace settings. Disconnect workspaces and vaults. Move only the listed workspace folders to Trash with their saved history. Keep linked documents and vault packages."
		}
		for n := range category.Retained {
			if category.Retained[n].DisplayPath == root {
				category.Retained[n].Reason = "Keep the directory and all contents except the reviewed workspace folders and separately listed removals."
			}
		}
	}
}

// Build the complete native subtree from SQLite, never from a scan. A mixed
// group stays intact, even if only one child lacks native ownership.
func trashMembers(inventory database.ResetWorkspaceInventory, slug string) (map[string]database.ResetWorkspace, bool) {
	children := map[string][]database.ResetWorkspace{}
	for _, record := range inventory.Records {
		children[record.Parent] = append(children[record.Parent], record)
	}
	members := map[string]database.ResetWorkspace{}
	var visit func(database.ResetWorkspace, string, int) bool
	visit = func(record database.ResetWorkspace, rel string, depth int) bool {
		if !record.Native || !workspacecontinuity.ValidID(record.ID) || !workspace.IsCanonicalWorkspaceSlug(record.Slug) ||
			depth > workspace.MaxNestingDepth || (record.Kind != "workspace" && record.Kind != "group") ||
			!slices.Contains([]string{"active", "completed", "failed", "cancelled"}, record.Status) {
			return false
		}
		if _, exists := members[rel]; exists {
			return false
		}
		members[rel] = record
		for _, child := range children[record.ID] {
			if !visit(child, filepath.Join(rel, workspace.SubWorkspacesDir, child.Slug), depth+1) {
				return false
			}
		}
		return true
	}
	for _, r := range children[""] {
		if r.Slug == slug && !visit(r, ".", 0) {
			return nil, false
		}
	}
	return members, len(members) > 0
}

func liveMembersMatch(ctx context.Context, source string, live map[string]string, members map[string]database.ResetWorkspace) bool {
	for rel, record := range members {
		path := filepath.Join(source, rel)
		registered, err := resolvePath(live[record.ID])
		if err != nil || registered != path || verifyNativeFolder(ctx, path, record) != nil {
			return false
		}
	}
	for id, path := range live {
		resolved, err := resolvePath(path)
		if err != nil {
			return false
		}
		if !pathsOverlap(source, resolved) {
			continue
		}
		rel, err := filepath.Rel(source, resolved)
		if err != nil || members[rel].ID != id {
			return false
		}
	}
	return true
}

func safeTrashSource(ctx context.Context, source, root string, plan resolvedPlan, linked []database.ResetWorkspaceLink, members map[string]database.ResetWorkspace) bool {
	if len(source) > 4096 || pathsOverlap(source, plan.Installation) || plan.Evidence.overlapsLinkedPlugin(source) {
		return false
	}
	for _, p := range plan.Evidence.ProtectedPaths {
		if p != root && pathsOverlap(source, p) {
			return false
		}
	}
	// For a new local record awaiting continuity preparation we also
	// require its explicit self-reference. A folder name never suffices.
	needsPrimary := map[string]bool{}
	owned := map[string]string{}
	for rel, record := range members {
		dir := filepath.Join(source, rel)
		owned[dir] = record.ID
		if record.Kind == "group" {
			owned[filepath.Join(dir, "files")] = record.ID
		} else if record.Project != "" && filepath.Dir(record.Project) == dir {
			// verifyNativeFolder also checks the project against workspace.json.
			owned[record.Project] = record.ID
		}
		if record.NeedsPrimary {
			needsPrimary[record.ID] = true
		}
	}
	for _, link := range linked {
		p := link.Path
		if ctx.Err() != nil || !filepath.IsAbs(p) {
			return false
		}
		resolved, err := resolvePath(p)
		if err != nil {
			return false
		}
		// A scaffold keeps its own root as a secondary reference. Only its
		// own primary folder can stand in for a pending native attachment.
		if link.WorkspaceID != "" && owned[resolved] == link.WorkspaceID && p == resolved {
			if link.Primary {
				delete(needsPrimary, link.WorkspaceID)
			}
			continue
		}
		if pathsOverlap(source, resolved) {
			return false
		}
	}
	return len(needsPrimary) == 0
}

func (e resolvedEvidence) overlapsLinkedPlugin(path string) bool {
	if e.Plugins != nil {
		for _, item := range e.Plugins.Items {
			if item.Managed || item.InstallRoot == "" {
				continue
			}
			source, err := resolvePath(item.InstallRoot)
			if err != nil || pathsOverlap(path, source) || pathsOverlap(path, item.InstallRoot) {
				return true
			}
		}
	}
	return false
}

func trashDisjoint(target trashPaths, plan resolvedPlan) bool {
	for _, dir := range []string{target.files, target.info} {
		if dir == "" {
			continue
		}
		if pathsOverlap(dir, plan.Installation) || plan.Evidence.overlapsLinkedPlugin(dir) {
			return false
		}
		for _, path := range plan.Evidence.ProtectedPaths {
			if pathsOverlap(dir, path) {
				return false
			}
		}
	}
	return true
}

func (e resolvedEvidence) digestTrashRemainder(ctx context.Context) (string, error) {
	trash := e.WorkspaceTrash
	skips := []string{e.AgentsFolder, e.SkillsFolder}
	for _, folder := range trash.Folders {
		skips = append(skips, filepath.Join(trash.Root, folder.Slug))
	}
	return inspectProtectedTree(ctx, trash.Root, skips, []string{e.PluginList}, treeInspection{sizelessDir: trash.Root})
}

func (e resolvedEvidence) trashRemainderIntact(ctx context.Context) bool {
	trash := e.WorkspaceTrash
	root, err := archiveEntryPath(trash.Root)
	if err != nil || root.Identity != trash.RootID {
		return false
	}
	digest, err := e.digestTrashRemainder(ctx)
	if err != nil || digest != e.trashRemainder {
		return false
	}
	if e.trashPartial {
		return true
	}
	for _, f := range trash.Folders {
		if _, err := os.Lstat(filepath.Join(trash.Root, f.Slug)); !os.IsNotExist(err) {
			return false
		}
	}
	return true
}
