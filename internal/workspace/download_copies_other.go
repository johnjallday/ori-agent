//go:build !darwin

package workspace

import "os"

// Finder resource forks are a Mac-specific exclusion. Production desktop
// selections are only available on macOS.
func plainDownload(*os.Root, string, SourceVersion) bool { return true }
