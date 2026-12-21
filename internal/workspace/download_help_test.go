package workspace

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/resetstate"
)

// helpFixture is a linked Downloads with help running at test speed, on real
// files and the real folder events.
type helpFixture struct {
	*linkedOpenFixture
	chat  *recordedChat
	gate  *resetstate.WorkGate
	lists atomic.Int32
}

const testSettle = 150 * time.Millisecond

func newHelpFixture(t *testing.T) *helpFixture {
	t.Helper()
	requireMacMove(t)
	f, chat := downloadsFixture(t)
	f.h.SetOwnDownloads(func(path string) bool { return path == f.root })
	f.h.eventBus = DefaultEventBus()
	fix := &helpFixture{linkedOpenFixture: f, chat: chat, gate: &resetstate.WorkGate{}}
	f.h.SetAdmissionGate(fix.gate)
	fix.restart(t)
	return fix
}

// restart is Ori starting again on the same data.
func (f *helpFixture) restart(t *testing.T) {
	t.Helper()
	f.h.StopDownloadHelp()
	f.h.linkedMoves = NewLinkedMoveStore(filepath.Dir(f.h.linkedMoves.path))
	s := newDownloadHelpService(f.h)
	s.chosen = f.h.downloadHelp.chosen
	s.settle, s.gather, s.delay, s.every = testSettle, testSettle, 10*time.Millisecond, time.Hour
	s.list = func(path string) (downloadsListing, error) {
		f.lists.Add(1)
		return listDownloads(path)
	}
	f.h.downloadHelp = s
	f.h.StartDownloadHelp()
	t.Cleanup(f.h.StopDownloadHelp)
	f.status(t) // the first read has begun by the time a page is answered
}

func (f *helpFixture) call(t *testing.T, handler http.HandlerFunc, body any) (*httptest.ResponseRecorder, downloadHelpStatus) {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, handler, "", body)
	var status downloadHelpStatus
	_ = json.Unmarshal(out.Body.Bytes(), &status)
	return out, status
}

func (f *helpFixture) status(t *testing.T) downloadHelpStatus {
	t.Helper()
	out, status := f.call(t, f.h.GetDownloadHelp, nil)
	if out.Code != http.StatusOK || out.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d %s", out.Code, out.Body.String())
	}
	return status
}

func (f *helpFixture) choose(t *testing.T, mode string) downloadHelpStatus {
	t.Helper()
	out, status := f.call(t, f.h.ChooseDownloadHelp, map[string]string{"mode": mode})
	if out.Code != http.StatusOK || status.Mode != mode {
		t.Fatalf("choose %s: %d %s", mode, out.Code, out.Body.String())
	}
	return status
}

func (f *helpFixture) add(t *testing.T, name string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(f.root, name), []byte("download"), 0o600); err != nil {
		t.Fatal(err)
	}
}

