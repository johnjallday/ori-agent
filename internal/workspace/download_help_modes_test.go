package workspace

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// comeBack is one return to Ori, reported by a page.
func (f *helpFixture) comeBack(t *testing.T) {
	t.Helper()
	if out, _ := f.call(t, f.h.ReturnToDownloads, map[string]string{}); out.Code != http.StatusOK {
		t.Fatalf("return: %d %s", out.Code, out.Body.String())
	}
}

// later lets the next return count as another one.
func (f *helpFixture) later() {
	s := f.h.downloadHelp
	s.mu.Lock()
	defer s.mu.Unlock()
	s.checked = time.Time{}
}

// recheck is the regular look at the links and the folder's access.
func (f *helpFixture) recheck() {
	s := f.h.downloadHelp
	s.background(nil, func() { s.refreshLinks(false) })
}

// updateLink changes the workspace behind the running watch's back, as another
// part of Ori does.
func (f *helpFixture) update(t *testing.T, id string, change func(*Workspace) error) {
	t.Helper()
	if err := f.store.Update(id, change); err != nil {
		t.Fatal(err)
	}
}

func TestReturnModeChecksOncePerReturn(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Before the choice.pdf")
	f.choose(t, HelpOnReturn)
	if f.status(t).Notice != nil {
		t.Fatal("the files there when the mode was chosen are the backlog")
	}
	lists := f.lists.Load()
	f.add(t, "While away.pdf")
	growing := filepath.Join(f.root, "Growing.zip")
	f.add(t, "Growing.zip")
	f.quiet(t, "before the person comes back")
	if f.lists.Load() != lists {
		t.Fatal("listed Downloads in the background")
	}
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			case <-time.After(testSettle / 10):
				file, err := os.OpenFile(growing, os.O_APPEND|os.O_WRONLY, 0)
				if err == nil {
					_, _ = file.WriteString("more")
					_ = file.Close()
				}
			}
		}
	}()
	time.Sleep(testSettle / 2)
	f.comeBack(t)
	f.comeBack(t) // a second tab reports the same return
	if one := f.notice(t, 1); one.Name != "While away.pdf" {
		t.Fatalf("after one return: %+v", one)
	}
	time.Sleep(3 * testSettle)
	close(stop)
	<-done
	time.Sleep(3 * testSettle)
	if one := f.status(t).Notice; one == nil || one.Count != 1 {
		t.Fatalf("a file still arriving waits for the next return: %+v", one)
	}
	if got := f.lists.Load() - lists; got != 1 {
		t.Fatalf("one return listed Downloads %d times", got)
	}
	f.later()
	f.comeBack(t)
	f.notice(t, 2)
	if got := f.lists.Load() - lists; got != 2 {
		t.Fatalf("two returns listed Downloads %d times", got)
	}
	// A file that is not under its name is looked for once, and nothing else
	// found on the way is taken in.
	f.add(t, "Not checked yet.pdf")
	if err := os.Rename(filepath.Join(f.root, "While away.pdf"), filepath.Join(f.root, "Renamed.pdf")); err != nil {
		t.Fatal(err)
	}
	f.notice(t, 2)
	if asks, arrivals := f.asks(t); !asks["Renamed.pdf"] || arrivals["Renamed.pdf"] == "" {
		t.Fatalf("a renamed file left the notice: %v", arrivals)
	}
	if err := os.Remove(filepath.Join(f.root, "Renamed.pdf")); err != nil {
		t.Fatal(err)
	}
	if one := f.notice(t, 1); one.Name != "Growing.zip" {
		t.Fatalf("after one file is gone: %+v", one)
	}
	time.Sleep(3 * testSettle)
	f.notice(t, 1)
	if got := f.lists.Load() - lists; got != 4 {
		t.Fatalf("two returns, a rename and a removal listed Downloads %d times", got)
	}
}

func TestAfterARestartTheFirstReturnFindsTheBacklog(t *testing.T) {
	f := newHelpFixture(t)
	f.choose(t, HelpOnReturn)
	f.add(t, "While Ori was closed.pdf")
	f.lists.Store(0)
	f.restart(t)
	if f.status(t).Mode != HelpOnReturn || f.lists.Load() != 0 {
		t.Fatal("a restart listed Downloads, or forgot the choice")
	}
	f.comeBack(t)
	f.quiet(t, "the backlog of a restart")
	f.add(t, "Since.pdf")
	f.later()
	f.comeBack(t)
	if one := f.notice(t, 1); one.Name != "Since.pdf" {
		t.Fatalf("%+v", one)
	}
}

