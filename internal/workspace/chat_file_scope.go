package workspace

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// ChatMCPBinding includes the actual synthesized connection only when the
// resolver would create one. A stored row with the same ID is not synthesized.
func (w *Workspace) ChatMCPBinding(id string) (*MCPBinding, bool) {
	if b, ok := w.GetMCPBinding(id); ok {
		return b, true
	}
	b := synthesizeFilesystemBinding(w.GetMCPBindings(), w)
	if b != nil && b.ID == id {
		b.ManagedFiles = true
		return b, true
	}
	return nil, false
}

// ChatFilesystemWrite names the write operations whose destinations are
// understood. New operations get no own-folder exception.
func ChatFilesystemWrite(tool string) bool {
	return tool == "delete_file" || slices.Contains(workspaceFilesWriteTools, tool)
}

// ChatFileWriteScope inspects prepared arguments (the exact paths sent to
// the server). Classify only the reviewed operations of Ori's own connector.
// Every other shape, including a new path-bearing field, needs a decision.
func (w *Workspace) ChatFileWriteScope(b MCPBinding, own, tool, args string) (inside bool, locations []string) {
	if !b.ManagedFiles || b.ServerName != "filesystem" || w.IsAnchored() {
		return false, nil
	}
	var keys, allowed []string
	switch tool {
	case "write_file", "append_file":
		keys = []string{"path"}
		allowed = []string{"path", "content"}
	case "edit_file":
		keys = []string{"path"}
		allowed = []string{"path", "edits", "dryRun"}
	case "create_directory", "delete_file":
		keys = []string{"path"}
		allowed = keys
	case "copy_file", "move_file":
		keys = []string{"source", "destination"}
		allowed = keys
	default:
		return false, nil
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal([]byte(args), &obj) != nil {
		return false, nil
	}
	for k := range obj {
		if !slices.Contains(allowed, k) {
			return false, nil
		}
	}
	root, err := filepath.EvalSymlinks(own)
	if err != nil || !filepath.IsAbs(root) {
		return false, nil
	}
	linked := liveLinkedFolderRoots(w.DirectoryReferences, b)
	inside = true
	for _, key := range keys {
		var path string
		if json.Unmarshal(obj[key], &path) != nil || !filepath.IsAbs(path) || filepath.Clean(path) != path {
			return false, locations
		}
		real, err := chatRealLocation(path)
		if err != nil {
			return false, locations
		}
		locations = append(locations, real)
		if !withinChatRoot(root, real) {
			inside = false
		}
		for _, link := range linked {
			if link != root && withinChatRoot(link, real) {
				inside = false
			}
		}
	}
	return inside, locations
}

// Resolve through the last existing ancestor. Lstat distinguishes an absent
// leaf from a dangling link, which must never be treated as a new local file.
func chatRealLocation(path string) (string, error) {
	parent := path
	for {
		_, err := os.Lstat(parent)
		if err == nil {
			real, err := filepath.EvalSymlinks(parent)
			if err != nil {
				return "", err
			}
			suffix, err := filepath.Rel(parent, path)
			if err != nil {
				return "", err
			}
			return filepath.Join(real, suffix), nil
		}
		if !errors.Is(err, fs.ErrNotExist) || filepath.Dir(parent) == parent {
			return "", err
		}
		parent = filepath.Dir(parent)
	}
}

func withinChatRoot(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
