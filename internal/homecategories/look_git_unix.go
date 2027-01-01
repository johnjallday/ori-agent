//go:build linux || darwin

package homecategories

import (
	"io"
	"os"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

func pointerFile(info os.FileInfo) bool {
	if info == nil || !info.Mode().IsRegular() || info.Mode().Perm()&0444 == 0 || info.Size() <= 0 || info.Size() > 4096 || folderdigest.IsCloudEntry(info) {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Nlink == 1
}

func gitLine(dir *os.Root, name string) string {
	before, err := dir.Lstat(name)
	if err != nil || !pointerFile(before) {
		return ""
	}
	f, err := dir.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	same := func(info os.FileInfo, err error) bool {
		return err == nil && pointerFile(info) && os.SameFile(before, info) && before.ModTime().Equal(info.ModTime()) && pointerChange(before) == pointerChange(info) && before.Size() == info.Size()
	}
	if !same(f.Stat()) {
		return ""
	}
	data, err := io.ReadAll(io.LimitReader(f, 4097))
	if err != nil || int64(len(data)) != before.Size() || !same(f.Stat()) || !same(dir.Lstat(name)) || !utf8.Valid(data) {
		return ""
	}
	line := strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r")
	if strings.ContainsAny(line, "\x00\r\n") {
		return ""
	}
	return line
}
