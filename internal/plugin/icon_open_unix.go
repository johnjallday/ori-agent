//go:build unix

package plugin

import "golang.org/x/sys/unix"

// Do not wait for a writer if a package swaps a checked file for a FIFO.
const iconOpenFlags = unix.O_RDONLY | unix.O_NONBLOCK | unix.O_NOFOLLOW
