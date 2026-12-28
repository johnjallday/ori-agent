package settingsreset

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/durable"
	"github.com/johnjallday/ori-agent/internal/resetstate"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// Rebuild authority from the installation before settings or app records
// can be cleared. After verification the Trash belongs to the user again.
func validateTrashRecoveryScope(ctx context.Context, j *journal, settings string, report database.ResetInspection) error {
	if j.Trash == nil {
		return nil
	}
	evidence := &j.Plan.Evidence
	e := evidence.WorkspaceTrash
	if j.Trash.Stage == archiveVerified {
		evidence.trashRemainder = j.Trash.Remainder
		return nil
	}
	cfg := config.NewManager(settings)
	if err := cfg.Load(); err != nil {
		return err
	}
	root, err := configuredArchiveWorkspaceRoot(cfg)
	if err != nil || root != e.Root {
		return ErrScopeChanged
	}
	target, err := systemTrashPaths()
	if err != nil || target.files != e.Trash || !trashDisjoint(target, j.Plan) || !target.available(root) {
		return ErrScopeChanged
	}
	inventory, err := database.InspectResetWorkspacesFile(ctx, evidence.DatabasePath)
	if err != nil || archiveHash(inventory) != e.Inventory {
		return ErrScopeChanged
	}
	managed := config.ResolveVaultRoot(cfg.GetVaultRoot())
	store := vault.NewStore(nil, vault.StoreOptions{VaultFilesBaseDir: j.Plan.Installation, ManagedVaultRoot: managed})
	protected := append([]database.ResetWorkspaceLink{{Path: managed}}, inventory.Linked...)
	for _, path := range report.VaultPaths {
		protected = append(protected, database.ResetWorkspaceLink{Path: store.RetainedPath(path)})
	}
	entry, err := archiveEntryPath(root)
	if err != nil || entry.Identity != e.RootID {
		return ErrScopeChanged
	}
	for _, folder := range e.Folders {
		source := filepath.Join(root, folder.Slug)
		members, ok := trashMembers(inventory, folder.Slug)
		if !ok || !safeTrashSource(ctx, source, root, j.Plan, protected, members) {
			return ErrScopeChanged
		}
		if j.Trash.Stage == archivePending && !target.unoccupied(trashName(j.Operation.ID, folder.Slug)) {
			return ErrScopeChanged
		}
	}
	j.trashInventory = inventory
	if j.Trash.Stage == archiveIntent {
		// The whole-root fingerprint may now differ. Prove every reviewed
		// member is intact at exactly one location before using the remainder.
		parents, err := openArchiveParents(e.Root, e.Trash)
		if err != nil {
			return err
		}
		defer parents.close()
		if err := j.verifyTrashBatch(ctx, parents, target, false); err != nil {
			return err
		}
		evidence.trashRemainder = j.Trash.Remainder
		evidence.trashPartial = true
	}
	return nil
}

func (j *journal) trashMove(f trashFolder) hqArchiveEvidence {
	e := j.Plan.Evidence.WorkspaceTrash
	return hqArchiveEvidence{Slug: f.Slug, Root: e.Root, Source: filepath.Join(e.Root, f.Slug),
		Destination: filepath.Join(e.Trash, trashName(j.Operation.ID, f.Slug)), SourceID: f.Identity, RootID: e.RootID, ParentID: j.Trash.DestinationID, Contents: f.Contents}
}

// Both-present, missing, changed and replacement folders all fail closed.
// The root, the contents and the file identity must agree before and after
// each move. A crash with intent may have moved any prefix of the batch.
func (j *journal) observeTrashFolder(ctx context.Context, p archiveParents, target trashPaths, move *hqArchiveEvidence, allowMoved bool) (bool, error) {
	if p.sourceEntry.Identity != move.RootID || p.destinationEntry.Identity != move.ParentID || !move.pathsStillOwned() {
		return false, ErrScopeChanged
	}
	_, err := archiveInodeAt(p.source, move.Slug)
	moved := allowMoved && errors.Is(err, os.ErrNotExist)
	entry, err := move.atExpectedLocation(p, moved)
	if err != nil {
		return false, err
	}
	members, ok := trashMembers(j.trashInventory, move.Slug)
	if !ok {
		return false, ErrScopeChanged
	}
	path := move.Source
	if moved {
		if err := target.ensureInfo(filepath.Base(move.Destination), move.Source, j.Operation.CreatedAt, true); err != nil {
			return false, err
		}
		path = move.Destination
	}
	for rel, record := range members {
		if !moved && verifyNativeFolder(ctx, filepath.Join(path, rel), record) != nil {
			return false, ErrScopeChanged
		}
	}
	digest, err := managedTreeDigest(ctx, path, entry, members)
	if err != nil || digest != move.Contents {
		return false, ErrScopeChanged
	}
	return moved, nil
}

