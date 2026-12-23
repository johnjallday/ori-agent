package workspace

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/extensions/downloads"
	"github.com/johnjallday/ori-agent/internal/chromefolder"
)

// extensionRoom is an Ori that carries the extension, with a recording Finder.
type extensionRoom struct {
	h        *HTTPHandler
	mux      *http.ServeMux
	data     string
	path     string
	revealed []string
	refuse   error
}

func newExtensionRoom(t *testing.T) *extensionRoom {
	t.Helper()
	f := newLinkedOpenFixture(t, "downloads")
	room := &extensionRoom{h: f.h, mux: http.NewServeMux(), data: t.TempDir()}
	room.path = filepath.Join(room.data, chromefolder.Name)
	folder, err := chromefolder.New(room.data, downloads.Files)
	if err != nil {
		t.Fatal(err)
	}
	f.h.SetChromeFolder(folder)
	f.h.revealFile = func(path string) error {
		room.revealed = append(room.revealed, path)
		return room.refuse
	}
	RegisterRoutes(room.mux, f.h)
	return room
}

type folderAnswer struct {
	Folder  string `json:"folder"`
	Shown   bool   `json:"shown"`
	Message string `json:"message"`
}

func (room *extensionRoom) ask(t *testing.T, method, path string, change func(*http.Request)) (int, folderAnswer) {
	t.Helper()
	req := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader("{}"))
	req.RemoteAddr = "127.0.0.1:1234"
	if method == http.MethodPost {
		req.Header.Set("Origin", "http://localhost")
		req.Header.Set("Content-Type", "application/json")
	}
	if change != nil {
		change(req)
	}
	out := httptest.NewRecorder()
	room.mux.ServeHTTP(out, req)
	var answer folderAnswer
	_ = json.Unmarshal(out.Body.Bytes(), &answer)
	return out.Code, answer
}

func (room *extensionRoom) press(t *testing.T) (int, folderAnswer) {
	t.Helper()
	return room.ask(t, http.MethodPost, "/api/downloads/browser/folder", nil)
}

func (room *extensionRoom) made(t *testing.T) bool {
	t.Helper()
	entries, err := os.ReadDir(room.data)
	if err != nil {
		t.Fatal(err)
	}
	return len(entries) > 0
}

func TestDownloadsExtensionFolderComesOnlyFromThePress(t *testing.T) {
	room := newExtensionRoom(t)
	room.h.updateChromeFolder()
	if code, answer := room.ask(t, http.MethodGet, "/api/downloads/browser", nil); code != http.StatusOK || answer.Folder != "" {
		t.Fatalf("status %d %+v", code, answer)
	}
	for name, change := range map[string]func(*http.Request){
		"another origin": func(r *http.Request) { r.Header.Set("Origin", "http://example.com") },
		"another port":   func(r *http.Request) { r.Header.Set("Origin", "http://localhost:9") },
		"no origin":      func(r *http.Request) { r.Header.Del("Origin") },
		"another site":   func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
		"another Mac":    func(r *http.Request) { r.RemoteAddr = "192.0.2.1:1234" },
		"a form":         func(r *http.Request) { r.Header.Set("Content-Type", "application/x-www-form-urlencoded") },
	} {
		if code, _ := room.ask(t, http.MethodPost, "/api/downloads/browser/folder", change); code != http.StatusForbidden && code != http.StatusBadRequest {
			t.Errorf("%s: %d", name, code)
		}
	}
	if code, _ := room.ask(t, http.MethodGet, "/api/downloads/browser/folder", nil); code == http.StatusOK {
		t.Error("a GET pressed it")
	}
	room.h.linkedDesktop = false
	if code, _ := room.press(t); code != http.StatusForbidden {
		t.Errorf("not a Mac: %d", code)
	}
	room.h.linkedDesktop = true
	if room.made(t) || len(room.revealed) != 0 {
		t.Fatal("something other than the press made the folder")
	}

	for range 2 {
		code, answer := room.press(t)
		if code != http.StatusOK || answer.Folder != room.path || !answer.Shown {
			t.Fatalf("press %d %+v", code, answer)
		}
	}
	if len(room.revealed) != 2 || room.revealed[0] != room.path || room.revealed[1] != room.path {
		t.Fatalf("Finder was asked to show %v", room.revealed)
	}
	if files, _ := os.ReadDir(room.path); len(files) != 5 {
		t.Fatalf("the folder holds %v", files)
	}
	if _, answer := room.ask(t, http.MethodGet, "/api/downloads/browser", nil); answer.Folder != room.path {
		t.Fatalf("a later visit is told %q", answer.Folder)
	}
}

