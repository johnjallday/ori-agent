package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/toolapi"
)

// WorkFolder is one of the folders a workspace works in, as Files lists it: the
// linked folder it is, in the workspace that links it, and the name Files gives
// it. A Base's own folder is linked by the workspace that keeps its songs.
type WorkFolder struct {
	WorkspaceID string `json:"workspace_id"`
	DirID       string `json:"dir_id"`
	Name        string `json:"name"`
	path        string // server-only
}

// WorkFolders lists the work folders Ori's backup check is about (AdoptedFolders)
// that Files can also list. A link kept for a tool, a folder no project entry or
// library names, and Ori's own workspace folders are never among them. Names are
// unique, so a name is enough to say which one.
func WorkFolders(store Store, ws *Workspace) []WorkFolder {
	if store == nil || ws == nil {
		return nil
	}
	adopted := ws.AdoptedFolders()
	if len(adopted) == 0 {
		return nil
	}
	resolver, _ := store.(FolderResolver)
	ownFolder := func(id string) string {
		if resolver == nil {
			return ""
		}
		own, err := resolver.GetFolderPath(id)
		if err != nil {
			return ""
		}
		return comparablePath(own)
	}
	var members []*Workspace
	loaded := false
	var out []WorkFolder
	names := map[string]int{}
	for _, folder := range adopted {
		at := comparablePath(folder.Path)
		if own := ownFolder(ws.ID); at == "" || own != "" && isPathWithin(at, own) {
			continue
		}
		found, ok := linkedWorkFolder(ws, at, ownFolder(ws.ID))
		if !ok && folder.Kind == AdoptedLibraryRoot {
			if !loaded {
				loaded = true
				if group, err := GroupDescendants(store, ws.OwnerUserID, ws.ID); err == nil {
					for _, member := range group {
						members = append(members, member)
					}
					slices.SortFunc(members, func(a, b *Workspace) int { return strings.Compare(a.ID, b.ID) })
				}
			}
			for _, member := range members {
				if found, ok = linkedWorkFolder(member, at, ownFolder(member.ID)); ok {
					break
				}
			}
		}
		if !ok {
			continue
		}
		names[found.Name]++
		if n := names[found.Name]; n > 1 {
			found.Name = fmt.Sprintf("%s (%d)", found.Name, n)
		}
		out = append(out, found)
	}
	return out
}

// linkedWorkFolder finds the link owner has to the folder at (a comparable
// path), its anchor before any other, under the rules Files lists links by.
func linkedWorkFolder(owner *Workspace, at, own string) (WorkFolder, bool) {
	anchor := owner.AnchorDirectoryReferenceID()
	owner.mu.RLock()
	refs := slices.Clone(owner.DirectoryReferences)
	owner.mu.RUnlock()
	found := -1
	for i, ref := range refs {
		if ref.ID == "" || ref.WorkspaceID != owner.ID || strings.TrimSpace(ref.Purpose) != "" ||
			comparablePath(ref.Path) != at || own != "" && isPathWithin(at, own) {
			continue
		}
		if found < 0 || ref.ID == anchor {
			found = i
		}
	}
	if found < 0 {
		return WorkFolder{}, false
	}
	ref := refs[found]
	return WorkFolder{WorkspaceID: owner.ID, DirID: ref.ID, Name: adoptedFolderName(ref.Name, ref.Path), path: ref.Path}, true
}

// pickWorkFolder finds the folder a name means; no name means the only one.
func pickWorkFolder(folders []WorkFolder, name string) (WorkFolder, bool) {
	name = strings.TrimSpace(name)
	if name == "" && len(folders) == 1 {
		return folders[0], true
	}
	for _, folder := range folders {
		if moveNameKey(folder.Name) == moveNameKey(name) {
			return folder, true
		}
	}
	return WorkFolder{}, false
}

// WorkFolderListToolName is a goal run's read of its workspace's work folder.
const WorkFolderListToolName = "work_folder_list"

// workFolderListTool lists names in the workspace's work folder, one level at a
// time, exactly as Files lists them. Only a goal run gets it: a Base's own folder
// is linked by another workspace, so the ordinary directory tools do not reach
// it. It opens no file and answers with no absolute path.
type workFolderListTool struct {
	store       Store
	workspaceID string
}

// goalRunTools are the tools only a goal run has. A hired agent's first look has
// no folder, so it gets none.
func goalRunTools(store Store, task Task) []toolapi.Tool {
	if store == nil || !IsMissionTask(task.Context) || MissionRunOriginFromContext(task.Context) == MissionOriginHireFirstLook {
		return nil
	}
	ws, err := store.Get(task.WorkspaceID)
	if err != nil || len(WorkFolders(store, ws)) == 0 {
		return nil
	}
	return []toolapi.Tool{workFolderListTool{store: store, workspaceID: task.WorkspaceID}}
}

func (t workFolderListTool) Definition() toolapi.ToolDefinition {
	return toolapi.ToolDefinition{
		Name:        WorkFolderListToolName,
		Description: "List the names of the files and folders in this workspace's own work folder, one level at a time. It reads names only.",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"folder": map[string]any{"type": "string", "description": "Which work folder, by name. Leave it out when there is only one."},
				"path":   map[string]any{"type": "string", "description": "A folder inside it to list, relative to the work folder. Leave it out for the top."},
			},
		},
	}
}

func (t workFolderListTool) Call(_ context.Context, args string) (string, error) {
	var params struct {
		Folder string `json:"folder"`
		Path   string `json:"path"`
	}
	if strings.TrimSpace(args) != "" {
		if err := json.Unmarshal([]byte(args), &params); err != nil {
			return "", fmt.Errorf("invalid arguments: %w", err)
		}
	}
	ws, err := t.store.Get(t.workspaceID)
	if err != nil {
		return "", errors.New("the workspace is not available")
	}
	folders := WorkFolders(t.store, ws)
	folder, ok := pickWorkFolder(folders, params.Folder)
	if !ok {
		names := make([]string, 0, len(folders))
		for _, f := range folders {
			names = append(names, f.Name)
		}
		return "", fmt.Errorf("name one of this workspace's work folders: %s", strings.Join(names, ", "))
	}
	rel := strings.TrimSuffix(params.Path, "/")
	if strings.TrimSpace(rel) == "" || rel == "." {
		rel = ""
	}
	listing, err := listContainedPage(folder.path, rel)
	if err != nil {
		return "", errors.New("that folder is not available, or is not one inside the work folder")
	}
	type entry struct {
		Name string `json:"name"`
		Kind string `json:"kind"`
	}
	answer := struct {
		Folder  string  `json:"folder"`
		Path    string  `json:"path,omitempty"`
		Count   int     `json:"count"`
		Partial bool    `json:"partial,omitempty"`
		Entries []entry `json:"entries"`
	}{Folder: folder.Name, Path: rel, Count: len(listing.Entries), Partial: listing.Truncated || listing.Incomplete, Entries: []entry{}}
	for _, e := range listing.Entries {
		answer.Entries = append(answer.Entries, entry{Name: e.Name, Kind: e.Kind})
	}
	raw, err := json.Marshal(answer)
	return string(raw), err
}