func (j *journal) verifyTrashBatch(ctx context.Context, p archiveParents, target trashPaths, requireMoved bool) error {
	for _, folder := range j.Plan.Evidence.WorkspaceTrash.Folders {
		move := j.trashMove(folder)
		moved, err := j.observeTrashFolder(ctx, p, target, &move, j.Trash.Stage == archiveIntent)
		if err != nil || (requireMoved && !moved) {
			return ErrScopeChanged
		}
	}
	return nil
}

func applyWorkspaceTrash(ctx context.Context, lease *resetstate.Lease, j *journal, now func() time.Time, hooks archiveMoveHooks) error {
	if j.Trash == nil || j.Trash.Stage == archiveVerified {
		return nil
	}
	e := j.Plan.Evidence.WorkspaceTrash
	target, err := systemTrashPaths()
	if err != nil || target.files != e.Trash || lease.Check() != nil {
		return ErrScopeChanged
	}
	if j.Trash.Stage == archivePending {
		if err := target.prepare(e.Root); err != nil {
			return err
		}
	}
	p, err := openArchiveParents(e.Root, e.Trash)
	if err != nil {
		return err
	}
	defer p.close()
	if j.Trash.Stage == archivePending {
		j.Trash.DestinationID = p.destinationEntry.Identity
		if err := j.verifyTrashBatch(ctx, p, target, false); err != nil {
			j.Trash.DestinationID = archiveIdentity{}
			return err
		}
		j.Trash.Stage = archiveIntent
		j.Operation.Revision++
		j.Operation.UpdatedAt = now().UTC()
		if err := persistRecoveryJournal(lease, j); err != nil {
			return err
		}
	}
	for _, folder := range e.Folders {
		move := j.trashMove(folder)
		if _, err := archiveInodeAt(p.source, move.Slug); errors.Is(err, os.ErrNotExist) {
			if moved, err := j.observeTrashFolder(ctx, p, target, &move, true); err != nil || !moved {
				return ErrScopeChanged
			}
			continue
		}
		if _, err := move.atExpectedLocation(p, false); err != nil || !move.pathsStillOwned() {
			return ErrScopeChanged
		}
		name := filepath.Base(move.Destination)
		if err := target.ensureInfo(name, move.Source, j.Operation.CreatedAt, false); err != nil {
			return err
		}
		if hooks.beforeMove != nil && hooks.beforeMove() != nil {
			return ErrAdmissionUncertain
		}
		// Restoration metadata may take time to sync. Re-read the entire
		// source after that work, immediately before the exclusive rename.
		if err := target.ensureInfo(name, move.Source, j.Operation.CreatedAt, true); err != nil {
			return err
		}
		if _, err := j.observeTrashFolder(ctx, p, target, &move, false); err != nil || ctx.Err() != nil || lease.Check() != nil {
			return ErrScopeChanged
		}
		if _, err := move.atExpectedLocation(p, false); err != nil || !move.pathsStillOwned() {
			return ErrScopeChanged
		}
		if err := renameArchiveNoReplace(p.source, folder.Slug, p.destination, filepath.Base(move.Destination)); err != nil {
			return err
		}
		if hooks.afterMove != nil && hooks.afterMove() != nil {
			return ErrAdmissionUncertain
		}
		if moved, err := j.observeTrashFolder(ctx, p, target, &move, true); err != nil || !moved {
			return ErrScopeChanged
		}
	}
	if err := errors.Join(durable.Sync(p.source), durable.Sync(p.destination)); err != nil {
		return err
	}
	if err := j.verifyTrashBatch(ctx, p, target, true); err != nil {
		return err
	}
	j.Plan.Evidence.trashRemainder = j.Trash.Remainder
	j.Plan.Evidence.trashPartial = false
	if !protectedDigestsUnchanged(ctx, j.Plan.Evidence) {
		return ErrScopeChanged
	}
	j.Trash.Stage = archiveVerified
	j.Operation.WorkspaceTrash.Outcome = OutcomeCompleted
	j.Operation.Revision++
	j.Operation.UpdatedAt = now().UTC()
	return persistRecoveryJournal(lease, j)
}

func blockTrashRecovery(j *journal, now time.Time) {
	blockRecovery(j, "workspace_trash_recovery", now, "Ori could not verify every workspace move. No reset category has run.")
	j.Operation.Blockers[0].Recovery = "Keep the Workspace Directory and Trash intact. Some folders may already be in Trash. Restore access or undo changes to the reviewed folders, then fully relaunch Ori to retry the same reset."
}
