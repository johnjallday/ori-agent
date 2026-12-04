package projectlibrary

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// home-songs-move: a song moved in Files keeps its record with no Rescan, by
// the scan's own relink rule applied to the folders that moved.

func requireMoveWalk(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("requires a pinned no-follow directory walk")
	}
}

func moveRequest(scope Scope, root Root, id string) workspace.LinkedMoveRequest {
	return workspace.LinkedMoveRequest{MoveID: id, Owner: scope.HomeID,
		Link: workspace.DirectoryReference{ID: "link", WorkspaceID: scope.HomeID, Path: root.Path}}
}

func moveOnDisk(t *testing.T, from, to string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(to), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(from, to); err != nil {
		t.Fatal(err)
	}
}

func TestLinkedMoves_AMovedSongKeepsItsRecordWithNoRescanAndFollowsBack(t *testing.T) {
	requireMoveWalk(t)
	r, scope, _, tree, root := connectedMusicRoot(t)
	reviewedRootScan(t, r, scope, root, "move-initial")
	before, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	song, prior, ok := observationAt(before, root.ID, "Single")
	if !ok {
		t.Fatal("fixture song missing")
	}
	priority := 2
	setHumanFields(t, r, scope, song.ID, Fields{Stage: "mixing", Priority: &priority, NextAction: "Bounce"})
	moves := NewLinkedMoves(r.library)
	req := moveRequest(scope, root, "move-1")
	review := moves.ReviewLinkedMove(workspace.LinkedMoveRequest{MoveID: "move-1", Owner: scope.HomeID, Link: req.Link,
		Items: []workspace.LinkedMoveItem{{From: "Single", To: "Albums/Single", Folder: true}, {From: "Notes.txt", To: "Albums/Notes.txt"}}})
	if len(review.Songs) != 1 || review.Songs[0].Name != "Single" || review.Songs[0].SetUp || review.Unrecorded || review.Refusal != "" {
		t.Fatalf("review: %+v", review)
	}
	moveOnDisk(t, tree.single, filepath.Join(tree.root, "Albums", "Single"))
	beforeFollow, _ := r.library.Read(scope)
	followed := moves.FollowLinkedMove(req, workspace.LinkedMoveItem{From: "Single", To: "Albums/Single", Folder: true})
	if followed.Err != nil || followed.Followed != 1 || len(followed.Unmatched) != 0 {
		t.Fatalf("follow: %+v", followed)
	}
	after, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	// A follow can never be replayed by key, so it spends none of the Home's
	// never-evicted receipts; the revision still moves.
	if len(after.Operations) != len(beforeFollow.Operations) || after.Revision != beforeFollow.Revision+1 {
		t.Fatalf("a follow kept a receipt: %d -> %d operations, revision %d -> %d",
			len(beforeFollow.Operations), len(after.Operations), beforeFollow.Revision, after.Revision)
	}
	moved, observation, ok := observationAt(after, root.ID, filepath.Join("Albums", "Single"))
	if !ok || moved.ID != song.ID || moved.Fields.Stage != "mixing" || moved.Fields.NextAction != "Bounce" ||
		observation.Availability != "available" || observation.FileIdentity != prior.FileIdentity ||
		observation.ScanID != prior.ScanID || observation.MovedFrom != nil || len(after.Entries) != len(before.Entries) {
		t.Fatalf("the song did not keep its record: %+v %+v", moved, observation)
	}
	if len(after.Scans) != len(before.Scans) {
		t.Fatal("a move ran a scan")
	}
	// Undo: the way back follows the same way.
	moveOnDisk(t, filepath.Join(tree.root, "Albums", "Single"), tree.single)
	back := moves.FollowLinkedMove(workspace.LinkedMoveRequest{MoveID: "undo-move-1", Owner: scope.HomeID, Link: req.Link},
		workspace.LinkedMoveItem{From: "Albums/Single", To: "Single", Folder: true})
	if back.Err != nil || back.Followed != 1 {
		t.Fatalf("follow back: %+v", back)
	}
	restored, _ := r.library.Read(scope)
	if entry, _, ok := observationAt(restored, root.ID, "Single"); !ok || entry.ID != song.ID {
		t.Fatal("the song did not follow back")
	}
}