func TestDownloadsExtensionFolderNeverClaimsFinder(t *testing.T) {
	room := newExtensionRoom(t)
	room.refuse = errors.New("no Finder")
	if code, answer := room.press(t); code != http.StatusOK || answer.Folder != room.path || answer.Shown {
		t.Fatalf("a failed launch: %d %+v", code, answer)
	}
	room.refuse = nil
	t.Setenv("ORI_NO_DESKTOP_OPEN", "1") // the opener skips, and reports no error
	if code, answer := room.press(t); code != http.StatusOK || answer.Folder != room.path || answer.Shown {
		t.Fatalf("a skipped launch: %d %+v", code, answer)
	}
}

func TestDownloadsExtensionFolderRefusals(t *testing.T) {
	room := newExtensionRoom(t)
	if err := os.WriteFile(room.path, []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, answer := room.press(t); code != http.StatusConflict || !strings.Contains(answer.Message, room.path) || answer.Folder != "" {
		t.Fatalf("a file in the way: %d %+v", code, answer)
	}
	if data, _ := os.ReadFile(room.path); string(data) != "mine" {
		t.Fatal("the file in the way was replaced")
	}
	if err := os.Remove(room.path); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() != 0 {
		if err := os.Chmod(room.data, 0o500); err != nil { // #nosec G302 -- a data directory Ori may not write to
			t.Fatal(err)
		}
		code, answer := room.press(t)
		if err := os.Chmod(room.data, 0o700); err != nil { // #nosec G302 -- restored for cleanup
			t.Fatal(err)
		}
		if code != http.StatusServiceUnavailable || answer.Folder != "" || answer.Message == "" {
			t.Fatalf("a write that failed: %d %+v", code, answer)
		}
	}
	room.h.SetChromeFolder(nil)
	if code, _ := room.press(t); code != http.StatusServiceUnavailable {
		t.Fatalf("no extension carried: %d", code)
	}
	if code, _ := room.ask(t, http.MethodGet, "/api/downloads/browser", nil); code != http.StatusOK {
		t.Fatalf("status without one: %d", code)
	}
	if len(room.revealed) != 0 {
		t.Fatal("Finder was asked to show nothing")
	}
}

// Ori starting is the one time the folder follows the copy it carries.
func TestDownloadsExtensionFolderFollowsAsOriStarts(t *testing.T) {
	f := newHelpFixture(t)
	data := t.TempDir()
	folder, err := chromefolder.New(data, downloads.Files)
	if err != nil {
		t.Fatal(err)
	}
	f.h.StopDownloadHelp() // the folder is wired before Ori starts, never under a start that reads it
	f.h.SetChromeFolder(folder)
	path, err := folder.Ensure()
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(path, "manifest.json")
	carried, _ := os.ReadFile(manifest)
	start := func(version string) string {
		t.Helper()
		changed := strings.Replace(string(carried), `"version": "1.0.0"`, `"version": "`+version+`"`, 1)
		if err := os.WriteFile(manifest, []byte(changed), 0o600); err != nil {
			t.Fatal(err)
		}
		f.restart(t)
		f.h.StopDownloadHelp() // joins the work of the start
		now, _ := os.ReadFile(manifest)
		return string(now)
	}
	if start("0.9.0") != string(carried) {
		t.Fatal("an older copy stayed")
	}
	if now := start("1.10.0"); !strings.Contains(now, `"version": "1.10.0"`) {
		t.Fatal("a newer copy was taken back")
	}
}
