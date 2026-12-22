package workspace

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// Help with new downloads. Ori raises one notice for the files that finish in
// the person's own Downloads while it is linked to a workspace. Nothing here
// starts a model, opens a file or changes one, and no name or path is logged.
//
// Everything a notice is made of belongs to one trigger. Changing the mode, a
// link or the folder ends the trigger and its notice together, and every late
// event or timer carries the trigger it was set for, so none can raise a
// notice for one that has ended.
//
// In browser mode the trigger watches and lists nothing: only a file a paired
// Chrome reports it just finished can join the notice (download_browser.go).
// The pairing is part of that trigger, so disconnecting or pairing again ends
// it too, with every exchange it said yes to.

const (
	// downloadListDelay gathers the events of one change into one listing.
	downloadListDelay = 400 * time.Millisecond
	// downloadLinkCheck is how often the links and the folder's access are
	// checked again. It lists nothing.
	downloadLinkCheck = 30 * time.Second
	// downloadReturnGap keeps two tabs that report one return to one check.
	downloadReturnGap = 2 * time.Second
	// downloadGather is how long a file Chrome reported waits for others that
	// finish with it, so they share one notice. Chrome says it is complete, so
	// it does not wait to settle.
	downloadGather = 2 * time.Second
)

// downloadLink is one live link to the person's Downloads.
type downloadLink struct {
	ref      DirectoryReference
	anchored bool
	// quick: Quick setup connected it, and its first look promises no
	// monitoring.
	quick bool
}

// downloadTrigger is one spell of watching, or of checking on a return.
type downloadTrigger struct {
	id      string
	mode    string
	path    string
	rootID  string
	links   []DirectoryReference
	tracker *arrivalTracker
	events  folderEvents
	// chrome is the pairing key a browser trigger listens for. heard ends with
	// the trigger, and closes every exchange it said yes to.
	chrome string
	heard  context.Context
	hush   context.CancelFunc

	listing  *time.Timer
	settling *time.Timer
}

type downloadHelpService struct {
	h      *HTTPHandler
	watch  func(path, rootID string) (folderEvents, error)
	list   func(path string) (downloadsListing, error)
	now    func() time.Time
	settle time.Duration
	gather time.Duration
	delay  time.Duration
	every  time.Duration
	// chosen tells the directory watcher that the mode changed.
	chosen func()

	mu      sync.Mutex
	running bool
	read    bool // the links were read at least once
	seen    map[string]seenWorkspace
	links   []downloadLink
	mode    string
	left    map[string]bool
	trigger *downloadTrigger
	warned  bool
	checked time.Time // the last return
	// chrome is the pairing with Downloads for Ori (download_browser.go).
	chrome chromeConnection
	// offered are the identities of files browser help has offered while Ori
	// runs, so a report of one again under a later trigger brings up nothing.
	offered map[string]bool

	changed      atomic.Bool
	wake         chan struct{}
	cancel       context.CancelFunc
	done         chan struct{}
	subscription string
}

// seenWorkspace is what the last read of a workspace found, and the record it
// read. A folder can be linked in ways that announce nothing.
type seenWorkspace struct {
	linked bool
	record string
}

func newDownloadHelpService(h *HTTPHandler) *downloadHelpService {
	return &downloadHelpService{h: h, watch: watchFolder, list: listDownloads, now: time.Now, seen: map[string]seenWorkspace{},
		settle: downloadSettle, gather: downloadGather, delay: downloadListDelay, every: downloadLinkCheck, wake: make(chan struct{}, 1)}
}

// helpsWithDownloads says this is a Mac where the help can run.
func (h *HTTPHandler) helpsWithDownloads() bool {
	return h != nil && h.linkedDesktop && h.linkedMoves != nil && h.ownDownloads != nil
}

// StartDownloadHelp begins watching for finished downloads as each Downloads'
// choice says. It is a local Mac feature; elsewhere it does nothing.
func (h *HTTPHandler) StartDownloadHelp() {
	if h.helpsWithDownloads() {
		h.downloadHelp.start()
	}
}

// StopDownloadHelp ends the watch and joins its work.
func (h *HTTPHandler) StopDownloadHelp() {
	if h != nil && h.downloadHelp != nil {
		h.downloadHelp.stop()
	}
}

