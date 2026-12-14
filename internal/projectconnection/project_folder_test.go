package projectconnection

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/johnjallday/ori-agent/internal/pathselection"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// projectFolderSelections marks some selections as one project folder itself,
// as the library's reviewed resolver does for a side-by-side song.
type projectFolderSelections struct {
	*pathselection.Store
	projects map[string]bool
}

func (s projectFolderSelections) SelectsProjectFolder(token string) bool { return s.projects[token] }

// treeFingerprint is every path under root with its kind, size and save time.
func treeFingerprint(t *testing.T, root string) map[string]string {
	t.Helper()
	result := map[string]string{}
	if err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		result[path] = fmt.Sprint(info.Mode(), info.ModTime(), info.Size())
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return result
}

// A side-by-side song's workspace holds its project folder alone: the folder
// is attached by its identity and never listed, each of two songs in one
// folder owns its own project, one project is never taken twice, and nothing
// claims the folder they sit in (side-by-side-songs 11 to 15).
func TestScanProjectFolder_EachSideBySideProjectIsItsOwnWorkspace(t *testing.T) {
	folders, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = folders.Close() })
	store := workspace.NewSyncStore(workspace.NewInMemoryStore(), folders)
	selections := projectFolderSelections{Store: pathselection.NewStore(), projects: map[string]bool{}}
	service := NewService(store, selections)

	sessions := filepath.Join(t.TempDir(), "Logic Sessions")
	for _, dir := range []string{"A.logicx/Alternatives", "B.logicx"} {
		if err := os.MkdirAll(filepath.Join(sessions, dir), 0o750); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(sessions, "A.logicx", "Alternatives", "inside"), []byte("never read"), 0o600); err != nil {
		t.Fatal(err)
	}
	before := treeFingerprint(t, sessions)
	template := connectionTemplate(t)
	template.ProjectConnection.AttachExisting = &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".logicx"}}

	put := func(name, run string) (CommitResult, error) {
		token, err := selections.Issue(filepath.Join(sessions, name+".logicx"))
		if err != nil {
			t.Fatal(err)
		}
		selections.projects[token] = true
		scope := Scope{OwnerUserID: "owner-1", RunID: run, Template: template}
		request := Request{ModeID: projecttemplates.ProjectConnectionExistingProject, SelectionToken: token,
			EntryName: name + ".logicx", WorkspaceName: name}
		preview, err := service.Preview(context.Background(), scope, request)
		if err != nil {
			return CommitResult{}, err
		}
		if preview.Projection.SelectedFolder != filepath.Join(sessions, name+".logicx") ||
			!reflect.DeepEqual(preview.Projection.EntryCandidates, []string{name + ".logicx"}) {
			t.Fatalf("%s preview: %+v", name, preview.Projection)
		}
		return service.Commit(context.Background(), scope, request, preview.InputDigest, preview.OwnerDigest)
	}

	a, err := put("A", "run-a")
	if err != nil {
		t.Fatal(err)
	}
	child, err := store.Get(a.ProjectWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	locator, err := workspace.GetProjectEntryLocator(child.SharedData)
	if err != nil || locator == nil || !locator.IsReference() {
		t.Fatalf("locator: %+v %v", locator, err)
	}
	if len(child.DirectoryReferences) != 1 || child.DirectoryReferences[0].Path != filepath.Join(sessions, "A.logicx") {
		t.Fatalf("the workspace reaches more than its project: %+v", child.DirectoryReferences)
	}
	root, _ := store.GetFolderPath(child.ID)
	if resolved, err := workspace.ResolveProjectEntry(child, root); err != nil || resolved.AbsolutePath != filepath.Join(sessions, "A.logicx") {
		t.Fatalf("resolved: %+v %v", resolved, err)
	}

	// A second song from the same folder goes on the map too (14).
	b, err := put("B", "run-b")
	if err != nil || b.ProjectWorkspaceID == a.ProjectWorkspaceID {
		t.Fatalf("second song: %+v %v", b, err)
	}
	// Each owns its own project; nothing owns the folder they sit in.
	for name, want := range map[string]string{"A.logicx": a.ProjectWorkspaceID, "B.logicx": b.ProjectWorkspaceID} {
		if owner, err := FindFolderOwner(store, filepath.Join(sessions, name), ""); err != nil || owner == nil || owner.WorkspaceID != want {
			t.Fatalf("%s owner: %+v %v", name, owner, err)
		}
	}
	if owner, err := FindFolderOwner(store, sessions, ""); err != nil || owner != nil {
		t.Fatalf("the side-by-side folder was claimed: %+v %v", owner, err)
	}
	// One project is never taken twice.
	if _, err := put("A", "run-a-again"); !errors.Is(err, ErrChanged) {
		t.Fatalf("a project taken twice: %v", err)
	}
	if after := treeFingerprint(t, sessions); !reflect.DeepEqual(after, before) {
		t.Fatalf("the side-by-side folder changed: before=%#v after=%#v", before, after)
	}

	// The folder they sit in, picked as one folder, keeps its refusal.
	token, _ := selections.Issue(sessions)
	scope := Scope{OwnerUserID: "owner-1", RunID: "run-folder", Template: template}
	if _, err := service.Preview(context.Background(), scope, Request{ModeID: projecttemplates.ProjectConnectionExistingProject,
		SelectionToken: token, WorkspaceName: "Sessions"}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("the side-by-side folder itself: %v", err)
	}
}

func TestScanProjectFolder_TakesOnlyAProjectFolderItself(t *testing.T) {
	plainSong := &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".logicx"}}
	base := t.TempDir()
	plain := filepath.Join(base, "Plain")
	if err := os.Mkdir(plain, 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := ScanProjectFolder(plain, plainSong); !errors.Is(err, ErrFolderUnavailable) {
		t.Fatalf("a plain folder was taken as a project: %v", err)
	}
	project := filepath.Join(base, "Night.logicx")
	if err := os.Mkdir(project, 0o750); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "Link.logicx")
	if err := os.Symlink(project, link); err != nil {
		t.Fatal(err)
	}
	if _, err := ScanProjectFolder(link, plainSong); !errors.Is(err, ErrFolderUnavailable) {
		t.Fatalf("a link was taken as a project: %v", err)
	}
	if _, err := ScanProjectFolder(project, &projecttemplates.AttachExistingDeclaration{EntryExtensions: []string{".als"}}); !errors.Is(err, ErrNoProjectEntry) {
		t.Fatalf("a project of a type the team does not open: %v", err)
	}
	scan, err := ScanProjectFolder(project, plainSong)
	if err != nil || !reflect.DeepEqual(scan.Candidates, []string{"Night.logicx"}) {
		t.Fatalf("scan: %+v %v", scan, err)
	}
	ws := &workspace.Workspace{ID: "night"}
	if err := scan.RecordAttachment(ws, "Night", "Other.logicx", "ref"); !errors.Is(err, ErrEntryNotFound) {
		t.Fatalf("another entry was recorded: %v", err)
	}
}
