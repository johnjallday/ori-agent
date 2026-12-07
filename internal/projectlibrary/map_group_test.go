package projectlibrary

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectconnection"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/testutil/testdb"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestReviewedMapGroupsPreserveExactLinksAndMoveOnlyConfirmedLeaves(t *testing.T) {
	a, scope, roots, file, tree, installed := activationFixture(t)
	ctx := t.Context()
	db := testdb.Open(t)
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	primary := session.NewWorkspaceStoreAdapter(session.NewHybridStoreWithDB(db, 10))
	home, err := file.Get(scope.HomeID)
	if err != nil {
		t.Fatal(err)
	}
	if err = primary.Save(home); err != nil {
		t.Fatal(err)
	}
	// The session handler receives the snapshot decorator, not the bare SyncStore.
	store := workspace.NewAgentSnapshotStore(workspace.NewSyncStore(primary, file), nil)
	a.library = NewStore(store).WithProviderEvidence(a.library.providerEvidence)
	roots.library, a.owners = a.library, store
	service := NewActivationService(a, realActivationCreator(t, scope, store, installed))
	placer := projectconnection.NewService(store, nil)
	for _, name := range []string{"One", "Two", "Three"} {
		dir := filepath.Join(tree.root, "Albums", name)
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, name+".rpp"), []byte("project"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	doc, err := a.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	root := doc.Roots[0]
	scan, err := roots.ReviewTreeScan(scope, root.ID, doc.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = roots.CommitTreeScan(ctx, scope, root.ID, scan.Token, "group-test-scan"); err != nil {
		t.Fatal(err)
	}
	doc, err = a.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for _, e := range doc.KeptEntries() {
		o := observationFor(e, root.ID)
		if o != nil {
			ids[filepath.Base(o.RelativeFolder)] = e.ID
		}
	}
	inspect := func(name string) ActivationEligibility {
		t.Helper()
		v, e := a.OwnerMapEligibility(ctx, scope, ids[name])
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	groups := inspect("Two").MapGroups
	if len(groups) != 1 || !groups[0].New || !groups[0].Match || groups[0].Label != "Albums" {
		t.Fatalf("fresh choices: %+v", groups)
	}
	choice := groups[0].Key
	if ids, _ := store.List(); len(ids) != 1 {
		t.Fatal("reading groups created a workspace", ids)
	}
	place := func(name, key string) string {
		t.Helper()
		doc, e := a.library.Read(scope)
		if e != nil {
			t.Fatal(e)
		}
		r, e := service.ReviewPlacement(ctx, scope, ids[name], doc.Revision, name+".rpp", name, key)
		if e != nil || r.MapChoice != key {
			t.Fatal("review", name, r, e)
		}
		c, e := service.Commit(ctx, scope, ids[name], r.Token, "place-"+name)
		if e != nil {
			t.Fatal("commit", name, e)
		}
		return c.WorkspaceID
	}
	flat := place("One", "home")
	draft := inspect("One").MapMove
	if draft == nil || !draft.Group.New {
		t.Fatal("no separate create-and-move review")
	}
	first := place("Two", choice)
	offer := inspect("One").MapMove
	if offer == nil || offer.Group.New || offer.WorkspaceID != flat {
		t.Fatalf("missing separate move review %+v", offer)
	}
	second := place("Three", choice)
	get := func(id string) *workspace.Workspace {
		t.Helper()
		w, e := store.Get(id)
		if e != nil {
			t.Fatal(e)
		}
		return w
	}
	group := get(first).ParentID
	if group == scope.HomeID || group != get(second).ParentID || get(group).Kind != "group" || get(group).ParentID != scope.HomeID || get(flat).ParentID != scope.HomeID {
		t.Fatal("wrong placements")
	}
	if _, e := store.MoveWorkspaceFolder(flat, group); !errors.Is(e, workspace.ErrAssistantProgramProtected) {
		t.Fatal("generic move not protected", e)
	}
	if _, e := a.MoveReviewedSong(scope, ids["One"], "wrong", placer, store); !errors.Is(e, ErrConflict) {
		t.Fatal("changed review accepted", e)
	}
	before := get(flat)
	source := filepath.Join(tree.root, "Albums", "One", "One.rpp")
	hash := fileDigest(t, source)
	folder, e := store.GetFolderPath(flat)
	if e != nil {
		t.Fatal(e)
	}
	note := filepath.Join(folder, "notes", "Mix notes.md")
	if e = os.MkdirAll(filepath.Dir(note), 0o750); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(note, []byte("keep the drum take"), 0o600); e != nil {
		t.Fatal(e)
	}
	// A prior row created exactly the planned group while this review was
	// open. Reuse it rather than failing midway through a confirmed batch.
	moved, e := a.MoveReviewedSong(scope, ids["One"], draft.Review, placer, store)
	if e != nil || len(moved) != 1 || moved[0].ID != flat {
		t.Fatal("move failed", moved, e)
	}
	after := get(flat)
	folder, e = store.GetFolderPath(flat)
	if e != nil {
		t.Fatal(e)
	}
	data, e := os.ReadFile(filepath.Join(folder, "notes", "Mix notes.md"))
	if e != nil || string(data) != "keep the drum take" {
		t.Fatal("managed note did not follow the same workspace", e)
	}
	if after.ParentID != group || after.FolderSlug != before.FolderSlug || after.GetAssistantProjectLink().ID != before.GetAssistantProjectLink().ID || fileDigest(t, source) != hash || inspect("One").State != "connected" {
		t.Fatal("move lost the link, slug, or source")
	}
	if _, e = a.MoveReviewedSong(scope, ids["One"], offer.Review, placer, store); !errors.Is(e, ErrConflict) {
		t.Fatal("stale move replay was accepted", e)
	}
	all, e := store.List()
	if e != nil || len(all) != 5 {
		t.Fatal("duplicated workspace or group", all, e)
	}
}
