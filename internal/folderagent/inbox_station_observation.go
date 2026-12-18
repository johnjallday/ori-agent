package folderagent

import (
	"path/filepath"

	"slices"

	"github.com/johnjallday/ori-agent/internal/folderpath"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// ObserveInbox captures station evidence during the existing attachment walk.
// No second enumeration or content authority is introduced by a hire.
func ObserveInbox(root string, protected []string) (folderdigest.Result, error) {
	result, err := folderdigest.Scan(root, folderdigest.Options{CaptureTree: true, PileFile: func(name string) bool {
		if !safeLookName(name) {
			return false
		}
		path := filepath.Join(root, name)
		return !slices.ContainsFunc(protected, func(p string) bool { return folderpath.RootsOverlap(path, p) })
	}})
	if result.Pile != nil {
		result.Pile.Policy = scopeHash(protected)
	}
	return result, err
}
