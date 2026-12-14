package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// projectFolderFixture is a song folder that holds one project folder (a
// PR 6a song) with a file planted inside it, and a workspace linked to that
// folder and one linked to the project folder itself (a side-by-side song).
func projectFolderFixture(t *testing.T) (song, project string, inFolder, isProject *Workspace) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	song = filepath.Join(base, "Night Drive")
	project = filepath.Join(song, "Night Drive.logicx")
	if err := os.MkdirAll(filepath.Join(project, "Alternatives"), 0o750); err != nil {
		t.Fatal(err)
	}
	for path, body := range map[string]string{
		filepath.Join(project, "Alternatives", "planted-secret.txt"): "inside a project",
		filepath.Join(song, "notes.txt"):                             "beside it",
	} {
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	inFolder = &Workspace{ID: "in-folder", DirectoryReferences: []DirectoryReference{{ID: "song", Name: "Night Drive", Path: song, WorkspaceID: "in-folder"}}}
	isProject = &Workspace{ID: "is-project", DirectoryReferences: []DirectoryReference{{ID: "project", Name: "Night Drive", Path: project, WorkspaceID: "is-project"}}}
	return song, project, inFolder, isProject
}

func TestProjectFolders_NoWalkerListsOrReadsInsideOne(t *testing.T) {
	song, project, inFolder, isProject := projectFolderFixture(t)

	// The contained reader (Files, the assistants' file readers): the project
	// folder is one row of kind "project", never expanded, and a path into it
	// or a root that is one is refused.
	listing, err := ListContainedEntries(song, "", 3)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]string{}
	for _, entry := range listing.Entries {
		kinds[entry.RelativePath] = entry.Kind
	}
	if kinds["Night Drive.logicx"] != DirectoryEntryProject || len(kinds) != 2 {
		t.Fatalf("contained listing: %+v", kinds)
	}
	if _, err := ListContainedEntries(song, "Night Drive.logicx", 1); err == nil {
		t.Fatal("listed inside a project folder")
	}
	if _, err := ReadContainedFile(song, "Night Drive.logicx/Alternatives/planted-secret.txt", 1024); err == nil {
		t.Fatal("read inside a project folder")
	}
	if _, err := ListContainedEntries(project, "", 1); !errors.Is(err, ErrSourceExcluded) {
		t.Fatalf("listed a root that is a project folder: %v", err)
	}
	if _, err := ReadContainedFile(project, "Alternatives/planted-secret.txt", 1024); !errors.Is(err, ErrSourceExcluded) {
		t.Fatalf("read inside a root that is a project folder: %v", err)
	}

	// The older linked-directory readers behind the assistants' directory tools.
	entries, err := inFolder.ListDirectoryEntries("song", "", 3)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries.Entries {
		if strings.Contains(entry.RelativePath, "/") {
			t.Fatalf("listed inside the project folder: %+v", entries.Entries)
		}
		if entry.Name == "Night Drive.logicx" && entry.Kind != DirectoryEntryProject {
			t.Fatalf("project folder kind: %+v", entry)
		}
	}
	if _, _, _, err := inFolder.OpenDirectoryFile("song", "Night Drive.logicx/Alternatives/planted-secret.txt"); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("opened a file inside a project folder: %v", err)
	}
	if _, err := isProject.ListDirectoryEntries("project", "", 3); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("listed a link that is a project folder: %v", err)
	}
	if _, _, _, err := isProject.OpenDirectoryFile("project", "Alternatives/planted-secret.txt"); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("opened a file in a link that is a project folder: %v", err)
	}
	files, err := inFolder.ListDirectoryFiles("song")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if strings.Contains(file.RelativePath, "Alternatives") {
			t.Fatalf("walked into the project folder: %+v", files)
		}
	}
	if _, err := isProject.ListDirectoryFiles("project"); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("walked a link that is a project folder: %v", err)
	}

	// A filesystem tool server never gets a project folder as a root.
	if roots := collectWorkspaceDirectoryRoots(isProject); len(roots) != 0 {
		t.Fatalf("a project folder became a tool root: %v", roots)
	}
	if roots := collectWorkspaceDirectoryRoots(inFolder); len(roots) != 1 || roots[0] != song {
		t.Fatalf("the song folder root: %v", roots)
	}

	// Files is told the link is one project.
	if view := isProject.ViewLinkedFolder(isProject.DirectoryReferences[0], ""); !view.Project {
		t.Fatalf("view: %+v", view)
	}
	if view := inFolder.ViewLinkedFolder(inFolder.DirectoryReferences[0], ""); view.Project {
		t.Fatalf("a song folder marked as a project: %+v", view)
	}
}

