//go:build darwin && !cgo

package filesearch

import "golang.org/x/sys/unix"

func downloadDate(int, string, *unix.Stat_t) int64 { return 0 }
