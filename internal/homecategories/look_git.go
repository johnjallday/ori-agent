package homecategories

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Verification is a separate opt-in. Never invoke Git, read HEAD, remotes or
// config, or probe a pointer destination to discover another repository.
func (w *walk) checkGit(ctx context.Context) {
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
	if value == "" {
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
	// Open only from the selected main folder and only the three known
	// components. Even a link back into the selected tree is ineligible.
	base, err := w.open(repo)
	if err != nil {
		return ""
	}
	defer func() { _ = base.Close() }()
	dir := base
	for _, component := range []string{".git", "worktrees", name} {
		child, err := pinnedChild(dir, component)
		if err != nil {
			return ""
		}
		defer func(d *os.Root) { _ = d.Close() }(child)
		dir = child
	}
	if ctx.Err() != nil || relativeTo(admin, gitLine(dir, "commondir")) != common ||
		relativeTo(admin, gitLine(dir, "gitdir")) != filepath.Join(checkout.Path, ".git") ||
		w.location(repo.Path) != repo || w.location(checkout.Path) != checkout {
		return ""
	}
	return repo.ID
}

func folderNameInvalid(name string) bool {
	return !filepath.IsLocal(name) || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".icloud") || strings.ContainsAny(name, "/\\:")
}
