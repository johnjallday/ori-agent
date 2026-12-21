package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// "When the browser finishes": help that only a paired Chrome's report can
// bring up. Nothing in it watches or lists Downloads.

// keep decides a file in the Inbox, through its review, as the person does.
func (f *helpFixture) keep(t *testing.T, id, name string) {
	t.Helper()
	rows, _ := f.listAt(t)
	item := map[string]any{"path": name, "selection": rows[name].MoveSelection, "decision": "keep"}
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
	if len(receipt.Outcomes) != 1 || receipt.Outcomes[0].Result != "kept" {
		t.Fatalf("keep %s: %+v", name, receipt)
	}
}

// still says the open notice keeps exactly count files for a while.
func (f *helpFixture) still(t *testing.T, count int, when string) {
	t.Helper()
	time.Sleep(4 * testSettle)
	if got := f.status(t).Notice; got == nil || got.Count != count {
		t.Fatalf("%s: the notice changed to %+v", when, got)
	}
}

func (f *helpFixture) syncManager(t *testing.T) *DirectorySyncManager {
	t.Helper()
	manager, err := NewDirectorySyncManager(f.store, f.h.eventBus, DefaultDirectorySyncConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(manager.Stop)
	f.h.SetDirectorySync(manager)
	manager.Start()
	return manager
}

func (f *helpFixture) unwatched(t *testing.T, manager *DirectorySyncManager, when string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for manager.watcher.IsWatching(f.id + "::project") {
		if time.Now().After(deadline) {
			t.Fatalf("%s: the workspace page still watches Downloads", when)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if result, err := manager.WatchWorkspace(f.id); err != nil || result.Watched != 0 {
		t.Fatalf("%s: opening the workspace page watched Downloads: %+v %v", when, result, err)
	}
}

func TestBrowserHelpIsOfferedOnlyWithChromeConnected(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	if status := f.status(t); status.Browser != browserDisconnected || status.Mode != HelpOnArrival {
		t.Fatalf("before pairing: %+v", status)
	}
	if out, _ := f.call(t, f.h.ChooseDownloadHelp, map[string]string{"mode": HelpOnBrowser}); out.Code != http.StatusConflict {
		t.Fatalf("chose the browser without Chrome: %d %s", out.Code, out.Body.String())
	}
	if status := f.status(t); status.Mode != HelpOnArrival {
		t.Fatalf("a refused choice was saved: %+v", status)
	}
	key := f.pairChrome(t, url)
	if status := f.status(t); status.Browser != browserReady || status.Mode != HelpOnArrival {
		t.Fatalf("pairing chose for the person: %+v", status)
	}
	f.choose(t, HelpOnBrowser)

	// One choice for every workspace that links Downloads: it outlives the
	// workspace that made it, and a restart.
	if err := f.store.Save(newTestWorkspace("second", "Second desk")); err != nil {
		t.Fatal(err)
	}
	f.update(t, "second", func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "also", Name: "Downloads", Path: f.root})
	})
	f.recheck()
	f.unlinkFirst(t)
	f.restart(t)
	status := f.status(t)
	if status.Mode != HelpOnBrowser || status.Browser != browserReady || len(status.Links) != 1 || status.Links[0].WorkspaceID != "second" {
		t.Fatalf("the choice did not hold: %+v", status)
	}
	f.add(t, "After restart.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "After restart.pdf")); answer != "want" {
		t.Fatalf("after a restart Ori answered %q", answer)
	}
	if notice := f.notice(t, 1); notice.Name != "After restart.pdf" {
		t.Fatalf("after a restart: %+v", notice)
	}
}

