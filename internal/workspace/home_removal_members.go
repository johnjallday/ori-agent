package workspace

import (
	"slices"
)

// A linked project moves out with its own subtree. Only workspaces left
// physically inside the Home belong to the same Trash/Undo operation.
func homeMemberIDs(root string, children map[string][]string, retained []string) []string {
	seen := map[string]bool{root: true}
	for _, id := range retained {
		seen[id] = true
	}
	pending := slices.Clone(children[root])
	members := []string{}
	for len(pending) > 0 {
		id := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if !seen[id] {
			seen[id] = true
			members = append(members, id)
			pending = append(pending, children[id]...)
		}
	}
	slices.Sort(members)
	return members
}

func (service *AssistantProgramStore) homeRemovalMembers(home *Workspace, retained []string) ([]string, []string, error) {
	// Review the physical tree that will move. The SQLite write independently
	// checks it against the primary hierarchy before committing any statuses.
	files, _ := service.store.(*FileStore)
	if provider, ok := service.store.(interface{ FileStore() *FileStore }); ok {
		files = provider.FileStore()
	}
	if files != nil {
		files.mu.RLock()
		defer files.mu.RUnlock()
		return describeHomeMembers(files.cache, home, retained)
	}
	ids, err := service.store.List()
	if err != nil {
		return nil, nil, err
	}
	rows := make(map[string]*Workspace)
	for _, id := range ids {
		ws, err := service.store.Get(id)
		if err != nil {
			return nil, nil, err
		}
		rows[id] = ws
	}
	return describeHomeMembers(rows, home, retained)
}

func describeHomeMembers(rows map[string]*Workspace, home *Workspace, retained []string) ([]string, []string, error) {
	members := cachedHomeMembers(rows, home.ID, retained)
	names := make([]string, 0, len(members))
	for _, id := range members {
		if rows[id].OwnerUserID != home.OwnerUserID {
			return nil, nil, ErrAssistantTopologyConflict
		}
		names = append(names, rows[id].Name)
	}
	return members, names, nil
}

func cachedHomeMembers(cache map[string]*Workspace, root string, retained []string) []string {
	children := make(map[string][]string)
	for id, ws := range cache {
		if ws.Status != StatusTrashed && ws.Status != StatusMissing {
			children[ws.ParentID] = append(children[ws.ParentID], id)
		}
	}
	return homeMemberIDs(root, children, retained)
}

// Implementations validate the reviewed identities at the point the folder
// moves. A store without subtree support must not silently delete its members.
type reviewedHomeTrasher interface {
	TrashReviewedHome(id string, members []string) error
}
