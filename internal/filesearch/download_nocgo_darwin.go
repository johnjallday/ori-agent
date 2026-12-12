//go:build darwin && !cgo

package filesearch

import "golang.org/x/sys/unix"

const hasFileReferences = false

func fileReferenceURL(string) string { return "" }
func volumeUUID(int) string          { return "" }

func downloadDate(int, string, *unix.Stat_t) int64 { return 0 }