func TestManualModeListsNothingUntilAsked(t *testing.T) {
	f := newHelpFixture(t)
	manager, err := NewDirectorySyncManager(f.store, f.h.eventBus, DefaultDirectorySyncConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(manager.Stop)
	f.h.SetDirectorySync(manager)
	manager.Start()
	if result, err := manager.WatchWorkspace(f.id); err != nil || result.Watched != 1 {
		t.Fatalf("an open workspace page watches its folders: %+v %v", result, err)
	}
	f.add(t, "Open notice.pdf")
	f.notice(t, 1)
	if status := f.choose(t, HelpOnRequest); status.Notice != nil {
		t.Fatal("the old trigger's notice outlived the choice")
	}
	deadline := time.Now().Add(5 * time.Second)
	for manager.watcher.IsWatching(f.id + "::project") {
		if time.Now().After(deadline) {
			t.Fatal("the workspace page still watches Downloads")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if result, err := manager.WatchWorkspace(f.id); err != nil || result.Watched != 0 {
		t.Fatalf("opening the workspace page watched Downloads: %+v %v", result, err)
	}
	lists := f.lists.Load()
	f.add(t, "Unasked.pdf")
	f.comeBack(t)
	f.recheck()
	f.quiet(t, "only when I ask")
	if f.lists.Load() != lists {
		t.Fatal("manual mode listed Downloads")
	}
	if asks, _ := f.asks(t); !asks["Unasked.pdf"] {
		t.Fatal("opening Downloads does not show the file")
	}
	f.choose(t, HelpOnArrival)
	f.watched(t, manager, "after choosing arrivals again")
	f.quiet(t, "what arrived in manual mode")
	f.add(t, "Asked.pdf")
	f.notice(t, 1)
	// A page that opens while Ori still starts waits for the choice too.
	f.h.StopDownloadHelp()
	if result, err := manager.WatchWorkspace(f.id); err != nil || result.Watched != 0 {
		t.Fatalf("watched Downloads before the choice was read: %+v %v", result, err)
	}
	if status := f.status(t); status.Available || !status.Starting {
		t.Fatalf("before the choice was read: %+v", status)
	}
	f.restart(t)
	f.watched(t, manager, "once the choice was read")
}

func (f *helpFixture) watched(t *testing.T, manager *DirectorySyncManager, when string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !manager.watcher.IsWatching(f.id + "::project") {
		if time.Now().After(deadline) {
			t.Fatalf("%s: the workspace page does not watch its folder", when)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// The choice outlives the folder: a page must not take "unavailable" for leave
// to list, and must not list while the choice cannot be read.
func TestTheChoiceHoldsWhileDownloadsCannotBeReached(t *testing.T) {
	f := newHelpFixture(t)
	f.choose(t, HelpOnRequest)
	s := f.h.downloadHelp
	own := func(own bool) {
		s.mu.Lock()
		defer s.mu.Unlock()
		f.h.SetOwnDownloads(func(path string) bool { return own && path == f.root })
	}
	own(false) // as on a Mac where the folder is away for a moment
	if status := f.status(t); status.Available || status.Mode != HelpOnRequest {
		t.Fatalf("while the folder is away: %+v", status)
	}
	own(true)
	f.recheck()
	if status := f.status(t); !status.Available || status.Mode != HelpOnRequest {
		t.Fatalf("once it is back: %+v", status)
	}
	// Chosen or not, a record that cannot be read allows nothing. One that went
	// to the Trash with its workspace leaves no choice behind.
	f.choose(t, HelpOnArrival)
	s.mu.Lock()
	f.h.folderWorkspaceResolver = unreadableRecords{}
	s.mu.Unlock()
	f.recheck()
	if status := f.status(t); status.Available || status.Mode != HelpOnRequest {
		t.Fatalf("with an unreadable record: %+v", status)
	}
	f.update(t, f.id, func(ws *Workspace) error { ws.Status = StatusTrashed; return nil })
	f.recheck()
	if status := f.status(t); status.Available || status.Mode != "" {
		t.Fatalf("with the workspace in the Trash: %+v", status)
	}
}

type unreadableRecords struct{}

func (unreadableRecords) GetFolderWorkspace(string) (*Workspace, error) {
	return nil, ErrSourceUnreadable
}

// Some ways of linking a folder announce nothing.
func TestAFolderLinkedWithoutAnEventIsFound(t *testing.T) {
	f := newHelpFixture(t)
	f.update(t, f.id, func(ws *Workspace) error { return ws.DeleteDirectoryReference("project") })
	if err := f.store.Save(newTestWorkspace("second", "Second desk")); err != nil {
		t.Fatal(err)
	}
	f.recheck()
	if f.status(t).Available {
		t.Fatal("nothing is linked")
	}
	f.update(t, "second", func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "quiet", Name: "Downloads", Path: f.root})
	})
	f.recheck() // the regular check, with no event
	if status := f.status(t); !status.Available || status.Links[0].DirectoryID != "quiet" {
		t.Fatalf("the regular check missed a new link: %+v", status)
	}
	f.add(t, "New here.pdf")
	f.notice(t, 1)
}

func TestQuickSetupDownloadsStartsOnRequest(t *testing.T) {
	f := newHelpFixture(t)
	f.h.StopDownloadHelp()
	f.update(t, f.id, func(ws *Workspace) error {
		ws.SharedData[AnchorDirectoryReferenceIDKey] = "project"
		ws.SharedData[EverydayRootKey] = "quick"
		return nil
	})
	f.lists.Store(0)
	f.restart(t)
	status := f.status(t)
	if status.Mode != HelpOnRequest || !status.Links[0].Anchored || !status.Links[0].QuickSetup {
		t.Fatalf("starting mode: %+v", status)
	}
	f.add(t, "Unexpected.pdf")
	f.quiet(t, "fresh from Quick setup")
	if f.lists.Load() != 0 {
		t.Fatal("Quick setup promised no monitoring")
	}
	f.choose(t, HelpOnArrival)
	f.add(t, "Chosen.pdf")
	f.notice(t, 1)
	f.restart(t)
	if f.status(t).Mode != HelpOnArrival {
		t.Fatal("the choice was lost")
	}
}

// Whatever takes the access away also takes the notice, at the next answer and
// for a file that was about to be ready. Coming back is a fresh start.
func TestLosingDownloadsWithdrawsItsNotice(t *testing.T) {
	for name, change := range map[string]struct {
		lose, restore func(*testing.T, *helpFixture)
		gone          bool // no workspace links the folder any more
	}{
		"trash": {
			lose: func(t *testing.T, f *helpFixture) {
				f.update(t, f.id, func(ws *Workspace) error { ws.Status = StatusTrashed; return nil })
			},
			restore: func(t *testing.T, f *helpFixture) {
				f.update(t, f.id, func(ws *Workspace) error { ws.Status = StatusActive; return nil })
			},
			gone: true,
		},
		"relink": {
			lose: func(t *testing.T, f *helpFixture) {
				f.update(t, f.id, func(ws *Workspace) error {
					ref, _ := ws.GetDirectoryReference("project")
					ref.Path = filepath.Dir(f.root)
					return ws.UpdateDirectoryReference(*ref)
				})
			},
			restore: func(t *testing.T, f *helpFixture) {
				f.update(t, f.id, func(ws *Workspace) error {
					ref, _ := ws.GetDirectoryReference("project")
					ref.Path = f.root
					return ws.UpdateDirectoryReference(*ref)
				})
			},
			gone: true,
		},
		"missing": {
			lose: func(t *testing.T, f *helpFixture) {
				if err := os.Rename(f.root, f.root+" away"); err != nil {
					t.Fatal(err)
				}
			},
			restore: func(t *testing.T, f *helpFixture) {
				if err := os.Rename(f.root+" away", f.root); err != nil {
					t.Fatal(err)
				}
			},
		},
		"permission": {
			lose: func(t *testing.T, f *helpFixture) {
				if err := os.Chmod(f.root, 0); err != nil { // #nosec G302 -- test folder
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.Chmod(f.root, 0o700) }) // #nosec G302 -- test folder
			},
			restore: func(t *testing.T, f *helpFixture) {
				if err := os.Chmod(f.root, 0o700); err != nil { // #nosec G302 -- test folder
					t.Fatal(err)
				}
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newHelpFixture(t)
			f.add(t, "Ready.pdf")
			f.notice(t, 1)
			f.add(t, "Almost.pdf")
			time.Sleep(testSettle / 3)
			change.lose(t, f)
			if status := f.status(t); status.Notice != nil || change.gone == status.Available {
				t.Fatalf("right after: %+v", status)
			}
			f.quiet(t, "a late timer")
			change.restore(t, f)
			f.recheck()
			f.quiet(t, "the backlog of a fresh start")
			f.add(t, "After.pdf")
			f.notice(t, 1)
		})
	}
}

func TestUnlinkingForgetsTheChoiceAndAReplacedFolderStartsOver(t *testing.T) {
	f := newHelpFixture(t)
	f.add(t, "Ready.pdf")
	f.notice(t, 1)
	// Another folder under the same name is not the folder that was watched.
	if err := os.Rename(f.root, f.root+" old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(f.root, 0o700); err != nil {
		t.Fatal(err)
	}
	f.add(t, "Inside the new one.pdf")
	f.recheck()
	f.quiet(t, "the new folder's own backlog")
	f.add(t, "Later.pdf")
	f.notice(t, 1)
	f.choose(t, HelpOnRequest)
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DeleteDirectory, "", nil)
	if out.Code != http.StatusOK {
		t.Fatalf("unlink: %d %s", out.Code, out.Body.String())
	}
	if f.status(t).Available {
		t.Fatal("still offers help with an unlinked folder")
	}
	f.update(t, f.id, func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "again", Name: "Downloads", Path: f.root})
	})
	f.h.downloadHelp.background(nil, f.h.downloadHelp.refresh)
	if got := f.status(t); got.Mode != HelpOnArrival {
		t.Fatalf("a new link inherited the old link's choice: %+v", got)
	}
}

