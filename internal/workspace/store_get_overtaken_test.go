package workspace

import (
	"os"
	"strconv"
	"sync"
	"testing"
)

// Get reads workspace.json with no lock held, so a writer can run between its
// folder lookup and the moment it locks the store again. These tests place a
// write in that gap and check that Get does not act on what it read before it.

func newOvertakenStore(t *testing.T) *FileStore {
	t.Helper()
	store, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewFileStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if err := store.Save(newTestWorkspace("ws-1", "Alpha")); err != nil {
		t.Fatalf("Save: %v", err)
	}
	return store
}

// A Get that read the file before a Save used to put that older record back in
// the cache after the Save. The file was right, and everything that lists from
// the cache saw the workspace as it was before the save.
func TestFileStore_GetDoesNotCacheARecordOlderThanASave(t *testing.T) {
	store := newOvertakenStore(t)
	newer, err := store.Get("ws-1")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	newer.SharedData["linked"] = "yes"

	// The save lands after Get read the file and before Get caches what it read.
	store.readForGet = func(folder string) ([]byte, error) {
		data, readErr := readNativeWorkspaceFile(folder)
		if err := store.Save(newer); err != nil {
			t.Errorf("Save beside the Get: %v", err)
		}
		return data, readErr
	}
	if _, err := store.Get("ws-1"); err != nil {
		t.Fatalf("the overtaken Get: %v", err)
	}
	store.readForGet = nil

	cached := store.CachedWorkspaces()["ws-1"]
	if cached == nil {
		t.Fatal("the workspace left the cache")
	}
	if got, _ := cached.SharedData["linked"].(string); got != "yes" {
		t.Fatalf("the cache holds the record from before the save: %v", cached.SharedData)
	}
	// With no writer in the way, a Get still refreshes the cache from the file.
	if _, err := store.Get("ws-1"); err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got, _ := store.CachedWorkspaces()["ws-1"].SharedData["linked"].(string); got != "yes" {
		t.Fatalf("an ordinary Get lost the saved record from the cache")
	}
}

// A Get that looked the folder up before a rename finds nothing there once the
// rename has moved it. It used to take that for a folder removed outside Ori
// and forget the workspace, which then answered "not found" until a reload.
// Now it looks the folder up again and reads the renamed workspace.
func TestFileStore_GetDoesNotForgetAWorkspaceRenamedBeforeItRead(t *testing.T) {
	store := newOvertakenStore(t)

	// The rename lands after Get looked the folder up and before Get reads it.
	renamed := false
	store.readForGet = func(folder string) ([]byte, error) {
		if !renamed {
			renamed = true
			if _, err := store.RenameWithSlug("ws-1", "Beta", ""); err != nil {
				t.Errorf("RenameWithSlug beside the Get: %v", err)
			}
		}
		return readNativeWorkspaceFile(folder)
	}
	got, err := store.Get("ws-1")
	store.readForGet = nil
	if err != nil {
		t.Fatalf("the overtaken Get: %v", err)
	}
	if got.Name != "Beta" || got.FolderSlug != "beta" {
		t.Fatalf("the overtaken Get returned %q in %q, want the renamed workspace", got.Name, got.FolderSlug)
	}

	again, err := store.Get("ws-1")
	if err != nil {
		t.Fatalf("the store forgot the renamed workspace: %v", err)
	}
	if again.Name != "Beta" {
		t.Fatalf("name = %q, want Beta", again.Name)
	}
	if cached := store.CachedWorkspaces()["ws-1"]; cached == nil || cached.Name != "Beta" {
		t.Fatalf("the cache does not hold the renamed workspace: %+v", cached)
	}
	if bySlug, err := store.ResolveSlug("beta"); err != nil || bySlug.ID != "ws-1" {
		t.Fatalf("the renamed workspace does not resolve by its slug: %v", err)
	}
}

// A folder that is gone with no writer in the way was removed outside Ori, and
// Get still forgets it: the guard above must not keep a deleted workspace.
func TestFileStore_GetStillForgetsAFolderRemovedOutsideOri(t *testing.T) {
	store := newOvertakenStore(t)
	folder, err := store.GetFolderPath("ws-1")
	if err != nil {
		t.Fatalf("GetFolderPath: %v", err)
	}
	if err := os.RemoveAll(folder); err != nil {
		t.Fatalf("remove the folder: %v", err)
	}

	if _, err := store.Get("ws-1"); err == nil {
		t.Fatal("Get found a workspace whose folder is gone")
	}
	if cached := store.CachedWorkspaces()["ws-1"]; cached != nil {
		t.Fatalf("the removed workspace is still cached: %+v", cached)
	}
	if ids, _ := store.List(); len(ids) != 0 {
		t.Fatalf("the removed workspace is still listed: %v", ids)
	}
}

// The same save race with real goroutines, as it happened: the event bus
// starts a subscriber that calls Get while the request goes on to save. Before
// the guard, the first round failed.
func TestFileStore_GetBesideASaveLeavesTheSavedRecordCached(t *testing.T) {
	store := newOvertakenStore(t)

	for round := range 100 {
		want := strconv.Itoa(round)
		current, err := store.Get("ws-1")
		if err != nil {
			t.Fatalf("round %d: Get: %v", round, err)
		}
		current.SharedData["round"] = want

		var reader sync.WaitGroup
		reader.Add(1)
		go func() {
			defer reader.Done()
			if _, err := store.Get("ws-1"); err != nil {
				t.Errorf("round %d: a Get beside the save: %v", round, err)
			}
		}()
		if err := store.Save(current); err != nil {
			t.Fatalf("round %d: Save: %v", round, err)
		}
		reader.Wait()

		cached := store.CachedWorkspaces()["ws-1"]
		if cached == nil {
			t.Fatalf("round %d: the workspace left the cache", round)
		}
		if got, _ := cached.SharedData["round"].(string); got != want {
			t.Fatalf("round %d: after the save the cache holds the record of round %q", round, got)
		}
	}
}
