package workspace

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func TestLinkedFileSourceBoundary(t *testing.T) {
	store, ws, handler := newFolderHandlerTest(t, "track-2", "Track-2")
	own, err := store.GetFolderPath(ws.ID)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := store.Update(ws.ID, func(w *Workspace) error {
		w.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
		w.DirectoryReferences = []DirectoryReference{
			{ID: "anchor", WorkspaceID: w.ID, Path: root, Name: "Music"},
			{ID: "own", WorkspaceID: w.ID, Path: own},
			{ID: "files", WorkspaceID: w.ID, Path: filepath.Join(own, "files")},
			{ID: "foreign", WorkspaceID: "track-1", Path: root},
			{ID: "catalog", WorkspaceID: w.ID, Path: root, Purpose: "sample_library"},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	response := map[string]any{}
	handler.addLinkedFileSources(ws.ID, response)
	body, _ := json.Marshal(response)
	if string(body) != `{"linked_sources":[{"id":"anchor","name":"Music","access":"read"}]}` {
		t.Fatalf("sources = %s", body)
	}
	for _, id := range []string{"own", "foreign", "catalog", "files", "unknown"} {
		if _, err := handler.linkedFileSource(ws.ID, id); err == nil {
			t.Fatalf("admitted %s", id)
		}
	}
	page := func(path string) (int, string) {
		r := httptest.NewRequest("GET", "/?path="+path, nil)
		r.SetPathValue("workspaceID", ws.ID)
		r.SetPathValue("dirId", "anchor")
		out := httptest.NewRecorder()
		handler.ListLinkedFilePage(out, r)
		return out.Code, out.Body.String()
	}
	if err := os.Mkdir(filepath.Join(root, "Album"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".secret", "workspace.json", "Album/Song.rpp"} {
		if err := os.WriteFile(filepath.Join(root, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	code, listing := page("")
	if code != 200 || !strings.Contains(listing, `"Album"`) || strings.Contains(listing, ".secret") || strings.Contains(listing, "workspace.json") || strings.Contains(listing, "Song.rpp") {
		t.Fatalf("root %d %s", code, listing)
	}
	if code, listing := page("Album"); code != 200 || !strings.Contains(listing, "Album/Song.rpp") {
		t.Fatalf("child %d %s", code, listing)
	}
	if err := os.Remove(filepath.Join(root, "Album/Song.rpp")); err != nil {
		t.Fatal(err)
	}
	if code, listing := page("Album"); code != 200 || strings.Contains(listing, "Song.rpp") {
		t.Fatalf("empty %d %s", code, listing)
	}
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	if code, listing := page(""); code != 404 || strings.Contains(listing, root) {
		t.Fatalf("missing %d %s", code, listing)
	}
}

func TestLinkedFileSupplementRequiresStampOfOriginalTopLevelFolder(t *testing.T) {
	root := t.TempDir()
	source := DirectoryReference{WorkspaceID: "documents", ID: "link", Path: root}
	name := "Travel plans"
	path := filepath.Join(root, name)
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(path, "Hidden"), 0o750); err != nil {
		t.Fatal(err)
	}
	page, err := listContainedPage(root, "")
	if err != nil || len(page.Entries) != 1 {
		t.Fatal(err)
	}
	stamp := directoryid.ListingStamp(source.WorkspaceID, source.ID, name, page.rootIdentity, page.Entries[0].Version.Identity)
	if stamp == "" {
		t.Skip("physical identities unavailable")
	}
	check := func(encoded, value string, want int) {
		t.Helper()
		listing := DirectoryListing{rootIdentity: page.rootIdentity, Truncated: true}
		includeLinkedOriginal(source, &listing, encoded, value)
		includeLinkedOriginal(source, &listing, encoded, value)
		if len(listing.Entries) != want || want == 1 && (!listing.Entries[0].folderVerified || listing.Entries[0].Name != name) {
			t.Fatal(listing.Entries)
		}
	}
	check("Travel%20plans", stamp, 1)
	check("Travel%20plans", "wrong", 0)
	check("Travel%20plans%2FHidden", stamp, 0)
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	check("Travel%20plans", stamp, 0)
}

func TestLinkedFilePageCapsInspectedEntries(t *testing.T) {
	root := t.TempDir()
	for i := 0; i <= DirectoryListMaxEntries; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("%04d", i)), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	listing, err := listContainedPage(root, "")
	if err != nil || !listing.Truncated || len(listing.Entries) != DirectoryListMaxEntries {
		t.Fatalf("partial=%v count=%d err=%v", listing.Truncated, len(listing.Entries), err)
	}
}

func TestLinkedDocumentBeyondFirstPageHasOnlyReadSelections(t *testing.T) {
	f := newLinkedOpenFixture(t, "document-shelf")
	dir := filepath.Join(f.root, "Filed")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	files := map[string]bool{}
	for i := 0; i <= DirectoryListMaxEntries; i++ {
		name := fmt.Sprintf("receipt %d.txt", i)
		if err := os.WriteFile(filepath.Join(dir, name), []byte("sample"), 0600); err != nil {
			t.Fatal(err)
		}
		files[name] = true
	}
	page, err := listContainedPage(f.root, "Filed")
	if err != nil || !page.Truncated {
		t.Fatal("expected a bounded listing", err)
	}
	for _, e := range page.Entries {
		delete(files, e.Name)
	}
	if len(files) != 1 {
		t.Fatal("missing files", len(files))
	}
	for name := range files {
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		v := sourceVersion(info)
		stamp := directoryid.FileListingStamp(f.id, "project", "Filed/"+name, v.Identity, v.Modified, v.Changed)
		get := func(encoded, token, addr string) *httptest.ResponseRecorder {
			r := httptest.NewRequest("GET", "http://localhost/entries?path=Filed", nil)
			r.RemoteAddr = addr
			r.SetPathValue("workspaceID", f.id)
			r.SetPathValue("dirId", "project")
			r.Header.Set("X-Ori-File-Name", encoded)
			r.Header.Set("X-Ori-File-Stamp", token)
			out := httptest.NewRecorder()
			f.h.ListLinkedFilePage(out, r)
			return out
		}
		local := "127.0.0.1:1234"
		encoded := strings.ReplaceAll(name, " ", "%20")
		out := get(encoded, stamp, local)
		var response struct {
			Entries []struct {
				linkedActions
				Path  string
				Stamp string `json:"file_stamp"`
			}
		}
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &response) != nil || len(response.Entries) != 1 {
			t.Fatalf("exact listing %d %s", out.Code, out.Body.String())
		}
		row := response.Entries[0]
		if row.Path != "Filed/"+name || row.Stamp != stamp || row.PreviewSelection == "" || row.Selection == "" || row.TrashSelection != "" || row.MoveSelection != "" {
			t.Fatal(row)
		}
		if get(encoded, "old", local).Code != 404 || get(encoded, stamp, "192.0.2.1:1234").Code != 404 || get("..%2f"+encoded, stamp, local).Code != 404 {
			t.Fatal("accepted an unverified original")
		}
	}
}