// SetDirectorySync makes the watcher behind an open workspace page follow the
// same choice. It lists a folder and opens every file in it, so it may hold
// Downloads only where the person lets Ori watch Downloads.
func (h *HTTPHandler) SetDirectorySync(manager *DirectorySyncManager) {
	if h == nil || manager == nil {
		return
	}
	manager.SetWatchFilter(h.mayWatchFolder)
	h.downloadHelp.chosen = manager.Recheck
}

func (h *HTTPHandler) mayWatchFolder(ref DirectoryReference) bool {
	if !h.helpsWithDownloads() || !h.ownDownloads(ref.Path) {
		return true
	}
	s := h.downloadHelp
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running {
		return false // the choice is not read yet; the watcher is told when it is
	}
	s.verify()
	return s.mode == "" || s.mode == HelpOnArrival
}

// setMode takes the mode as it is now and tells the watcher of a change.
func (s *downloadHelpService) setMode(mode string) {
	if mode != s.mode && s.chosen != nil {
		go s.chosen()
	}
	s.mode = mode
}

func (s *downloadHelpService) start() {
	release, err := s.h.admissionGate.Enter()
	if err != nil {
		return
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.running, s.cancel, s.done = true, cancel, make(chan struct{})
	if s.h.eventBus != nil {
		s.subscription = s.h.eventBus.Subscribe(func(Event) { s.linksChanged() }, func(event Event) bool {
			if event.Type == EventWorkspaceUpdated {
				// Tickets and watched files are updates too. Only a link matters.
				action, _ := event.Data["action"].(string)
				return action == "directory_created" || action == "directory_updated" || action == "directory_deleted"
			}
			return event.Type == EventWorkspaceCreated || event.Type == EventWorkspaceDeleted
		})
	}
	go s.run(ctx, s.done)
}

func (s *downloadHelpService) stop() {
	s.mu.Lock()
	if !s.running {
		s.mu.Unlock()
		return
	}
	s.running, s.read = false, false
	s.end()
	// A stopped Ori answers no exchange, and a code made before it is spent.
	s.chrome.invite = chromeInvite{}
	s.endChromeEpoch()
	s.links = nil
	s.cancel()
	done, subscription := s.done, s.subscription
	s.mu.Unlock()
	if subscription != "" {
		s.h.eventBus.Unsubscribe(subscription)
	}
	<-done
}

// linksChanged asks for the links to be read again soon, or by the next answer
// if that comes first.
func (s *downloadHelpService) linksChanged() {
	s.changed.Store(true)
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *downloadHelpService) run(ctx context.Context, done chan struct{}) {
	defer close(done)
	s.h.updateChromeFolder()
	tick := time.NewTicker(s.every)
	defer tick.Stop()
	for full := true; ; {
		s.background(nil, func() { s.refreshLinks(full) })
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			full = false
		case <-s.wake:
			full = true
			// Several updates of one action are one read.
			select {
			case <-ctx.Done():
				return
			case <-time.After(s.delay):
			}
		}
	}
}

