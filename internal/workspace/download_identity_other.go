//go:build !darwin

package workspace

import "os"

func downloadIdentity(os.FileInfo) string   { return "" }
func entryBirthIdentity(os.FileInfo) string { return "" }