// notice waits for a notice about exactly count files.
func (f *helpFixture) notice(t *testing.T, count int) *downloadNotice {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		status := f.status(t)
		if got := status.Notice; (got == nil && count == 0) || (got != nil && got.Count == count) {
			return got
		}
		if time.Now().After(deadline) {
			t.Fatalf("no notice about %d files: %+v", count, status.Notice)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// quiet is long enough for anything arriving to have been announced.
func (f *helpFixture) quiet(t *testing.T, when string) {
	t.Helper()
	time.Sleep(4 * testSettle)
	if got := f.status(t).Notice; got != nil {
		t.Fatalf("%s: a notice about %d files", when, got.Count)
	}
}

// leave dismisses the notice as it was shown, or leaves only the files named by
// their keys.
func (f *helpFixture) leave(t *testing.T, notice *downloadNotice, files ...string) downloadHelpStatus {
	t.Helper()
	body := map[string]any{"notice": notice.ID, "through": notice.Through}
	if len(files) > 0 {
		body = map[string]any{"notice": notice.ID, "files": files}
	}
	out, status := f.call(t, f.h.LeaveDownloads, body)
	if out.Code != http.StatusOK {
		t.Fatalf("leave: %d %s", out.Code, out.Body.String())
	}
	return status
}

func (f *helpFixture) asks(t *testing.T) (map[string]bool, map[string]string) {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.ListAskingDownloads, "", nil)
	var page struct {
		Entries []struct {
			Path    string `json:"path"`
			Asks    bool   `json:"asks"`
			Arrival string `json:"arrival"`
		} `json:"entries"`
	}
	decodeAnswer(t, out, &page)
	asks, arrivals := map[string]bool{}, map[string]string{}
	for _, e := range page.Entries {
		if e.Asks {
			asks[e.Path] = true
		}
		if e.Arrival != "" {
			arrivals[e.Path] = e.Arrival
		}
	}
	return asks, arrivals
}

func TestDownloadHelpAnnouncesFinishedFilesOnce(t *testing.T) {
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(previous) })
	f := newHelpFixture(t)
	status := f.status(t)
	if !status.Available || status.Mode != HelpOnArrival || len(status.Links) != 1 || status.Links[0].WorkspaceID != f.id {
		t.Fatalf("starting mode: %+v", status)
	}
	f.quiet(t, "the backlog")
	f.add(t, "Partial.zip.crdownload")
	f.add(t, "Invoice 1042.pdf")
	if one := f.notice(t, 1); one.Name != "Invoice 1042.pdf" {
		t.Fatalf("one file is named: %+v", one)
	}
	f.add(t, "Notes 7.pdf")
	two := f.notice(t, 2)
	if two.Name != "" {
		t.Fatalf("several files are counted: %+v", two)
	}
	before, arrivals := f.asks(t)
	if len(arrivals) != 2 || !before["Invoice 1042.pdf"] || !before["Song.rpp"] {
		t.Fatalf("the Inbox marks the notice's files: %v %v", before, arrivals)
	}
	// Moved away, it leaves the notice before the page next looks.
	if err := os.Rename(filepath.Join(f.root, "Notes 7.pdf"), filepath.Join(f.root, "Albums", "Notes 7.pdf")); err != nil {
		t.Fatal(err)
	}
	if one := f.status(t).Notice; one == nil || one.Count != 1 || one.Name != "Invoice 1042.pdf" {
		t.Fatalf("after a move: %+v", one)
	}
	// Two pages press at once; a file that joined meanwhile keeps its notice.
	shown := f.status(t).Notice
	f.add(t, "Third.pdf")
	f.notice(t, 2)
	if after := f.leave(t, shown); after.Notice == nil || after.Notice.Name != "Third.pdf" {
		t.Fatalf("dismissed a file nobody was shown: %+v", after.Notice)
	}
	f.leave(t, f.status(t).Notice)
	f.quiet(t, "dismissed")
	after, arrivals := f.asks(t)
	if !after["Invoice 1042.pdf"] || !after["Third.pdf"] || len(arrivals) != 0 {
		t.Fatalf("leaving a file decided it: %v", after)
	}
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadBatch, "", map[string]string{"action": "learned"})
	if strings.Contains(out.Body.String(), "Invoice") {
		t.Fatal("leaving a file taught Suggest folders something")
	}
	f.restart(t)
	f.quiet(t, "after a restart")
	f.add(t, "Fourth.pdf")
	f.notice(t, 1)
	saved, err := os.ReadFile(f.h.linkedMoves.path)
	if err != nil || !strings.Contains(string(saved), `"left"`) || strings.Contains(string(saved), "Invoice") || strings.Contains(string(saved), "Third.pdf") {
		t.Fatalf("the private record holds names, or nothing: %s %v", saved, err)
	}
	if len(f.chat.all()) != 0 {
		t.Fatal("an arrival reached the lead")
	}
	for _, private := range []string{f.root, "Invoice", "Third", "Fourth", "Partial"} {
		if strings.Contains(logs.String(), private) {
			t.Fatalf("the log names %q", private)
		}
	}
}