func TestBrowserHelpOffersOnlyWhatChromeFinished(t *testing.T) {
	f := newHelpFixture(t)
	manager := f.syncManager(t)
	if result, err := manager.WatchWorkspace(f.id); err != nil || result.Watched != 1 {
		t.Fatalf("an open workspace page watches its folders: %+v %v", result, err)
	}
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.unwatched(t, manager, "browser help")
	lists := f.lists.Load()
	report := func(name string) {
		t.Helper()
		if answer := reportTo(t, url, key, filepath.Join(f.root, name)); answer != "want" {
			t.Fatalf("%s: Ori answered %q", name, answer)
		}
	}

	// A file copied in by hand, a return and the regular check bring up nothing.
	f.add(t, "Copied by hand.pdf")
	f.comeBack(t)
	f.recheck()
	f.quiet(t, "a file nobody reported")

	// Two downloads that finish together share one notice, with just those two.
	f.add(t, "Invoice 1042.pdf")
	f.add(t, "Receipt 7.pdf")
	report("Invoice 1042.pdf")
	report("Receipt 7.pdf")
	notice := f.notice(t, 2)
	if _, arrivals := f.asks(t); len(arrivals) != 2 || arrivals["Invoice 1042.pdf"] == "" || arrivals["Receipt 7.pdf"] == "" {
		t.Fatalf("the Inbox marks other files: %v", arrivals)
	}

	// A repeat, a file outside Downloads, one removed or replaced before its
	// turn and one already decided add nothing.
	report("Invoice 1042.pdf")
	outside := filepath.Join(t.TempDir(), "Outside.pdf")
	if err := os.WriteFile(outside, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if answer := reportTo(t, url, key, outside); answer != "want" {
		t.Fatalf("outside: %q", answer)
	}
	f.add(t, "Gone.pdf")
	report("Gone.pdf")
	if err := os.Remove(filepath.Join(f.root, "Gone.pdf")); err != nil {
		t.Fatal(err)
	}
	f.add(t, "Swapped.pdf")
	report("Swapped.pdf")
	other := filepath.Join(f.root, "Swapped.tmp")
	if err := os.WriteFile(other, []byte("another file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(other, filepath.Join(f.root, "Swapped.pdf")); err != nil {
		t.Fatal(err)
	}
	f.add(t, "Decided.pdf")
	f.keep(t, "4c1e2c5a-8f3b-4d0e-9a51-7a3c2e1f0b01", "Decided.pdf")
	report("Decided.pdf")
	f.still(t, 2, "repeats and refusals")

	// Dismissed files stay dismissed, reported again or not.
	f.leave(t, notice)
	report("Receipt 7.pdf")
	f.quiet(t, "a dismissed file reported again")

	// A file offered once is not offered again under a later trigger.
	f.add(t, "Offered.pdf")
	report("Offered.pdf")
	f.notice(t, 1)
	f.choose(t, HelpOnRequest)
	f.choose(t, HelpOnBrowser)
	report("Offered.pdf")
	f.quiet(t, "a file offered under an earlier trigger")

	if f.lists.Load() != lists {
		t.Fatal("browser help listed Downloads by itself")
	}
	if len(f.chat.all()) != 0 {
		t.Fatal("a report reached the lead")
	}
}

// The hotspots: a change between Ori's yes and the location, and a change
// while a file waits for its notice.
func TestBrowserHelpEndsWithItsTrigger(t *testing.T) {
	f := newHelpFixture(t)
	manager := f.syncManager(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	s := f.h.downloadHelp
	for _, name := range []string{"Asked.pdf", "Late.pdf", "Waiting.pdf", "Shown.pdf", "Manual.pdf"} {
		f.add(t, name)
	}
	at := func(name string) string { return filepath.Join(f.root, name) }
	if reportTo(t, url, key, at("Asked.pdf")); f.lastReported(t) != "Asked.pdf" {
		t.Fatal("a live report was refused")
	}
	f.notice(t, 1)

	// Ori said yes, then the person chose another way: the socket closes, and
	// that yes is spent even once the browser is chosen again.
	talk, answer := openChrome(t, url, chromeReportProtocol, key)
	if answer != "want" {
		t.Fatal("no yes")
	}
	g := s.grantChrome(chromeReportProtocol)
	heard, wanted := s.wantsChromeReport(g)
	if !wanted {
		t.Fatal("no yes for the same pairing")
	}
	if status := f.choose(t, HelpOnRequest); status.Notice != nil {
		t.Fatal("the notice outlived its trigger")
	}
	if !talk.shut() {
		t.Fatal("a change of mode left the exchange open")
	}
	f.choose(t, HelpOnBrowser)
	if s.acceptChromeReport(g, heard, at("Late.pdf")) || f.lastReported(t) != "Asked.pdf" {
		t.Fatal("a yes from an ended trigger was accepted")
	}
	f.quiet(t, "a stale exchange")

	// A file waiting for its notice is dropped with its trigger, and its timer
	// raises nothing for the next one.
	gather := 4 * testSettle
	s.mu.Lock()
	s.gather = gather
	s.mu.Unlock()
	if reportTo(t, url, key, at("Waiting.pdf")); f.lastReported(t) != "Waiting.pdf" {
		t.Fatal("not accepted")
	}
	f.choose(t, HelpOnReturn)
	f.choose(t, HelpOnBrowser)
	time.Sleep(gather + 2*testSettle)
	if got := f.status(t).Notice; got != nil {
		t.Fatalf("an offer from an ended trigger: %+v", got)
	}
	s.mu.Lock()
	s.gather = testSettle
	s.mu.Unlock()

	// Disconnecting pauses help at once and says why; nothing watches instead.
	lists := f.lists.Load()
	reportTo(t, url, key, at("Shown.pdf"))
	f.notice(t, 1)
	f.browser(t, f.h.DisconnectDownloadsBrowser)
	if status := f.status(t); status.Notice != nil || status.Mode != HelpOnBrowser || status.Browser != browserDisconnected {
		t.Fatalf("after Disconnect: %+v", status)
	}
	f.unwatched(t, manager, "paused browser help")
	f.add(t, "While paused.pdf")
	f.comeBack(t)
	f.recheck()
	f.quiet(t, "while paused")
	if f.lists.Load() != lists || len(f.chat.all()) != 0 {
		t.Fatal("paused browser help listed Downloads or asked a model")
	}

	// Paired again, it resumes; back on "Only when I ask" a finished download
	// is turned away before Chrome names it, and the last report stays.
	key = f.pairChrome(t, url)
	if status := f.status(t); status.Browser != browserReady || status.Mode != HelpOnBrowser {
		t.Fatalf("pairing again: %+v", status)
	}
	f.choose(t, HelpOnRequest)
	if answer := reportTo(t, url, key, at("Manual.pdf")); answer != "skip" {
		t.Fatalf("manual mode answered %q", answer)
	}
	if status := f.browser(t, nil); status.Wants || status.Last != nil {
		t.Fatalf("manual mode: %+v", status)
	}
	f.quiet(t, "manual mode")

	// Chrome's own Disconnect pauses it the same way.
	f.choose(t, HelpOnBrowser)
	reportTo(t, url, key, at("Manual.pdf"))
	f.notice(t, 1)
	talk, nonce := dialChrome(t, url, chromeRevokeProtocol, key)
	talk.prove(chromeRevokeProtocol, nonce)
	talk.closed()
	if status := f.status(t); status.Notice != nil || status.Browser != browserDisconnected {
		t.Fatalf("after Chrome disconnected: %+v", status)
	}
}

// Losing Downloads pauses browser help; getting it back resumes it.
func TestBrowserHelpPausesWhileDownloadsCannotBeReached(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Ready.pdf")
	reportTo(t, url, key, filepath.Join(f.root, "Ready.pdf"))
	f.notice(t, 1)
	if err := os.Chmod(f.root, 0); err != nil { // #nosec G302 -- test folder
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(f.root, 0o700) }) // #nosec G302 -- test folder
	if status := f.status(t); status.Notice != nil || status.Mode != HelpOnBrowser || status.Browser != browserUnreachable {
		t.Fatalf("without access: %+v", status)
	}
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Ready.pdf")); answer != "skip" {
		t.Fatalf("without access Ori answered %q", answer)
	}
	if err := os.Chmod(f.root, 0o700); err != nil { // #nosec G302 -- test folder
		t.Fatal(err)
	}
	if status := f.status(t); status.Browser != browserReady {
		t.Fatalf("access back: %+v", status)
	}
	f.add(t, "After.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "After.pdf")); answer != "want" {
		t.Fatalf("access back, Ori answered %q", answer)
	}
	if notice := f.notice(t, 1); notice.Name != "After.pdf" {
		t.Fatalf("access back: %+v", notice)
	}
}
