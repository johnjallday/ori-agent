package workspace

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// recordedLooks stands in for the folder agent behind the two doors.
type recordedLooks struct {
	mu       sync.Mutex
	will     bool
	linked   []DirectoryReference
	unlinked []string
}

func (r *recordedLooks) WillLook(context.Context, *Workspace) bool { return r.will }

func (r *recordedLooks) Linked(_ context.Context, ws *Workspace, ref DirectoryReference) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if ws == nil || ws.ID != ref.WorkspaceID {
		return false
	}
	r.linked = append(r.linked, ref)
	return true
}

func (r *recordedLooks) Unlinked(workspaceID, linkID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.unlinked = append(r.unlinked, workspaceID+"/"+linkID)
}

type lookResponse struct {
	linkResponse
	Look bool `json:"look"`
}

// linkAsking presses a door that asks for the lead's look.
func (f *linkFixture) linkAsking(path, access string, look bool) lookResponse {
	f.t.Helper()
	token, err := f.selections.IssueFor(path, "ws-1")
	if err != nil {
		f.t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"selection_token": token, "access": access, "look": look})
	res := createDirectory(f.t, f.handler, "ws-1", string(body))
	out := lookResponse{linkResponse: linkResponse{status: res.Code, body: res.Body.String()}}
	_ = json.Unmarshal(res.Body.Bytes(), &out)
	_ = json.Unmarshal(res.Body.Bytes(), &out.linkResponse)
	return out
}

func TestLinkedFolderLook_StartsOnlyForADoorsWriteLinkThatAsks(t *testing.T) {
	f := newLinkFixture(t)
	looks := &recordedLooks{will: true}
	f.handler.SetLinkedFolderLooks(looks)

	// Every other caller links as it always did and starts nothing: no flag, a
	// read link, or a path spelled out by the caller.
	if res := f.linkAsking(realDir(t, f.outside, "Plain"), LinkedFolderWrite, false); res.status != http.StatusCreated || res.Look {
		t.Fatalf("no flag: %d %s", res.status, res.body)
	}
	if res := f.linkAsking(realDir(t, f.outside, "Reference"), LinkedFolderRead, true); res.status != http.StatusCreated || res.Look {
		t.Fatalf("read link: %d %s", res.status, res.body)
	}
	spelled, _ := json.Marshal(map[string]any{"name": "Typed", "path": realDir(t, f.outside, "Typed"), "access": LinkedFolderWrite, "look": true})
	if res := createDirectory(t, f.handler, "ws-1", string(spelled)); res.Code != http.StatusForbidden {
		t.Fatalf("spelled path: %d %s", res.Code, res.Body)
	}
	if len(looks.linked) != 0 {
		t.Fatalf("a look started for %+v", looks.linked)
	}

	res := f.linkAsking(realDir(t, f.outside, "Night Drive"), LinkedFolderWrite, true)
	if res.status != http.StatusCreated || !res.Look || res.Dir.ID == "" {
		t.Fatalf("door link: %d %s", res.status, res.body)
	}
	if len(looks.linked) != 1 || looks.linked[0].ID != res.Dir.ID || looks.linked[0].WorkspaceID != "ws-1" {
		t.Fatalf("looks = %+v", looks.linked)
	}

	f.unlink(res.Dir.ID)
	if len(looks.unlinked) != 1 || looks.unlinked[0] != "ws-1/"+res.Dir.ID {
		t.Fatalf("unlinked = %v", looks.unlinked)
	}
}

// PRD 4: a link Ori makes read only still gets a look.
func TestLinkedFolderLook_AReadOnlyLinkOriMadeStillLooks(t *testing.T) {
	f := newLinkFixture(t)
	looks := &recordedLooks{will: true}
	f.handler.SetLinkedFolderLooks(looks)
	folder := realDir(t, f.outside, "Songs")
	other := newTestWorkspace("ws-2", "Songs")
	other.SharedData = map[string]any{AnchorDirectoryReferenceIDKey: "anchor"}
	other.DirectoryReferences = []DirectoryReference{{ID: "anchor", WorkspaceID: "ws-2", Name: "Songs", Path: folder}}
	if err := f.store.Save(other); err != nil {
		t.Fatal(err)
	}
	res := f.linkAsking(folder, LinkedFolderWrite, true)
	if res.status != http.StatusCreated || res.Dir.Access != LinkedFolderRead || res.Note == "" || !res.Look || len(looks.linked) != 1 {
		t.Fatalf("read-only link: %d %s looks %+v", res.status, res.body, looks.linked)
	}
}

func TestLinkedFolderLook_PreviewSaysWhetherALookWillStart(t *testing.T) {
	f := newLinkFixture(t)
	read := func() bool {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.SetPathValue("workspaceID", "ws-1")
		res := httptest.NewRecorder()
		f.handler.ListDirectories(res, req)
		var out struct {
			Preview LinkedFolderPreview `json:"link_access"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.Preview.Look
	}
	if read() {
		t.Fatal("no folder agent, yet the preview promises a look")
	}
	looks := &recordedLooks{}
	f.handler.SetLinkedFolderLooks(looks)
	if read() {
		t.Fatal("a workspace with no look promised one")
	}
	looks.will = true
	if !read() {
		t.Fatal("the preview hides a look that will start")
	}
}
