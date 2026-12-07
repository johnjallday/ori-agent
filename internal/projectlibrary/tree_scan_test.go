package projectlibrary

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestTreeScanReportsUnvisitedSubtreeAtDepthLimit(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	ctx := context.Background()
	dir := tree.root
	for i := 0; i < treeDepthLimit+1; i++ {
		dir = filepath.Join(dir, "Level")
	}
	if err := os.MkdirAll(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Deep.rpp"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	d, err := r.discoverTree(ctx, scope, root)
	if err != nil || d.PartialReason != "depth" || len(d.Candidates) != 4 {
		t.Fatalf("depth-limited discovery: %d candidates, %s, %v", len(d.Candidates), d.PartialReason, err)
	}
	if d.SkippedOther == 0 {
		t.Fatal("unvisited subtree not counted")
	}
}

func TestTreeScanRequiresItsOwnReviewAndListsNestedProjectsOnce(t *testing.T) {
	r, scope, _, tree, root := connectedMusicRoot(t)
	for _, rel := range []string{"Albums/Disc/Song", "Albums/Backups/Old", "Albums/.hidden/old"} {
		dir := filepath.Join(tree.root, rel)
		if err := os.MkdirAll(dir, 0750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "Song.rpp"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(tree.single, filepath.Join(tree.root, "Alias")); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	shallow, err := r.ReviewScan(scope, root.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = r.CommitTreeScan(ctx, scope, root.ID, shallow.Token, "unsafe"); !errors.Is(err, ErrConflict) {
		t.Fatal("shallow review authorized a tree", err)
	}
	review, err := r.ReviewTreeScan(scope, root.ID, shallow.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = r.CommitScan(ctx, scope, root.ID, review.Token, "wrong"); !errors.Is(err, ErrConflict) {
		t.Fatal("tree review accepted at shallow commit", err)
	}
	doc, err := r.library.Read(scope)
	if err != nil || len(doc.Entries) != 0 {
		t.Fatal("review listed projects", err)
	}
	scan, _, err := r.CommitTreeScan(ctx, scope, root.ID, review.Token, "tree")
	if err != nil || scan.Status != "complete" || !scan.IncludeSubfolders || scan.SkippedLinks != 1 {
		t.Fatalf("scan %+v %v", scan, err)
	}
	doc, err = r.library.Read(scope)
	if err != nil || len(doc.Entries) != 5 {
		t.Fatalf("entries %d %v", len(doc.Entries), err)
	}
	found := false
	for _, e := range doc.Entries {
		found = found || e.Observations[0].RelativeFolder == "Albums/Disc/Song"
		if e.Link != nil {
			t.Fatal("scan created a workspace link")
		}
	}
	if !found {
		t.Fatal("missed nested song")
	}
	again, replay, err := r.CommitTreeScan(ctx, scope, root.ID, review.Token, "tree")
	if err != nil || !replay || again.ID != scan.ID {
		t.Fatal("tree scan replay", err)
	}
}
