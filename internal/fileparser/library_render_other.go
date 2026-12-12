//go:build !darwin || !cgo

package fileparser

func renderLibraryPage([]byte, int) []byte { return nil }