// The card leaves its own file and no other, by the key its listing carried.
func TestLeavingOneFileKeepsTheNoticeForTheRest(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Plan.pdf")
	f.add(t, "Readme.pdf")
	notice := f.notice(t, 2)
	_, arrivals := f.asks(t)
	for what, key := range map[string]string{
		"a key nobody gave out": "nonsense",
		"a file's name":         "Plan.pdf",
	} {
		if after := f.leave(t, notice, key); after.Notice == nil || after.Notice.Count != 2 {
			t.Fatalf("%s left a file: %+v", what, after.Notice)
		}
	}
	withdrawn := &downloadNotice{ID: "an earlier notice", Through: notice.Through}
	if after := f.leave(t, withdrawn, arrivals["Plan.pdf"]); after.Notice == nil || after.Notice.Count != 2 {
		t.Fatalf("an earlier notice left a file of this one: %+v", after.Notice)
	}
	after := f.leave(t, notice, arrivals["Plan.pdf"])
	if after.Notice == nil || after.Notice.ID != notice.ID || after.Notice.Name != "Readme.pdf" {
		t.Fatalf("after leaving one of two: %+v", after.Notice)
	}
	if asks, arrivals := f.asks(t); !asks["Plan.pdf"] || arrivals["Plan.pdf"] != "" || arrivals["Readme.pdf"] == "" {
		t.Fatalf("the Inbox after leaving one: %v %v", asks, arrivals)
	}
	// "Leave all" leaves every file its listing showed, and only those: not one
	// that joined since, and not fewer than the page last counted.
	f.add(t, "Joined.pdf")
	f.notice(t, 2)
	_, arrivals = f.asks(t)
	f.add(t, "Unseen.pdf")
	f.notice(t, 3)
	rest := f.leave(t, notice, arrivals["Readme.pdf"], arrivals["Joined.pdf"])
	if rest.Notice == nil || rest.Notice.Name != "Unseen.pdf" {
		t.Fatalf("after leaving all that was shown: %+v", rest.Notice)
	}
}

// A renamed file is the same download, whoever looks first.
func TestARenamedFileStaysInTheNotice(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Scan.pdf")
	f.notice(t, 1)
	if err := os.Rename(filepath.Join(f.root, "Scan.pdf"), filepath.Join(f.root, "Lease.pdf")); err != nil {
		t.Fatal(err)
	}
	// The page asks before the folder's own event has been read.
	if one := f.status(t).Notice; one == nil || one.Name != "Lease.pdf" {
		t.Fatalf("right after the rename: %+v", one)
	}
	time.Sleep(4 * testSettle)
	if one := f.status(t).Notice; one == nil || one.Count != 1 || one.Name != "Lease.pdf" {
		t.Fatalf("later: %+v", one)
	}
}

// Leaving a file must hold for that file, not for its place.
func TestALeftDownloadStaysLeftWhenItComesBack(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Away.pdf")
	f.leave(t, f.notice(t, 1))
	away := filepath.Join(filepath.Dir(f.root), "Away.pdf")
	if err := os.Rename(filepath.Join(f.root, "Away.pdf"), away); err != nil {
		t.Fatal(err)
	}
	f.restart(t)
	if err := os.Rename(away, filepath.Join(f.root, "Away.pdf")); err != nil {
		t.Fatal(err)
	}
	f.quiet(t, "the same file after a restart")
}

func TestUndoAndDecisionsAreNotArrivals(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Filed.pdf")
	f.add(t, "Kept.pdf")
	f.notice(t, 2)
	rows, root := f.listAt(t)
	_ = root
	batch := func(id string, item map[string]any) inboxReceipt {
		t.Helper()
		body := map[string]any{"action": "preview", "id": id, "items": []any{item}}
		out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadBatch, "", body)
		var review struct {
			Confirmation string `json:"confirmation"`
		}
		decodeAnswer(t, out, &review)
		body["action"], body["confirmation"] = "confirm", review.Confirmation
		out, _ = proposalCall(t, f.linkedOpenFixture, f.h.DownloadBatch, "", body)
		var receipt inboxReceipt
		decodeAnswer(t, out, &receipt)
		return receipt
	}
	batch("7b1f3f0e-6a67-4a6c-9d3e-0d1f4f0c1a01", map[string]any{"path": "Kept.pdf", "selection": rows["Kept.pdf"].MoveSelection, "decision": "keep"})
	if one := f.status(t).Notice; one == nil || one.Count != 1 || one.Name != "Filed.pdf" {
		t.Fatalf("a kept file stayed in the notice: %+v", one)
	}
	moved := batch("7b1f3f0e-6a67-4a6c-9d3e-0d1f4f0c1a02", map[string]any{"path": "Filed.pdf", "selection": rows["Filed.pdf"].MoveSelection, "decision": "move",
		"into": "project", "folder": "Albums", "destination": rows["Albums"].DestinationSelection})
	if moved.Outcomes[0].Result != "moved" {
		t.Fatalf("move: %+v", moved)
	}
	f.notice(t, 0)
	// Restarted between the move and its Undo, the watch never saw the file.
	f.restart(t)
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadBatch, "", map[string]any{"action": "undo", "id": moved.ID})
	if out.Code != http.StatusOK || !strings.Contains(out.Body.String(), `"undo":"back"`) {
		t.Fatalf("undo: %d %s", out.Code, out.Body.String())
	}
	f.quiet(t, "a file Ori put back")
}

