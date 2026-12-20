package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

func openDescriptors() int {
	n := 0
	for fd := range 20000 {
		if _, err := unix.FcntlInt(uintptr(fd), unix.F_GETFD, 0); err == nil {
			n++
		}
	}
	return n
}

func nextFolderEvent(t *testing.T, w folderEvents) folderEvent {
	t.Helper()
	select {
	case event, ok := <-w.Events():
		if !ok {
			t.Fatal("the source ended without saying why")
		}
		return event
	case <-time.After(5 * time.Second):
		t.Fatal("no folder event")
	}
	return 0
}

// A real Downloads holds thousands of files. The source must hold it without a
// descriptor for each, and must hear every way a browser finishes a file.
func TestFolderEventsHoldThousandsOfFilesWithoutOpeningThem(t *testing.T) {
	dir := t.TempDir()
	const files = 6000
	for i := range files {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("Old %04d.pdf", i)), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	before := openDescriptors()
	w, err := watchFolder(dir, directoryid.At(dir))
	if err != nil {
		t.Fatal(err)
	}
	if extra := openDescriptors() - before; extra > 4 {
		t.Fatalf("watching %d files opened %d descriptors", files, extra)
	}
	partial, final := filepath.Join(dir, "New.pdf.crdownload"), filepath.Join(dir, "New.pdf")
	if err := os.WriteFile(partial, []byte("part"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := nextFolderEvent(t, w); got != folderChanged {
		t.Fatalf("create: %v", got)
	}
	if err := os.Rename(partial, final); err != nil {
		t.Fatal(err)
	}
	if got := nextFolderEvent(t, w); got != folderChanged {
		t.Fatalf("finish: %v", got)
	}
	if err := os.Remove(final); err != nil {
		t.Fatal(err)
	}
	if got := nextFolderEvent(t, w); got != folderChanged {
		t.Fatalf("remove: %v", got)
	}
	w.Close()
	w.Close()
	if extra := openDescriptors() - before; extra > 0 {
		t.Fatalf("closing left %d descriptors open", extra)
	}
}

func TestFolderEventsSayTheFolderIsGoneAndRefuseAnother(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Downloads")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	id := directoryid.At(dir)
	w, err := watchFolder(dir, id)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	if err := os.Rename(dir, dir+" away"); err != nil {
		t.Fatal(err)
	}
	if got := nextFolderEvent(t, w); got != folderGone {
		t.Fatalf("moved away: %v", got)
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if other, err := watchFolder(dir, id); err == nil {
		other.Close()
		t.Fatal("watched a folder that replaced the linked one")
	}
}
