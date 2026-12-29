package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// BaseReviewExcluded applies before a metadata lookup, even for a link
// selected directly rather than encountered inside a parent.
func BaseReviewExcluded(name string, dir bool) bool {
	if !utf8.ValidString(name) || strings.TrimSpace(name) != name || strings.ContainsAny(name, "/\\") || strings.IndexFunc(name, unicode.IsControl) >= 0 || ContainedEntryExcluded(name) {
		return true
	}
	lower := strings.ToLower(name)
	if dir {
		switch lower {
		case "node_modules", "library", "trash", "dist", "build", "out", "target", "coverage", "vendor", "__pycache__", "venv", "deriveddata", "generated", "cache", "obj", "bin", "bower_components":
			return true
		}
		return folderdigest.IsSkippedFolder(name) || folderdigest.IsProjectBundle(name)
	}
	switch lower {
	case "backlog.md", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "go.sum", "thumbs.db":
		return true
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".lock", ".pyc", ".class", ".o", ".tmp", ".map", ".log":
		return true
	}
	return strings.HasSuffix(lower, ".min.js") || strings.HasSuffix(lower, ".min.css")
}

// ListBaseReviewPage walks the same verified handles and raw-page prefix as
// the linked folder reader. The caller supplies only server-derived locations.
// Return the raw count as well, so a page of hidden files isn't called empty.
func ListBaseReviewPage(root, relative, rootID, folderID string, cursor DirectoryCursor, omit func(string) bool) (DirectoryListing, DirectoryCursor, error) {
	if rootID == "" || folderID == "" || cursor.Offset < 0 || cursor.Offset >= DirectoryContinuationLimit || cursor.Offset%DirectoryListMaxEntries != 0 {
		return DirectoryListing{}, DirectoryCursor{}, ErrSourceChanged
	}
	if relative != "" {
		clean, err := ContainedRelativePath(relative)
		if err != nil || clean != relative {
			return DirectoryListing{}, DirectoryCursor{}, ErrSourceExcluded
		}
		for _, part := range strings.Split(relative, "/") {
			if BaseReviewExcluded(part, true) {
				return DirectoryListing{}, DirectoryCursor{}, ErrSourceExcluded
			}
		}
	}
	keep := func(entry os.DirEntry) bool {
		return (entry.IsDir() || entry.Type().IsRegular()) && !BaseReviewExcluded(entry.Name(), entry.IsDir()) && !omit(entry.Name())
	}
	page, err := listContainedEntries(root, relative, 1, true, rootID, folderID, &cursor, &directoryFilter{keep: keep, baseReview: true})
	return page, cursor, err
}
