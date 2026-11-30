//go:build darwin || linux

package workspace

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/pathselection"
)

func TestFolderCopyReviewAndPublish(t *testing.T) {
	store, ws, h := newFolderHandlerTest(t, "branding", "Branding")
	src := filepath.Join(t.TempDir(), "Brand Assets")
	logo := filepath.Join(src, "Logos", "primary.svg")
	if err := os.MkdirAll(filepath.Dir(logo), 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(logo, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	selections := pathselection.NewStore()
	h.SetTrustedPathSelectionIssuer(selections)
	h.SetTypedFolderPathChecker(&fakeTypedFolderPaths{typed: TypedFolderPath{Path: src}})
	post := func(fn http.HandlerFunc, id, key, val string, status int) map[string]any {
		t.Helper()
		b, _ := json.Marshal(map[string]string{key: val})
		r := httptest.NewRequest("POST", "http://localhost/", bytes.NewReader(b))
		r.RemoteAddr = "127.0.0.1:9999"
		r.Header.Set("Origin", "http://localhost")
		r.SetPathValue("workspaceID", id)
		w := httptest.NewRecorder()
		fn(w, r)
		if w.Code != status {
			t.Fatalf("status %d: %s (want %d)", w.Code, w.Body, status)
		}
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	token, _ := selections.IssueFor(src, ws.ID)
	setup, _ := selections.Issue(src)
	preview := func() string {
		return post(h.previewFolderCopy, ws.ID, "selection_token", token, 200)["review_token"].(string)
	}
	confirm := func(token string, status int) { post(h.confirmFolderCopy, ws.ID, "review_token", token, status) }
	post(h.previewFolderCopy, ws.ID, "path", src, 400)
	post(h.previewFolderCopy, "other", "selection_token", token, 400)
	confirm(token, 409)
	post(h.previewFolderCopy, ws.ID, "setup_selection", setup, 200)
	review := preview()
	parent := store.GetFilesPath(ws.ID)
	dest := filepath.Join(parent, "Brand Assets")
	if _, err := os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("preview wrote destination")
	}
	if err := os.WriteFile(logo, []byte("edited"), 0600); err != nil {
		t.Fatal(err)
	}
	confirm(review, 409)
	review = preview()
	if err := os.Mkdir(dest, 0750); err != nil {
		t.Fatal(err)
	}
	confirm(review, 409)
	if err := os.Remove(dest); err != nil {
		t.Fatal(err)
	}
	review = preview()
	post(h.confirmFolderCopy, "other", "review_token", review, 409)
	confirm(review, 201)
	confirm(review, 409)
	post(h.previewFolderCopy, ws.ID, "selection_token", token, 409)
	if err := os.Remove(logo); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dest, "Logos", "primary.svg"))
	if err != nil || string(data) != "edited" {
		t.Fatalf("copy: %s %v", data, err)
	}
	loaded, err := store.Get(ws.ID)
	if err != nil || len(loaded.DirectoryReferences) != 0 {
		t.Fatal("unexpected source grant")
	}
	tree, err := buildWorkspaceFileTree(loaded, parent)
	if err != nil {
		t.Fatal(err)
	}
	assertFileInfo(t, tree, "Brand Assets/Logos/primary.svg", false)
}
func TestFolderCopyRefusesWholeTree(t *testing.T) {
	for _, kind := range []string{"hidden", "reserved", "symlink", "hardlink", "size", "depth"} {
		t.Run(kind, func(t *testing.T) {
			src := t.TempDir()
			f := filepath.Join(src, "regular")
			if err := os.WriteFile(f, []byte("ok"), 0600); err != nil {
				t.Fatal(err)
			}
			var err error
			switch kind {
			case "hidden":
				err = os.Mkdir(filepath.Join(src, ".cache"), 0700)
			case "reserved":
				err = os.WriteFile(filepath.Join(src, "workspace.json"), nil, 0600)
			case "symlink":
				err = os.Symlink(t.TempDir(), filepath.Join(src, "link"))
			case "hardlink":
				err = os.Link(f, filepath.Join(src, "alias"))
			case "size":
				err = os.Truncate(f, copyByteLimit+1)
			case "depth":
				p := src
				for range copyDepthLimit {
					p = filepath.Join(p, "d")
				}
				err = os.MkdirAll(p, 0750)
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := inspectCopy(t.Context(), src); err == nil {
				t.Fatal("should refuse")
			}
		})
	}
}

func TestFolderCopyDiscardsFailedStage(t *testing.T) {
	src := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "logo"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	m, _, err := inspectCopy(t.Context(), src)
	if err != nil {
		t.Fatal(err)
	}
	parent := t.TempDir()
	root, err := os.OpenRoot(parent)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	if err := stageCopy(t.Context(), root, src, m, func() error { return errCopyChanged }); !errors.Is(err, errCopyChanged) {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(parent)
	if err != nil || len(entries) != 0 {
		t.Fatalf("partial copy: %v %v", entries, err)
	}
}
