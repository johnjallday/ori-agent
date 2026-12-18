package personalassistant

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestVaultExplicitDoesNotLeaveDraftOnFailure(t *testing.T) {
	f := newKnowledgeFixture(t)
	ctx := t.Context()
	store := NewKnowledgeStore(f.resolver(), f.folder)
	svc := NewKnowledgeLifecycleService(store, f.memory, nil)
	binding, err := store.resolve(ctx, "local")
	if err != nil {
		t.Fatal(err)
	}
	save := func(authorize func() error) (KnowledgeItem, error) {
		return svc.SaveExplicitFromVault(ctx, "local", binding.StateVersion, "private-action", "Use short examples.", authorize)
	}
	noDraft := func() {
		t.Helper()
		doc, err := store.Read(ctx, "local")
		if err != nil || len(doc.Items) != 0 {
			t.Fatal("sidecar draft", err)
		}
		snap, err := f.memory.SnapshotExact(binding.HQWorkspaceID)
		if err != nil || len(snap.Entries) != 0 {
			t.Fatal("orphan memory", err)
		}
	}
	if _, err := save(func() error { return ErrConflict }); err == nil {
		t.Fatal("stale approval")
	}
	noDraft()
	// Make canonical memory unwritable after the initial snapshot.
	path := filepath.Join(f.folder.path, "MEMORY.md")
	if _, err := save(func() error {
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
		return nil
	}); err == nil {
		t.Fatal("accepted unavailable MEMORY.md")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	noDraft()
	store.beforeRename = func() error { return errors.New("write failure") }
	allow := func() error { return nil }
	if _, err := save(allow); err == nil {
		t.Fatal("unavailable memory")
	}
	noDraft()
	store.beforeRename = nil
	item, err := save(allow)
	if err != nil || item.State != KnowledgeApproved || len(item.Revisions[0].Evidence) > 0 {
		t.Fatal("approved state", err)
	}
	if _, err := svc.ForgetItem(ctx, "local", item.ID, item.Version, "forget-private"); err != nil {
		t.Fatal(err)
	}
}
