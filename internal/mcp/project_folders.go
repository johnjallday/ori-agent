package mcp

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// ErrInsideProjectFolder refuses a filesystem tool call that would list or read
// inside a project folder (a folder the host table marks as one project). A
// project folder is one song's project: it is named, never opened.
var ErrInsideProjectFolder = errors.New("that is inside a project folder, which is never opened; it can be named, not read or listed")

// projectFolderTools are the filesystem tools that list or read what a path
// names, so the path may not be a project folder either.
var projectFolderTools = map[string]bool{
	"read_file": true, "read_text_file": true, "read_media_file": true, "read_multiple_files": true,
	"list_directory": true, "list_directory_with_sizes": true, "directory_tree": true, "search_files": true,
	"edit_file": true, "write_file": true, "append_file": true, "create_directory": true,
}

// refuseInsideProjectFolder checks every path argument of a filesystem tool
// call. A path below a project folder is refused for every tool; a path that is
// the project folder itself is refused for a tool that lists, reads or writes
// what it names, and allowed for one that only names it (information, a move).
func refuseInsideProjectFolder(toolName string, arguments map[string]any) error {
	tool := strings.ToLower(strings.TrimSpace(toolName))
	for key, value := range arguments {
		var paths []string
		switch typed := value.(type) {
		case string:
			if isFilesystemPathArgumentKey(key) {
				paths = append(paths, typed)
			}
		case []any:
			if strings.EqualFold(strings.TrimSpace(key), "paths") {
				for _, item := range typed {
					if text, ok := item.(string); ok {
						paths = append(paths, text)
					}
				}
			}
		}
		for _, path := range paths {
			// A link may give a project folder, or a path into one, a plain name.
			named := []string{path}
			if resolved, err := filepath.EvalSymlinks(path); err == nil && resolved != filepath.Clean(path) {
				named = append(named, resolved)
			}
			for _, candidate := range named {
				parts := strings.Split(filepath.ToSlash(filepath.Clean(candidate)), "/")
				for index, part := range parts {
					if !folderdigest.IsProjectBundle(part) {
						continue
					}
					if index < len(parts)-1 || projectFolderTools[tool] {
						return ErrInsideProjectFolder
					}
				}
			}
		}
	}
	return nil
}

// filesystemServer reports whether a server config runs the filesystem server
// that reads anywhere inside its roots, whatever version or environment it
// was given.
func filesystemServer(config ServerConfig) bool {
	if strings.Contains(config.Command, "server-filesystem") {
		return true
	}
	for _, arg := range config.Args {
		if strings.Contains(arg, "@modelcontextprotocol/server-filesystem") {
			return true
		}
	}
	return false
}

// pruneProjectFolders removes what a filesystem server's recursive answer found
// inside a project folder: search results below one, and a tree's children of
// one. The project folder's own name stays. An answer it cannot read is kept
// only when it names nothing below a project folder.
func pruneProjectFolders(toolName, result string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(toolName)) {
	case "search_files":
		lines := strings.Split(result, "\n")
		kept := lines[:0]
		for _, line := range lines {
			if !belowProjectFolder(strings.TrimSpace(line)) {
				kept = append(kept, line)
			}
		}
		return strings.Join(kept, "\n"), nil
	case "directory_tree":
		var tree any
		if err := json.Unmarshal([]byte(result), &tree); err != nil {
			if mentionsProjectFolder(result) {
				return "", ErrInsideProjectFolder
			}
			return result, nil
		}
		pruneTree(tree)
		encoded, err := json.MarshalIndent(tree, "", "  ")
		if err != nil {
			return "", ErrInsideProjectFolder
		}
		return string(encoded), nil
	}
	return result, nil
}

func pruneTree(node any) {
	switch typed := node.(type) {
	case []any:
		for _, child := range typed {
			pruneTree(child)
		}
	case map[string]any:
		if name, _ := typed["name"].(string); folderdigest.IsProjectBundle(name) {
			if _, has := typed["children"]; has {
				typed["children"] = []any{}
			}
			return
		}
		if children, ok := typed["children"]; ok {
			pruneTree(children)
		}
	}
}

// belowProjectFolder reports whether a listed path has a project folder before
// its last component.
func belowProjectFolder(path string) bool {
	if path == "" {
		return false
	}
	parts := strings.Split(filepath.ToSlash(path), "/")
	for _, part := range parts[:len(parts)-1] {
		if folderdigest.IsProjectBundle(part) {
			return true
		}
	}
	return false
}

func mentionsProjectFolder(text string) bool {
	for _, field := range strings.FieldsFunc(text, func(r rune) bool { return r == '/' || r == '\\' || r == '"' || r == '\n' }) {
		if folderdigest.IsProjectBundle(strings.TrimSpace(field)) {
			return true
		}
	}
	return false
}