func TestSeveralWorkspacesShareOneNotice(t *testing.T) {
	f := newHelpFixture(t)
	second := newTestWorkspace("second", "Second desk")
	if err := f.store.Save(second); err != nil {
		t.Fatal(err)
	}
	f.update(t, "second", func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "also", Name: "Downloads", Path: f.root})
	})
	f.h.downloadHelp.background(nil, f.h.downloadHelp.refresh)
	f.add(t, "Shared.pdf")
	f.notice(t, 1)
	if links := f.status(t).Links; len(links) != 2 || links[0].WorkspaceID != f.id {
		t.Fatalf("the one that linked it first speaks: %+v", links)
	}
	// An anchored workspace speaks instead, and the open notice survives that.
	f.update(t, "second", func(ws *Workspace) error {
		if ws.SharedData == nil {
			ws.SharedData = map[string]any{}
		}
		ws.SharedData[AnchorDirectoryReferenceIDKey] = "also"
		return nil
	})
	f.recheck()
	if status := f.status(t); status.Notice == nil || status.Links[0].WorkspaceID != "second" || !status.Links[0].Anchored {
		t.Fatalf("the anchored workspace speaks: %+v", status)
	}
	f.choose(t, HelpOnRequest)
	f.unlinkFirst(t)
	if status := f.status(t); status.Mode != HelpOnRequest || len(status.Links) != 1 {
		t.Fatalf("after one unlinked: %+v", status)
	}
}