func TestLinkedMoves_AFolderOfSongsMovesWithAllOfThemAtAnyDepth(t *testing.T) {
	requireMoveWalk(t)
	r, scope, _, tree, root := connectedMusicRoot(t)
	collection := filepath.Join(tree.root, "Collection")
	for _, song := range []string{"One", "Two"} {
		if err := os.MkdirAll(filepath.Join(collection, song), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(collection, song, song+".rpp"), []byte("never read"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	reviewedRootScan(t, r, scope, root, "collection-root")
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	scopedScan(t, r, scope, root.ID, scopeIDFor(t, doc, root.ID, "Collection"), "collection-scope")
	before, _ := r.library.Read(scope)
	one, _, okOne := observationAt(before, root.ID, filepath.Join("Collection", "One"))
	two, _, okTwo := observationAt(before, root.ID, filepath.Join("Collection", "Two"))
	if !okOne || !okTwo {
		t.Fatal("fixture songs missing")
	}
	moves := NewLinkedMoves(r.library)
	req := moveRequest(scope, root, "move-2")
	req.Items = []workspace.LinkedMoveItem{{From: "Collection", To: "Archive/Collection", Folder: true}}
	if review := moves.ReviewLinkedMove(req); len(review.Songs) != 2 {
		t.Fatalf("review missed songs: %+v", review)
	}
	moveOnDisk(t, collection, filepath.Join(tree.root, "Archive", "Collection"))
	followed := moves.FollowLinkedMove(req, req.Items[0])
	if followed.Err != nil || followed.Followed != 2 {
		t.Fatalf("follow: %+v", followed)
	}
	after, _ := r.library.Read(scope)
	for _, want := range []struct {
		id, folder string
	}{{one.ID, filepath.Join("Archive", "Collection", "One")}, {two.ID, filepath.Join("Archive", "Collection", "Two")}} {
		if entry, _, ok := observationAt(after, root.ID, want.folder); !ok || entry.ID != want.id {
			t.Fatalf("song not at %s", want.folder)
		}
	}
}

func TestLinkedMoves_ASongThatCannotBeMatchedIsNeverShownWhereItIsNot(t *testing.T) {
	requireMoveWalk(t)
	r, scope, _, tree, root := connectedMusicRoot(t)
	reviewedRootScan(t, r, scope, root, "unmatched-initial")
	moveOnDisk(t, tree.single, filepath.Join(tree.root, "Albums", "Single"))
	// The project file is gone at the new place: no project-file name in
	// common, so the rule merges nothing.
	if err := os.Remove(filepath.Join(tree.root, "Albums", "Single", "Song.rpp")); err != nil {
		t.Fatal(err)
	}
	before, _ := r.library.Read(scope)
	followed := NewLinkedMoves(r.library).FollowLinkedMove(moveRequest(scope, root, "move-3"),
		workspace.LinkedMoveItem{From: "Single", To: "Albums/Single", Folder: true})
	if followed.Err != nil || followed.Followed != 0 || len(followed.Unmatched) != 1 || followed.Unmatched[0] != "Single" {
		t.Fatalf("follow: %+v", followed)
	}
	after, _ := r.library.Read(scope)
	if _, observation, ok := observationAt(after, root.ID, "Single"); ok {
		t.Fatalf("the song still shows at its old place: %+v", observation)
	}
	marked := false
	for _, entry := range after.Entries {
		for _, observation := range entry.Observations {
			marked = marked || (observation.RelativeFolder == "Single" && observation.Availability == "unavailable")
		}
	}
	if !marked {
		t.Fatal("the unmatched song was not marked not available")
	}
	if len(after.Entries) != len(before.Entries) {
		t.Fatal("an unmatched move made a record")
	}
}

// A link wider than the root (the Home links the folder above it): a song moved
// out of its root has no place there to be found at, and is marked not
// available rather than left showing where it is not.
func TestLinkedMoves_ASongMovedOutOfItsRootIsMarkedNotAvailable(t *testing.T) {
	requireMoveWalk(t)
	r, scope, _, tree, root := connectedMusicRoot(t)
	reviewedRootScan(t, r, scope, root, "leave-initial")
	outside := filepath.Join(filepath.Dir(root.Path), "Elsewhere")
	moveOnDisk(t, tree.single, filepath.Join(outside, "Single"))
	wide := workspace.LinkedMoveRequest{MoveID: "move-6", Owner: scope.HomeID,
		Link: workspace.DirectoryReference{ID: "wide", WorkspaceID: scope.HomeID, Path: filepath.Dir(root.Path)}}
	from := filepath.Base(root.Path) + "/Single"
	followed := NewLinkedMoves(r.library).FollowLinkedMove(wide, workspace.LinkedMoveItem{From: from, To: "Elsewhere/Single", Folder: true})
	if followed.Err != nil || followed.Followed != 0 || len(followed.Unmatched) != 1 {
		t.Fatalf("follow: %+v", followed)
	}
	after, _ := r.library.Read(scope)
	if _, observation, ok := observationAt(after, root.ID, "Single"); ok {
		t.Fatalf("the song still shows in a root it left: %+v", observation)
	}
}

func TestLinkedMoves_ALeftOutDestinationAndAReadOnlyHomeAreSaid(t *testing.T) {
	requireMoveWalk(t)
	r, scope, file, tree, root := connectedMusicRoot(t)
	reviewedRootScan(t, r, scope, root, "leftout-initial")
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "reading", action: "edit_fields", digest: "reading"},
		func(current *Document) (string, error) {
			current.Readings = append(current.Readings, FolderReading{SchemaVersion: readingSchemaVersion, RootID: root.ID, Revision: 1,
				Rulings: []Ruling{{Branch: "Old takes", Verdict: VerdictLeftOut, Reason: ReasonBackup, ConfirmedAt: time.Now().UTC()}}})
			return "reading", nil
		}); err != nil {
		t.Fatal(err)
	}
	moves := NewLinkedMoves(r.library)
	req := moveRequest(scope, root, "move-4")
	req.Items = []workspace.LinkedMoveItem{{From: "Single", To: "Old takes/Single", Folder: true}}
	review := moves.ReviewLinkedMove(req)
	if len(review.Songs) != 1 || !review.Songs[0].LeavesList {
		t.Fatalf("a left-out destination was not said: %+v", review)
	}
	req.Items[0].To = "Kept/Single"
	if review := moves.ReviewLinkedMove(req); len(review.Songs) != 1 || review.Songs[0].LeavesList {
		t.Fatalf("a kept destination said the song leaves: %+v", review)
	}
	if err := file.Update(scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.PluginAvailable = false
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if review := moves.ReviewLinkedMove(req); !review.Unrecorded || review.Refusal != "" {
		t.Fatalf("a read-only Home with songs not set up: %+v", review)
	}
	_ = tree
}

func TestLinkedMoves_ASetUpSongIsCarriedOnlyByAHomeThatCanRecordIt(t *testing.T) {
	requireMoveWalk(t)
	r, scope, file, tree, root := connectedMusicRoot(t)
	key := workspace.AssistantProgramKey{OwnerUserID: scope.OwnerUserID, PluginID: scope.ProviderID, ProgramID: scope.ProgramID}
	child := &workspace.Workspace{ID: "linked-song", Name: "Linked", OwnerUserID: scope.OwnerUserID,
		Status: workspace.StatusActive, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	link := &workspace.AssistantProjectLink{ID: workspace.AssistantProjectLinkID(scope.HomeID, child.ID),
		StationWorkspaceID: scope.HomeID, Key: key, StateRevision: 1}
	child.SetAssistantProjectLink(link)
	if err := attachFixtureProject(child, "Song", tree.single, "Song.rpp", "approved-directory"); err != nil {
		t.Fatal(err)
	}
	if err := file.Save(child); err != nil {
		t.Fatal(err)
	}
	if err := file.Update(scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.LinkedProjectIDs = append(state.LinkedProjectIDs, child.ID)
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	doc, err := r.library.Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.library.mutate(scope, doc.Revision, operation{key: "linked", action: "edit_fields", digest: "saved"},
		func(current *Document) (string, error) {
			current.Entries = append(current.Entries, Entry{ID: newID(), Revision: 1,
				Link:   &ExactLink{WorkspaceID: child.ID, LinkID: link.ID, Revision: link.StateRevision},
				Fields: Fields{DisplayName: "Night Drive", Revision: 1}})
			return "linked", nil
		}); err != nil {
		t.Fatal(err)
	}
	reviewedRootScan(t, r, scope, root, "setup-adopt")
	stored := mustGet(t, file, child.ID)
	ref, err := stored.GetDirectoryReference("approved-directory")
	if err != nil {
		t.Fatal(err)
	}
	moves := NewLinkedMoves(r.library)
	req := moveRequest(scope, root, "move-5")
	req.Items = []workspace.LinkedMoveItem{{From: "Single", To: "Albums/Single", Folder: true}}
	req.Occupants = map[string][]workspace.DirectoryReference{child.ID: {*ref}, "stranger": {{ID: "x", Path: tree.single}}}
	review := moves.ReviewLinkedMove(req)
	carry, carried := review.Carried[child.ID]
	if !carried || carry.Song != "Night Drive" || carry.RefID != ref.ID || carry.File != "Song.rpp" || review.Refusal != "" {
		t.Fatalf("a set-up song of this Home was not carried: %+v", review)
	}
	if _, stranger := review.Carried["stranger"]; stranger {
		t.Fatal("a workspace that is not a song of this Home was carried")
	}
	if len(review.Songs) != 1 || !review.Songs[0].SetUp || review.Songs[0].Name != "Night Drive" {
		t.Fatalf("the set-up song is not one the move takes: %+v", review.Songs)
	}
	if err := file.Update(scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.PluginAvailable = false
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if review := moves.ReviewLinkedMove(req); !strings.Contains(review.Refusal, "“Night Drive” is set up") {
		t.Fatalf("a read-only Home carried a set-up song: %+v", review)
	}
}
