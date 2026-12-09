//go:build !darwin

package workspace

import "os"

func downloadIdentity(os.FileInfo) string { return "" }