// A link with a plain name into a project folder, and a linked folder that
// sits inside one, are refused like the project folder itself.
func TestProjectFolders_LinksIntoAndFoldersInsideAProjectAreRefused(t *testing.T) {
	song, project, inFolder, _ := projectFolderFixture(t)
	if err := os.Symlink(project, filepath.Join(song, "Glass")); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"Glass", "Glass/Alternatives"} {
		if _, err := inFolder.ListDirectoryEntries("song", rel, 1); !errors.Is(err, ErrDirectoryProject) {
			t.Fatalf("listed through a link into a project folder (%s): %v", rel, err)
		}
	}
	if _, _, _, err := inFolder.OpenDirectoryFile("song", "Glass/Alternatives/planted-secret.txt"); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("read through a link into a project folder: %v", err)
	}
	inside := filepath.Join(project, "Alternatives")
	deep := &Workspace{ID: "deep", DirectoryReferences: []DirectoryReference{{ID: "deep", Name: "Takes", Path: inside, WorkspaceID: "deep"}}}
	if _, err := deep.ListDirectoryEntries("deep", "", 1); !errors.Is(err, ErrDirectoryProject) {
		t.Fatalf("listed a linked folder inside a project folder: %v", err)
	}
	if _, err := ListContainedEntries(inside, "", 1); !errors.Is(err, ErrSourceExcluded) {
		t.Fatalf("contained listing inside a project folder: %v", err)
	}
	if roots := collectWorkspaceDirectoryRoots(deep); len(roots) != 0 {
		t.Fatalf("a folder inside a project folder became a tool root: %v", roots)
	}
}

func TestProjectFolders_AReferenceThatIsTheProjectResolves(t *testing.T) {
	_, project, _, isProject := projectFolderFixture(t)
	isProject.SharedData = map[string]any{}
	if err := SetProjectEntryLocator(isProject.SharedData, ProjectEntryLocator{SchemaVersion: ProjectEntryLocatorSchemaVersion,
		Kind: ProjectEntryDirectoryReference, DirectoryReferenceID: "project", RelativePath: ProjectEntryIsReference}); err != nil {
		t.Fatal(err)
	}
	locator, err := GetProjectEntryLocator(isProject.SharedData)
	if err != nil || locator == nil || !locator.IsReference() {
		t.Fatalf("locator: %+v %v", locator, err)
	}
	resolved, err := ResolveProjectEntry(isProject, t.TempDir())
	if err != nil || resolved.AbsolutePath != project {
		t.Fatalf("resolved: %+v %v", resolved, err)
	}
	// "." is the reference itself only for a project folder, and never for a
	// managed workspace's entry.
	plain := &Workspace{ID: "plain", SharedData: map[string]any{}, DirectoryReferences: []DirectoryReference{{ID: "dir", Name: "Plain", Path: filepath.Dir(project), WorkspaceID: "plain"}}}
	if err := SetProjectEntryLocator(plain.SharedData, ProjectEntryLocator{SchemaVersion: ProjectEntryLocatorSchemaVersion,
		Kind: ProjectEntryDirectoryReference, DirectoryReferenceID: "dir", RelativePath: ProjectEntryIsReference}); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveProjectEntry(plain, t.TempDir()); !errors.Is(err, ErrProjectEntryUnsafe) {
		t.Fatalf("a plain folder resolved as a project: %v", err)
	}
	if err := SetProjectEntryLocator(map[string]any{}, ProjectEntryLocator{SchemaVersion: ProjectEntryLocatorSchemaVersion,
		Kind: ProjectEntryManagedWorkspace, RelativePath: ProjectEntryIsReference}); err == nil {
		t.Fatal("a managed entry of \".\" was accepted")
	}
	if _, _, err := ProjectEntrySource(isProject, t.TempDir()); err == nil {
		t.Fatal("a project folder became a source to read inside")
	}
}