func (f *helpFixture) unlinkFirst(t *testing.T) {
	t.Helper()
	f.update(t, f.id, func(ws *Workspace) error { return ws.DeleteDirectoryReference("project") })
	if err := f.h.linkedMoves.Forget(f.id, "project"); err != nil {
		t.Fatal(err)
	}
}

// Losing the workspace that chose loses neither the choice nor what was left,
// for one that linked the folder only afterwards.
func TestAWorkspaceThatLinksLaterKeepsTheSharedChoice(t *testing.T) {
	f := newHelpFixture(t)
	f.choose(t, HelpOnReturn)
	f.add(t, "Left.pdf")
	f.later()
	f.comeBack(t)
	f.leave(t, f.notice(t, 1))
	if err := f.store.Save(newTestWorkspace("second", "Second desk")); err != nil {
		t.Fatal(err)
	}
	f.update(t, "second", func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "also", Name: "Downloads", Path: f.root})
	})
	f.recheck()
	f.unlinkFirst(t)
	status := f.status(t)
	if status.Mode != HelpOnReturn || len(status.Links) != 1 || status.Links[0].WorkspaceID != "second" {
		t.Fatalf("the choice went with the workspace that made it: %+v", status)
	}
	// The left file is away while the new trigger takes its backlog.
	inside, away := filepath.Join(f.root, "Left.pdf"), filepath.Join(filepath.Dir(f.root), "Left.pdf")
	if err := os.Rename(inside, away); err != nil {
		t.Fatal(err)
	}
	f.later()
	f.comeBack(t)
	if err := os.Rename(away, inside); err != nil {
		t.Fatal(err)
	}
	f.later()
	f.comeBack(t)
	f.quiet(t, "a file left before")
}