// The Mailroom's listing stops at 500 entries in no useful order.
func TestDownloadHelpFindsAFileBeyondTheInboxPage(t *testing.T) {
	f := newHelpFixture(t)
	f.h.StopDownloadHelp()
	for i := range DirectoryListMaxEntries + 200 {
		f.add(t, fmt.Sprintf("Old %04d.txt", i))
	}
	f.restart(t)
	var late []string
	for i := range 12 {
		late = append(late, fmt.Sprintf("Late %02d.pdf", i))
		f.add(t, late[i])
	}
	notice := f.notice(t, len(late))
	asks, arrivals := f.asks(t)
	count := len(asks)
	for _, name := range late {
		if !asks[name] || arrivals[name] == "" {
			t.Fatalf("the Inbox cannot show %s", name)
		}
	}
	f.leave(t, notice)
	if asks, _ := f.asks(t); len(asks) != count {
		t.Fatalf("leaving them changed the Inbox from %d to %d", count, len(asks))
	}
}

func TestDownloadHelpIsLocalAndObeysReset(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Waiting.pdf")
	notice := f.notice(t, 1)
	for name, handler := range map[string]http.HandlerFunc{"status": f.h.GetDownloadHelp, "mode": f.h.ChooseDownloadHelp, "leave": f.h.LeaveDownloads, "return": f.h.ReturnToDownloads} {
		for _, change := range []func(*http.Request){
			func(r *http.Request) { r.RemoteAddr = "192.0.2.1:1234" },
			func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
			func(r *http.Request) { r.Header.Set("Origin", "https://example.com") },
		} {
			method, body := "POST", `{"mode":"manual"}`
			if name == "status" {
				method, body = "GET", ""
			}
			req := httptest.NewRequest(method, "http://localhost/api/downloads/help", strings.NewReader(body))
			req.RemoteAddr = "127.0.0.1:1234"
			req.Header.Set("Content-Type", "application/json")
			change(req)
			out := httptest.NewRecorder()
			handler(out, req)
			if out.Code != http.StatusForbidden {
				t.Fatalf("%s answered %d", name, out.Code)
			}
		}
	}
	if out, _ := f.call(t, f.h.ChooseDownloadHelp, map[string]string{"mode": "always"}); out.Code != http.StatusBadRequest {
		t.Fatalf("an unknown mode: %d", out.Code)
	}
	f.leave(t, notice)
	if err := f.h.linkedMoves.ResetDownloadHelp(); err != nil {
		t.Fatal(err)
	}
	saved, _ := os.ReadFile(f.h.linkedMoves.path)
	if strings.Contains(string(saved), "download_help") {
		t.Fatalf("reset kept the choice or the files left: %s", saved)
	}
	// A reset under way: an arrival is neither listed nor announced.
	deadline := time.Now().Add(5 * time.Second)
	for f.gate.TryFence(t.Context()) != nil { // its own work is admitted like any other
		if time.Now().After(deadline) {
			t.Fatal("help with downloads never lets a reset begin")
		}
		time.Sleep(time.Millisecond)
	}
	lists := f.lists.Load()
	f.add(t, "During reset.pdf")
	f.quiet(t, "a fenced gate")
	if f.lists.Load() != lists {
		t.Fatal("listed Downloads while a reset was under way")
	}
}
