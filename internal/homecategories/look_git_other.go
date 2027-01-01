//go:build !linux && !darwin

package homecategories

import "os"

// Without a single-link witness, retain marker-only evidence.
func gitLine(*os.Root, string) string { return "" }

func pointerFile(os.FileInfo) bool { return false }

func pointerChange(os.FileInfo) int64 { return 0 }
