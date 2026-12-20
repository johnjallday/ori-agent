//go:build unix

package plugin

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestIconOpenNeverWaitsForFIFOWriter(t *testing.T) {
	path := t.TempDir()
	if err := unix.Mkfifo(filepath.Join(path, "icon.png"), 0o600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	if iconOpenFlags&unix.O_NONBLOCK == 0 {
		t.Fatal("a FIFO could block icon review")
	}
	file, err := root.OpenFile("icon.png", iconOpenFlags, 0)
	if err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	if readPackageIcon(path, "").png != "" {
		t.Fatal("accepted a pipe as artwork")
	}
}
