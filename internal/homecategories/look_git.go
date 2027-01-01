package homecategories

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// Verification is a separate opt-in. Never invoke Git, read HEAD, remotes or
// config, or probe a pointer destination to discover another repository.
func (w *walk) checkGit(ctx context.Context) {
	w.Proofs = make(map[string]linkProof)
	mains := map[string]Location{}
	for _, row := range w.Rows {
		if row.Git == "directory" {
			mains[filepath.Join(row.Path, ".git")] = row.Location
		}
	}
	for i, row := range w.Rows {
		if ctx.Err() != nil || time.Now().After(w.deadline) {
			return
		}
		if row.Git != "pointer" {
			continue
		}
		w.Rows[i].Main = w.verifyCheckout(ctx, row.Location, mains)
	}
}

func relativeTo(dir, value string) string {
	if value == "" || filepath.Clean(value) != value {
		return ""
	}
	if filepath.IsAbs(value) {
		return filepath.Clean(value)
	}
	return filepath.Join(dir, value)
}

func (w *walk) verifyCheckout(ctx context.Context, checkout Location, mains map[string]Location) string {
	work, err := w.open(checkout)
	if err != nil {
		return ""
	}
	defer func() { _ = work.Close() }()
	stamp := pointerStamp(work, ".git")
	pointer, ok := strings.CutPrefix(gitLine(work, ".git"), "gitdir: ")
	if !ok || pointer == "" {
		return ""
	}
	admin := relativeTo(checkout.Path, pointer)
	worktrees := filepath.Dir(admin)
	common := filepath.Dir(worktrees)
	repo, observed := mains[common]
	name := filepath.Base(admin)
	if !observed || filepath.Base(worktrees) != "worktrees" || folderNameInvalid(name) || ctx.Err() != nil {
		return ""
	}
	dir, err := w.openAdmin(repo, name)
	if err != nil {
		return ""
	}
	defer func() { _ = dir.Close() }()
	proof := linkProof{name, stamp, pointerStamp(dir, "commondir"), pointerStamp(dir, "gitdir")}
	if ctx.Err() != nil || relativeTo(admin, gitLine(dir, "commondir")) != common ||
		relativeTo(admin, gitLine(dir, "gitdir")) != filepath.Join(checkout.Path, ".git") ||
		w.location(repo.Path) != repo || w.location(checkout.Path) != checkout || !proof.matches(work, dir) {
		return ""
	}
	w.Proofs[checkout.ID] = proof
	return repo.ID
}

func folderNameInvalid(name string) bool {
	return !filepath.IsLocal(name) || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".icloud") || strings.ContainsAny(name, "/\\:")
}

// Persist only the administrative entry name and file metadata witnesses.
// Reopening can invalidate a link but cannot read pointer contents again.
type linkProof struct {
	Name, Work, Common, Back string
}

func pointerStamp(dir *os.Root, name string) string {
	info, err := dir.Lstat(name)
	if err != nil || !pointerFile(info) {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%d/%d/%d", directoryid.Witness(info), info.Size(), info.ModTime().UnixNano(), info.Mode(), pointerChange(info)))))
}

func (p linkProof) matches(work, admin *os.Root) bool {
	return p.Work != "" && p.Common != "" && p.Back != "" && p.Work == pointerStamp(work, ".git") && p.Common == pointerStamp(admin, "commondir") && p.Back == pointerStamp(admin, "gitdir")
}

func (b Boundary) currentLink(checkout, repo Location, proof linkProof) bool {
	if folderNameInvalid(proof.Name) {
		return false
	}
	work, err := b.open(checkout)
	if err != nil {
		return false
	}
	defer func() { _ = work.Close() }()
	dir, err := b.openAdmin(repo, proof.Name)
	if err != nil {
		return false
	}
	defer func() { _ = dir.Close() }()
	return proof.matches(work, dir)
}

// Open only from the selected main folder and only the three known
// components. Even a link back into the selected tree is ineligible.
func (b Boundary) openAdmin(repo Location, name string) (*os.Root, error) {
	dir, err := b.open(repo)
	if err != nil {
		return nil, err
	}
	path := repo.Path
	for _, component := range []string{".git", "worktrees", name} {
		path = filepath.Join(path, component)
		child, err := pinnedChild(dir, component)
		_ = dir.Close()
		if err != nil {
			return nil, err
		}
		id := b.location(path)
		info, statErr := child.Stat(".")
		current, pathErr := os.Lstat(path)
		if statErr != nil || pathErr != nil || !os.SameFile(info, current) || id.ID == "" || b.excluded(id) {
			_ = child.Close()
			return nil, os.ErrPermission
		}
		dir = child
	}
	return dir, nil
}