// background runs work no request asked for: admitted by the reset gate like
// a read, under the lock, and only while its trigger is still the live one.
func (s *downloadHelpService) background(t *downloadTrigger, work func()) {
	release, err := s.h.admissionGate.EnterReadRequest()
	if err != nil {
		return // a reset is under way
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running || (t != nil && s.trigger != t) {
		return
	}
	work()
}

// readLinks finds every live link to the person's own Downloads, the one that
// speaks for them first: the workspace anchored there, otherwise the one that
// linked it first. closed are links that cannot be used now, such as while the
// folder is missing or macOS refuses it: the choice made for them still holds.
// A full read follows a change to some workspace's links. The regular check
// reads the workspaces that have had one, which finds one restored from the
// Trash, and those whose record changed since.
func (s *downloadHelpService) readLinks(full bool) (links, closed []downloadLink, err error) {
	h := s.h
	if h.folderWorkspaceResolver == nil || h.ownDownloads == nil {
		return nil, nil, nil
	}
	ids, err := h.store.List()
	if err != nil {
		return nil, nil, err
	}
	for _, id := range ids {
		record := h.workspaceRecordStamp(id)
		seen, known := s.seen[id]
		if known && !seen.linked && !full && record != "" && record == seen.record {
			continue
		}
		ws, readErr := h.folderWorkspaceResolver.GetFolderWorkspace(id)
		if readErr != nil || ws == nil {
			// A workspace in the Trash takes its record with it. Any other that
			// had a link and cannot be read may still hold a choice.
			if row, rowErr := h.store.Get(id); seen.linked && (rowErr != nil || !workspaceAway(row)) {
				err = cmp.Or(readErr, ErrSourceUnreadable)
			}
			continue
		}
		s.seen[id] = seenWorkspace{linked: slices.ContainsFunc(ws.DirectoryReferences, downloadsLink), record: record}
		for _, ref := range ws.DirectoryReferences {
			if !downloadsLink(ref) || ref.Purpose != "" || workspaceAway(ws) {
				continue
			}
			anchored := ws.AnchorDirectoryReferenceID() == ref.ID
			_, quick := ws.GetSharedData(EverydayRootKey)
			link := downloadLink{ref: ref, anchored: anchored, quick: anchored && quick}
			if h.liveDownloadLink(id, ref) {
				links = append(links, link)
			} else {
				closed = append(closed, link)
			}
		}
	}
	slices.SortFunc(links, func(a, b downloadLink) int {
		if a.anchored != b.anchored {
			if a.anchored {
				return -1
			}
			return 1
		}
		return cmp.Or(a.ref.CreatedAt.Compare(b.ref.CreatedAt), cmp.Compare(a.ref.WorkspaceID, b.ref.WorkspaceID), cmp.Compare(a.ref.ID, b.ref.ID))
	})
	return links, closed, err
}

func workspaceAway(ws *Workspace) bool {
	return ws != nil && (ws.Status == StatusTrashed || ws.Status == StatusMissing)
}

// workspaceRecordStamp changes whenever a workspace's own record is written.
// It reads no record, so the regular check can ask about every workspace.
func (h *HTTPHandler) workspaceRecordStamp(id string) string {
	if h.folderResolver == nil {
		return ""
	}
	folder, err := h.folderResolver.GetFolderPath(id)
	if err != nil {
		return ""
	}
	info, err := os.Lstat(filepath.Join(folder, WorkspaceConfigFile))
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%d:%d", info.ModTime().UnixNano(), info.Size())
}

// liveDownloadLink says ref is, right now, a link the Mailroom would open.
func (h *HTTPHandler) liveDownloadLink(workspaceID string, ref DirectoryReference) bool {
	if !downloadsLink(ref) || h.ownDownloads == nil || !h.ownDownloads(ref.Path) || !h.validMutationFolder(ref.Path) {
		return false
	}
	fresh, err := h.linkedFileSource(workspaceID, ref.ID)
	return err == nil && sameDownloadLink(fresh, ref)
}

// sameDownloadLink compares what makes a link the same one. A new display name
// does not make it another; a relink to another path does.
func sameDownloadLink(a, b DirectoryReference) bool {
	return a.WorkspaceID == b.WorkspaceID && a.ID == b.ID && a.Path == b.Path && a.CreatedAt.Equal(b.CreatedAt)
}

func linkRefs(links []downloadLink) []DirectoryReference {
	refs := make([]DirectoryReference, len(links))
	for i, link := range links {
		refs[i] = link.ref
	}
	return refs
}

// startingHelp is the mode of a Downloads nobody chose one for.
func startingHelp(links []downloadLink) string {
	if slices.ContainsFunc(links, func(link downloadLink) bool { return link.quick }) {
		return HelpOnRequest
	}
	return HelpOnArrival
}

// refresh reads the links, the choice and the folder again, and ends or starts
// the trigger to match. Callers hold mu.
func (s *downloadHelpService) refresh() { s.refreshLinks(true) }

func (s *downloadHelpService) refreshLinks(full bool) {
	full = full || !s.read
	s.read = true
	links, closed, unread := s.readLinks(full)
	s.links = links
	if len(links) == 0 && unread == nil && len(closed) == 0 {
		s.setMode("")
		s.left = nil
		s.end()
		return
	}
	held := links
	if len(links) == 0 {
		held = closed
	}
	refs := linkRefs(held)
	state, err := s.h.linkedMoves.downloadHelp(refs)
	if err != nil || len(held) == 0 {
		// A choice nobody can read now is not a choice to watch.
		s.setMode(HelpOnRequest)
		s.left = nil
		s.end()
		return
	}
	s.setMode(cmp.Or(state.mode, startingHelp(held)))
	s.left = state.left
	if len(links) == 0 {
		s.end() // what was chosen still holds, with nothing to watch
		return
	}
	if state.uneven {
		// A workspace linked the folder since the choice. Not saved now, it is
		// tried again at the next read.
		_ = s.h.linkedMoves.shareDownloadHelp(refs)
	}
	path := s.links[0].ref.Path
	rootID := directoryid.At(path)
	if t := s.trigger; t != nil {
		// The notice spoke for its first link. Losing that one ends it, even
		// when another workspace still links the folder.
		kept := slices.ContainsFunc(refs, func(ref DirectoryReference) bool { return sameDownloadLink(ref, t.links[0]) })
		if kept && t.mode == s.mode && t.path == path && t.rootID == rootID && s.reachable(t) {
			t.links = refs // another workspace may have joined
			return
		}
		s.end()
	}
	if s.mode == HelpOnRequest || rootID == "" {
		return
	}
	s.begin(path, rootID, refs)
}

// verify checks the links and the folder the answer depends on, and reads
// everything again when one of them changed. It lists nothing.
func (s *downloadHelpService) verify() {
	if !s.read || s.changed.Swap(false) {
		s.refresh()
		return
	}
	for _, link := range s.links {
		if !s.h.liveDownloadLink(link.ref.WorkspaceID, link.ref) {
			s.refresh()
			return
		}
	}
	t := s.trigger
	if t != nil && (directoryid.At(t.path) != t.rootID || !s.reachable(t)) {
		s.refresh()
		return
	}
	// Paused browser help resumes as soon as Chrome can be heard again.
	if t == nil && s.mode == HelpOnBrowser && len(s.links) > 0 {
		if pairing, _ := s.browserPairing(directoryid.At(s.links[0].ref.Path)); pairing != nil {
			s.refresh()
		}
	}
}

// reachable says a watched folder can still be opened: macOS can withdraw its
// permission at any time. Return mode finds out when it checks. A browser
// trigger needs the pairing it listens for, with that very folder.
func (s *downloadHelpService) reachable(t *downloadTrigger) bool {
	if t.mode == HelpOnBrowser {
		pairing, _ := s.browserPairing(t.rootID)
		return pairing != nil && hmac.Equal([]byte(pairing.Key), []byte(t.chrome))
	}
	if t.mode != HelpOnArrival {
		return true
	}
	root, id, err := openLinkedRoot(t.path)
	if err != nil {
		return false
	}
	_ = root.Close()
	return id == t.rootID
}

// begin starts a trigger on a fresh backlog. In return mode the backlog is
// whatever the first check finds. Callers hold mu.
func (s *downloadHelpService) begin(path, rootID string, refs []DirectoryReference) {
	t := &downloadTrigger{id: uuid.NewString(), mode: s.mode, path: path, rootID: rootID, links: refs, tracker: newArrivalTracker()}
	if t.mode == HelpOnReturn {
		s.trigger = t
		return
	}
	if t.mode == HelpOnBrowser {
		// Only reports join: no backlog, no watch and no listing, ever.
		pairing, _ := s.browserPairing(rootID)
		if pairing == nil {
			return // paused until Chrome can be heard again
		}
		t.chrome, t.tracker.primed = pairing.Key, true
		t.heard, t.hush = context.WithCancel(context.Background())
		s.trigger = t
		return
	}
	// Watch first, then list: nothing can arrive between the two unseen.
	events, err := s.watch(path, rootID)
	if err == nil {
		t.events = events
		s.trigger = t
		err = s.look(t)
	}
	if err != nil {
		s.end()
		if !s.warned {
			logger.Warn("New downloads cannot be watched for now", logger.Fields{"watch_id": t.id})
		}
		s.warned = true
		return
	}
	s.warned = false
	go s.follow(t)
}

// end withdraws the notice and everything that could raise another.
func (s *downloadHelpService) end() {
	t := s.trigger
	if t == nil {
		return
	}
	s.trigger = nil
	for _, timer := range []*time.Timer{t.listing, t.settling} {
		if timer != nil {
			timer.Stop()
		}
	}
	if t.events != nil {
		t.events.Close()
	}
	if t.hush != nil {
		t.hush()
	}
}

func (s *downloadHelpService) follow(t *downloadTrigger) {
	for event := range t.events.Events() {
		s.background(t, func() {
			if event == folderGone {
				// Even a folder already back in place has no source any more.
				s.end()
				s.refreshLinks(false)
				return
			}
			if event == folderChanged && t.listing == nil {
				t.listing = time.AfterFunc(s.delay, func() {
					s.background(t, func() {
						t.listing = nil
						if s.look(t) != nil {
							s.end()
						}
					})
				})
			}
		})
	}
}

// look lists Downloads once for the live trigger. Callers hold mu.
func (s *downloadHelpService) look(t *downloadTrigger) error {
	listing, err := s.list(t.path)
	if err != nil {
		return err
	}
	if listing.rootID != t.rootID {
		return ErrSourceChanged
	}
	now := s.now()
	asOf := func(DirectoryEntry) time.Time { return now }
	if t.mode == HelpOnReturn {
		asOf = settledAt(now)
	}
	t.tracker.list(listing, now, func(id string) bool { return s.left[id] }, asOf)
	s.decide(t)
	return nil
}

// decide announces the files that are ready and sets a timer for the next.
// The links are checked again first, so a file never outlives its access.
func (s *downloadHelpService) decide(t *downloadTrigger) {
	wait := s.settle
	if t.mode == HelpOnBrowser {
		wait = s.gather
	}
	if due, waiting := t.tracker.due(wait); waiting && !s.now().Before(due) {
		s.verify()
		if s.trigger != t {
			return
		}
		handled, err := s.h.linkedMoves.handledDownloads(t.links, t.rootID)
		if err != nil {
			// Without the record Ori cannot tell new from decided. Ask later.
			t.settling = time.AfterFunc(wait, func() { s.background(t, func() { s.decide(t) }) })
			return
		}
		s.withFolder(t, func(look func(arrivedFile) (DirectoryEntry, bool)) {
			t.tracker.settle(s.now(), wait, t.mode == HelpOnReturn, look, func(file DirectoryEntry) bool {
				return !handled[file.downloadID] && !s.left[file.downloadID] && s.h.asksAboutDownload(t.links[0], t.rootID, file)
			})
		})
		if t.mode == HelpOnBrowser {
			s.rememberOffered(t)
		}
	}
	if t.settling != nil {
		t.settling.Stop()
		t.settling = nil
	}
	if due, waiting := t.tracker.due(wait); waiting {
		t.settling = time.AfterFunc(max(due.Sub(s.now()), 10*time.Millisecond), func() {
			s.background(t, func() { s.decide(t) })
		})
	}
}

// asksAboutDownload is the Inbox's own test of a file that waits for a choice.
func (h *HTTPHandler) asksAboutDownload(ref DirectoryReference, rootID string, file DirectoryEntry) bool {
	actions := h.linkedActions(ref, rootID, file, time.Now().Add(linkedSelectionTTL).Unix())
	return actions.SuggestFolders && actions.MoveSelection != ""
}

// withFolder reads files again by name, through one handle to the folder, and
// says whether each is still the very file it was.
func (s *downloadHelpService) withFolder(t *downloadTrigger, use func(func(arrivedFile) (DirectoryEntry, bool))) {
	root, id, err := openLinkedRoot(t.path)
	if err == nil {
		defer func() { _ = root.Close() }()
	}
	use(func(file arrivedFile) (DirectoryEntry, bool) {
		if err != nil || id != t.rootID {
			return DirectoryEntry{}, false
		}
		now, ok := downloadEntry(root, file.Name)
		return now, ok && now.downloadID == file.downloadID
	})
}

// openFiles is the notice as it is true now: every file still there and still
// new to the Inbox. A file that is not under its name is looked for once, so a
// rename does not withdraw it, except in browser mode: it never lists
// Downloads by itself, so a file that left its name leaves the notice. Callers
// hold mu.
func (s *downloadHelpService) openFiles() []arrivedFile {
	t := s.trigger
	if t == nil || len(t.tracker.open) == 0 {
		return nil
	}
	handled, err := s.h.linkedMoves.handledDownloads(t.links, t.rootID)
	if err != nil {
		return nil
	}
	missing := false
	s.withFolder(t, func(look func(arrivedFile) (DirectoryEntry, bool)) {
		missing = slices.ContainsFunc(t.tracker.open, func(file arrivedFile) bool { _, here := look(file); return !here })
	})
	if missing && t.mode != HelpOnBrowser {
		if listing, err := s.list(t.path); err == nil && listing.rootID == t.rootID {
			t.tracker.refind(listing)
		}
	}
	s.withFolder(t, func(look func(arrivedFile) (DirectoryEntry, bool)) {
		t.tracker.close(func(file arrivedFile) bool {
			now, here := look(file)
			return !here || handled[file.downloadID] || !s.h.asksAboutDownload(t.links[0], t.rootID, now)
		})
	})
	return t.tracker.open
}

// choose saves when to help and starts over from there at once.
func (s *downloadHelpService) choose(mode string) error {
	s.verify()
	if len(s.links) == 0 {
		return errNoDownloads
	}
	// Pairing alone never chooses the browser, and choosing it needs Chrome
	// paired with this very Downloads, which Ori can reach now.
	if mode == HelpOnBrowser {
		if pairing, _ := s.browserPairing(directoryid.At(s.links[0].ref.Path)); pairing == nil {
			return errBrowserUnready
		}
	}
	if err := s.h.linkedMoves.chooseDownloadHelp(linkRefs(s.links), mode); err != nil {
		return err
	}
	s.refresh()
	// Choosing is asking: what is there now is the backlog, so a file that
	// comes next is new on the next return.
	if t := s.trigger; t != nil && t.mode == HelpOnReturn && !t.tracker.primed && s.look(t) != nil {
		s.end()
	}
	return nil
}

// cameBack is the person returning to Ori: one check, in return mode only.
func (s *downloadHelpService) cameBack() {
	s.verify()
	t := s.trigger
	if t == nil || t.mode != HelpOnReturn || s.now().Sub(s.checked) < downloadReturnGap {
		return
	}
	s.checked = s.now()
	if s.look(t) != nil {
		// Unavailable now. The next time it opens is a fresh start.
		s.end()
	}
}

// leave closes the notice, or takes one file out of it, for good: these exact
// files are not announced again. It is not a Keep decision.
func (s *downloadHelpService) leave(notice string, which func(arrivedFile) bool) error {
	t := s.trigger
	if t == nil || t.id != notice {
		return nil // already withdrawn
	}
	var ids []string
	for _, file := range t.tracker.open {
		if which(file) {
			ids = append(ids, file.downloadID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	if err := s.h.linkedMoves.leaveDownloads(t.links, ids); err != nil {
		return err
	}
	if s.left == nil {
		s.left = map[string]bool{}
	}
	for _, id := range ids {
		s.left[id] = true
	}
	t.tracker.close(func(file arrivedFile) bool { return slices.Contains(ids, file.downloadID) })
	return nil
}

var (
	errNoDownloads    = errors.New("no linked Downloads")
	errHelpChoice     = errors.New("unknown choice")
	errBrowserUnready = errors.New("chrome cannot be heard")
)

// arrivalKey lets the page match a listed row to a file in the notice. It is
// not an identity, proves nothing and dies with the process.
func (h *HTTPHandler) arrivalKey(id string) string {
	if len(h.linkedSelectionKey) == 0 || id == "" {
		return ""
	}
	mac := hmac.New(sha256.New, h.linkedSelectionKey)
	_, _ = mac.Write([]byte("download-arrival\x00" + id))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:18])
}

// arrivals are the files in the open notice, by identity, for a listing of
// this link. It re-reads nothing: the listing that asks just did.
func (s *downloadHelpService) arrivals(ref DirectoryReference) map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.trigger
	if t == nil || !slices.ContainsFunc(t.links, func(link DirectoryReference) bool { return sameDownloadLink(link, ref) }) {
		return nil
	}
	keys := make(map[string]string, len(t.tracker.open))
	for _, file := range t.tracker.open {
		keys[file.downloadID] = s.h.arrivalKey(file.downloadID)
	}
	return keys
}

// putBack tells the watch that Ori's own Undo returned a file to Downloads.
func (s *downloadHelpService) putBack(path string, root *os.Root, name string) {
	info, err := root.Lstat(name)
	if err != nil {
		return
	}
	id := downloadIdentity(info)
	s.mu.Lock()
	defer s.mu.Unlock()
	if t := s.trigger; t != nil && t.path == path && id != "" {
		t.tracker.returned(id)
	}
}

// includeArrivals adds the files a notice named that a partial listing missed:
// the first 500 entries are in no useful order. Files left in Downloads stay
// listed, so leaving one never changes the Inbox's count.
func (h *HTTPHandler) includeArrivals(ref DirectoryReference, listing *DirectoryListing, open map[string]string) {
	state, err := h.linkedMoves.downloadHelp([]DirectoryReference{ref})
	if err != nil || len(state.left)+len(open) == 0 {
		return
	}
	all, err := listDownloads(ref.Path)
	if err != nil || all.rootID != listing.rootIdentity {
		return
	}
	listed := make(map[string]bool, len(listing.Entries))
	for _, entry := range listing.Entries {
		listed[entry.Name] = true
	}
	for _, file := range all.files {
		if _, named := open[file.downloadID]; (named || state.left[file.downloadID]) && !listed[file.Name] {
			listing.Entries = append(listing.Entries, file)
		}
	}
}
