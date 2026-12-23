package sessionhttp

import (
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestAwayBoundariesUseBothStores(t *testing.T) {
	primary, disk := workspace.NewInMemoryStore(), workspace.NewInMemoryStore()
	save := func(store workspace.Store, id, instance, path string) {
		t.Helper()
		ws := &workspace.Workspace{ID: id, Name: id, AgentInstances: []workspace.AgentInstance{{ID: instance, Name: "Lee", EntryPoint: true}}, DirectoryReferences: []workspace.DirectoryReference{{ID: "link", WorkspaceID: id, Path: path}}}
		if err := store.Save(ws); err != nil {
			t.Fatal(err)
		}
	}
	save(primary, "docs", "a", "/Documents")
	save(disk, "docs", "a", "/Documents")
	save(primary, "private", "b", "/Documents/Private")
	save(disk, "other", "c", "/Documents/Other")
	paths, err := awayBoundaries("docs", "Lee", "a", primary, disk)
	if err != nil || !slices.Contains(paths, "/Documents/Private") || !slices.Contains(paths, "/Documents/Other") {
		t.Fatal(paths, err)
	}
	all, err := awayBoundaries("", "", "", primary, disk)
	if err != nil || !slices.Contains(all, "/Documents") || !slices.Contains(all, "/Documents/Private") || !slices.Contains(all, "/Documents/Other") {
		t.Fatal(all, err)
	}
	save(disk, "docs", "replaced", "/Documents")
	if _, err = awayBoundaries("docs", "Lee", "a", primary, disk); err == nil {
		t.Fatal("a different instance is not the approved manager")
	}
}
