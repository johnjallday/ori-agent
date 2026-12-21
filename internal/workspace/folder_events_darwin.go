package workspace

import (
	"errors"
	"os"
	"sync"

	"golang.org/x/sys/unix"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// folderWatchStop is the user event that wakes the reader so it can end.
const folderWatchStop = 1

type kernelFolderEvents struct {
	folder *os.File
	queue  int
	events chan folderEvent
	once   sync.Once
	done   chan struct{}
}

// watchFolder follows the exact folder rootID names at path, through one
// descriptor for the folder and one for the kernel queue, however many files
// it holds. O_EVTONLY asks for events only: it reads nothing and does not keep
// a volume from being ejected.
func watchFolder(path, rootID string) (folderEvents, error) {
	folder, err := os.OpenFile(path, unix.O_EVTONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0) // #nosec G304 G703 -- canonical linked folder, identity checked below
	if err != nil {
		return nil, errors.New("the folder could not be watched")
	}
	info, err := folder.Stat()
	if err != nil || rootID == "" || directoryid.Witness(info) != rootID {
		_ = folder.Close()
		return nil, ErrSourceChanged
	}
	queue, err := unix.Kqueue()
	if err != nil {
		_ = folder.Close()
		return nil, err
	}
	unix.CloseOnExec(queue)
	w := &kernelFolderEvents{folder: folder, queue: queue, events: make(chan folderEvent, 1), done: make(chan struct{})}
	changes := []unix.Kevent_t{
		{Ident: uint64(folder.Fd()), Filter: unix.EVFILT_VNODE, Flags: unix.EV_ADD | unix.EV_CLEAR,
			Fflags: unix.NOTE_WRITE | unix.NOTE_DELETE | unix.NOTE_RENAME | unix.NOTE_REVOKE},
		{Ident: folderWatchStop, Filter: unix.EVFILT_USER, Flags: unix.EV_ADD | unix.EV_CLEAR},
	}
	if _, err := unix.Kevent(queue, changes, nil, nil); err != nil {
		_ = unix.Close(queue)
		_ = folder.Close()
		return nil, err
	}
	go w.read()
	return w, nil
}

func (w *kernelFolderEvents) Events() <-chan folderEvent { return w.events }

func (w *kernelFolderEvents) read() {
	defer close(w.done)
	defer close(w.events)
	got := make([]unix.Kevent_t, 2)
	for {
		n, err := unix.Kevent(w.queue, nil, got, nil)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			return
		}
		for _, event := range got[:n] {
			switch {
			case event.Filter == unix.EVFILT_USER:
				return
			case event.Fflags&(unix.NOTE_DELETE|unix.NOTE_RENAME|unix.NOTE_REVOKE) != 0:
				w.send(folderGone)
				return
			default:
				w.send(folderChanged)
			}
		}
	}
}

// send keeps one waiting event: several changes before the reader looks are
// one listing. Gone always replaces a waiting change.
func (w *kernelFolderEvents) send(event folderEvent) {
	select {
	case w.events <- event:
		return
	default:
	}
	if event != folderGone {
		return
	}
	select {
	case <-w.events:
	default:
	}
	w.events <- event
}

func (w *kernelFolderEvents) Close() {
	w.once.Do(func() {
		stop := unix.Kevent_t{Ident: folderWatchStop, Filter: unix.EVFILT_USER, Fflags: unix.NOTE_TRIGGER}
		_, _ = unix.Kevent(w.queue, []unix.Kevent_t{stop}, nil, nil)
		<-w.done
		_ = unix.Close(w.queue)
		_ = w.folder.Close()
	})
}
